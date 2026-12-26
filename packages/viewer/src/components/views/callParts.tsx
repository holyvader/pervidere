import type { GraphNode } from "@pervidere/schema";
import type { ReactNode } from "react";
import { signatureOf } from "../../graph/callTree.ts";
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
          <Tok k="var">
            {p.name}
            {p.optional ? "?" : ""}
          </Tok>
        </span>
      ))}
      <Tok k="punct">)</Tok>
    </span>
  );
}

/** A piece of code in the editor's colours for the language (`--pv-ed-*`, else the app's syntax tokens). */
export function Tok({ k, children }: { k: "kw" | "fn" | "type" | "var" | "prop" | "str" | "punct" | "cmt"; children: ReactNode }) {
  return <span className={`pv-calls__tok pv-calls__tok--${k}`}>{children}</span>;
}

/** `Foo.bar` as code: the class (or object) as a type, the call as a function. */
export function CallName({ name }: { name: string }) {
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return <Tok k="fn">{name}</Tok>;
  return (
    <>
      <Tok k="type">{name.slice(0, dot)}</Tok>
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
