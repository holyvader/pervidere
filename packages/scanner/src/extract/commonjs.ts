import { isFunction, memberName, type N, unwrap, walk } from "./util.ts";

/**
 * CommonJS as the ES modules it stands for, before a file is read: `require("./x")` is an import,
 * `module.exports = …` / `exports.a = …` exports (TypeScript's `import x = require()` and `export =`
 * too). The nodes keep their places in the text. `module.exports` as an imported name: the whole of
 * it, a default export or the file's names (the graph knows which the other file has).
 */
export const WHOLE = "module.exports";

const at = (n: N, more: object): N => ({ start: n.start, end: n.end, ...more });
const id = (n: N, name: string): N => at(n, { type: "Identifier", name });

function required(e: N): N | undefined {
  const x = unwrap(e);
  const arg = x?.type === "CallExpression" && unwrap(x.callee)?.type === "Identifier" && unwrap(x.callee).name === "require" && x.arguments.length === 1 ? unwrap(x.arguments[0]) : undefined;
  return arg?.type === "Literal" && typeof arg.value === "string" ? arg : undefined;
}

export function readCommonJs(program: N, text: string) {
  if (!/\brequire\s*\(|\bexports\b|\bexport\s*=/.test(text)) return;
  const out: N[] = [];
  const imported = (n: N, source: N, specifiers: N[]) => out.push(at(n, { type: "ImportDeclaration", source, specifiers, importKind: "value" }));
  const whole = (n: N, source: N, local: N) => imported(n, source, [at(n, { type: "ImportSpecifier", imported: id(n, WHOLE), local, importKind: "value" })]);
  const named = (n: N, name: string, value: N) => {
    const v = unwrap(value);
    if (v?.type === "Identifier") out.push(at(n, { type: "ExportNamedDeclaration", specifiers: [at(n, { type: "ExportSpecifier", exported: id(n, name), local: id(v, v.name) })] }));
    else if (/^[A-Za-z_$][\w$]*$/.test(name) && v) out.push(at(n, { type: "ExportNamedDeclaration", specifiers: [], declaration: at(n, { type: "VariableDeclaration", kind: "const", declarations: [at(n, { type: "VariableDeclarator", id: id(n, name), init: value })] }) }));
  };
  const isExports = (e: N): boolean => {
    const x = unwrap(e);
    return (x?.type === "Identifier" && x.name === "exports") || (x?.type === "MemberExpression" && !x.computed && unwrap(x.object)?.type === "Identifier" && unwrap(x.object).name === "module" && memberName(x.property) === "exports");
  };
  // `require()` where it's used (`app.use("/x", require("./x"))`): a name of its own
  const inline = new Map<string, N>();
  const lift = (root: N) =>
    walk(root, (n) => {
      for (const key in n) {
        const v = n[key];
        const swap = (e: N) => {
          const source = e && typeof e === "object" ? required(e) : undefined;
          if (!source) return e;
          const name = `require(${source.value})`;
          if (!inline.has(name)) {
            inline.set(name, source);
            whole(e, source, id(e, name));
          }
          return id(e, name);
        };
        if (Array.isArray(v)) v.forEach((e, i) => (v[i] = swap(e)));
        else if (v?.type) n[key] = swap(v);
      }
    });

  const taken = new Set<string>();
  for (const stmt of program.body) {
    if (stmt.type === "VariableDeclaration") {
      const left = stmt.declarations.filter((d: N) => {
        const init = unwrap(d.init);
        const direct = required(init);
        const member = !direct && init?.type === "MemberExpression" && !init.computed ? required(init.object) : undefined;
        if (direct && d.id?.type === "Identifier") return void whole(d, direct, d.id);
        if (member && d.id?.type === "Identifier") return void imported(d, member, [at(d, { type: "ImportSpecifier", imported: init.property, local: d.id, importKind: "value" })]);
        if (direct && d.id?.type === "ObjectPattern" && d.id.properties.every((p: N) => p.type === "Property" && !p.computed && (p.value?.type === "Identifier" || p.value?.type === "AssignmentPattern")))
          return void imported(d, direct, d.id.properties.map((p: N) => at(p, { type: "ImportSpecifier", imported: p.key, local: p.value.type === "AssignmentPattern" ? p.value.left : p.value, importKind: "value" })));
        return true;
      });
      if (!left.length) continue;
      stmt.declarations = left;
    } else if (stmt.type === "TSImportEqualsDeclaration" && stmt.moduleReference?.type === "TSExternalModuleReference") {
      whole(stmt, stmt.moduleReference.expression, stmt.id);
      continue;
    } else if (stmt.type === "TSExportAssignment") {
      out.push(at(stmt, { type: "ExportDefaultDeclaration", declaration: stmt.expression }));
      continue;
    } else if (stmt.type === "ExpressionStatement" && stmt.expression?.type === "AssignmentExpression" && stmt.expression.operator === "=") {
      const { left } = stmt.expression;
      let { right } = stmt.expression;
      // `module.exports = exports = app`
      while (unwrap(right)?.type === "AssignmentExpression" && (isExports(unwrap(right).left) || isExports(unwrap(right).left?.object))) right = unwrap(right).right;
      if (isExports(left)) {
        lift(at(stmt, { type: "ExpressionStatement", expression: stmt.expression }));
        const v = required(right) ? id(right, `require(${required(right).value})`) : unwrap(right);
        if (v?.type === "ObjectExpression") {
          for (const p of v.properties) if (p.type === "Property" && !p.computed && unwrap(p.value)?.type === "Identifier") named(p, memberName(p.key)!, p.value);
        }
        // (`module.exports = { a, b }`: names only; nothing of its own to say)
        out.push(at(stmt, { type: "ExportDefaultDeclaration", declaration: v }));
        continue;
      }
      if (left?.type === "MemberExpression" && !left.computed && isExports(left.object)) {
        const name = memberName(left.property)!;
        // (TypeScript's compiled `exports.__esModule`, `exports.a = void 0`)
        if (name !== "default" && !taken.has(name)) {
          lift(stmt);
          const v = stmt.expression.right;
          if (unwrap(v)?.type !== "UnaryExpression" && !isExports(v)) {
            taken.add(name);
            named(stmt, name, v);
            continue;
          }
        }
      }
    }
    lift(stmt);
    out.push(stmt);
  }
  program.body = out;
}

/** What wraps a request handler and gives it back (`catchAsync(async (req, res) => …)`, `asyncHandler`, `fp(plugin)`): the function in it. */
const HANDLER_PARAM = /^_?(req|request|ctx|c|context|fastify|app|server|instance)$/;
const NOT_WRAPPERS = /^(use[A-Z]\w*|memo|forwardRef|observer|lazy|dynamic|styled|describe|it|test|define\w*)$/;
export function wrappedHandler(e: N): N | undefined {
  const x = unwrap(e);
  if (x?.type !== "CallExpression" || !x.arguments.length) return undefined;
  const callee = unwrap(x.callee);
  if (callee?.type !== "Identifier" || NOT_WRAPPERS.test(callee.name)) return undefined;
  const fn = x.arguments.map(unwrap).find(isFunction);
  const p = unwrap(fn?.params?.[0]);
  return p?.type === "Identifier" && HANDLER_PARAM.test(p.name) ? fn : undefined;
}
