import type { GraphNode } from "@pervidere/schema";
import type { ReactNode } from "react";
import { signatureOf } from "../../graph/callTree.ts";
import { type Bit, declaredLine, isClass, ownerKind, paramBits, type TokenKind, urlBits } from "../../lib/callCode.ts";
import { displayName } from "../../lib/displayName.ts";

/* The pieces a call tree's rows are written with: the project's (CallTreeView) and a backend's (components/backends). */

/**
 * A call's parameters after its name: `(id, opts?)`. Types stay out of the row (long ones made the
 * tree noisy and wide): the whole signature is in the row's tooltip, see `signatureText`.
 */
export function CallSignature({ owner, member }: { owner: GraphNode; member?: string }) {
  const fn = signatureOf(owner, member);
  if (!fn) return <Tok k="punct">()</Tok>;
  return (
    <span className="pv-calls__sig">
      <Tok k="punct">(</Tok>
      {fn.params.map((p, i) => (
        <span key={p.name + i}>
          {i > 0 && <Tok k="punct">, </Tok>}
          <Bits of={paramBits(p.name)} />
          {p.optional && <Tok k="op">?</Tok>}
        </span>
      ))}
      <Tok k="punct">)</Tok>
    </span>
  );
}

/** A piece of code in the editor's colours for the language (`--pv-ed-*`, else the app's syntax tokens). */
export function Tok({ k, children }: { k: TokenKind; children: ReactNode }) {
  return <span className={`pv-calls__tok pv-calls__tok--${k}`}>{children}</span>;
}

const Bits = ({ of }: { of: Bit[] }) => of.map((b, i) => <Tok key={i} k={b.k}>{b.t}</Tok>);

/** A request's address, `'/users/{id}'`, its parts filled in when it runs in a colour of their own. */
export const Url = ({ url }: { url: string }) => <Bits of={urlBits(url)} />;

/** `Foo.bar` as code: the class as a type (an object as a module's value), the call as a function; a class made, `new Foo`; a component as a tag's name. */
export function CallName({ name, of }: { name: string; of?: GraphNode }) {
  const dot = name.lastIndexOf(".");
  if (dot <= 0 && of && isClass(of))
    return (
      <>
        <Tok k="kw">new </Tok>
        <Tok k="type">{name}</Tok>
      </>
    );
  if (dot <= 0) return <Tok k={of?.kind === "component" ? "type" : "fn"}>{name}</Tok>;
  return (
    <>
      <Tok k={ownerKind(name.slice(0, dot))}>{name.slice(0, dot)}</Tok>
      <Tok k="punct">.</Tok>
      <Tok k="fn">{name.slice(dot + 1)}</Tok>
    </>
  );
}

/** A query key, `['todos', {userId}]`, as code. */
export function KeyText({ k }: { k: string[] }) {
  return (
    <>
      <Tok k="punct">[</Tok>
      {k.map((part, i) => (
        <span key={i}>
          {i > 0 && <Tok k="punct">, </Tok>}
          {part.startsWith("{") ? <Tok k="var">{part}</Tok> : <Tok k="str">{`'${part}'`}</Tok>}
        </span>
      ))}
      <Tok k="punct">]</Tok>
    </>
  );
}

/**
 * Where what's called is written, `index.ts:31`, in the comment after the call: the gutter's number is the
 * call's own line, in the caller's file. `open`: a press opens the code there.
 */
export function Declared({ n, member, open }: { n: GraphNode; member?: string; open: (line: number) => void }) {
  const line = declaredLine(n, member);
  const file = n.filePath.split("/").pop();
  if (!line) return file;
  return (
    <button
      type="button"
      className="pv-calls__place"
      title={`Written at ${n.filePath}:${line} — open the code here`}
      onClick={(e) => {
        e.stopPropagation();
        open(line);
      }}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      {file}:{line}
    </button>
  );
}

/** The editor's indent guides: one per level, 2 characters apart. */
export function IndentGuides({ depth }: { depth: number }) {
  return (
    <span className="pv-calls__indent" style={{ width: `${depth * 2}ch` }} aria-hidden>
      {Array.from({ length: depth }, (_, i) => (
        <span key={i} className="pv-calls__guide" style={{ left: `${i * 2}ch` }} />
      ))}
    </span>
  );
}

/** A block's closing `}`: not a call, so not a row of the tree (nothing to select). */
export function CloseBrace({ indent }: { indent: number }) {
  return (
    <div className="pv-calls__row pv-calls__brace" role="presentation" aria-hidden>
      <span className="pv-calls__ln" />
      <span className="pv-calls__fold" />
      <span className="pv-calls__src">
        <IndentGuides depth={indent} />
        <Tok k="punct">{"}"}</Tok>
      </span>
    </div>
  );
}

/** The typed signature for a row's tooltip, `name(id: string, opts?: Query): User`, plus a line break; "" without one. */
export function signatureText(owner: GraphNode, member?: string): string {
  const fn = signatureOf(owner, member);
  if (!fn) return "";
  const params = fn.params.map((p) => {
    const type = p.type ?? p.written;
    return `${p.name}${p.optional ? "?" : ""}${type ? `: ${type}` : ""}`;
  });
  return `${member ?? displayName(owner)}(${params.join(", ")})${fn.returnType ? `: ${fn.returnType}` : ""}\n`;
}
