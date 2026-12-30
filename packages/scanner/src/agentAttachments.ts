/**
 * Images and other files dropped, pasted or picked in the Claude panel's message box.
 *
 * Each one comes with the message as base64 and is saved under `<data>/agent-attachments/<id>/<name>`,
 * a folder the turn adds to Claude Code's working directories, so Claude can open it (Read) or copy it
 * into the project. Images Claude can see (PNG, JPEG, GIF, WebP up to IMAGE_INLINE_MAX) and PDFs also go
 * inline, as image / document blocks of the user message, the way Claude Code sends a pasted image.
 * The app shows a sent attachment again through `GET /api/agent/attachment?id=` (`attachmentFile`).
 */
import { appSent } from "@pervidere/schema/say";
import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { readFileSync, lstatSync, existsSync, mkdirSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";

/** At most this many attachments with one message. */
export const ATTACH_MAX = 10;
/** One attachment's size (decoded). */
export const ATTACH_FILE_MAX = 20 * 1024 * 1024;
/** All of one message's attachments together (decoded). */
export const ATTACH_TOTAL_MAX = 30 * 1024 * 1024;
/** Images Claude sees inline (the API's image types). */
export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const;
/** An inline image's size: base64 of at most 5 MB, the API's limit (a bigger one is only saved). */
export const IMAGE_INLINE_MAX = Math.floor((5 * 1024 * 1024 * 3) / 4);
/** A PDF goes inline up to this size (the API's request limit is 32 MB). */
export const PDF_INLINE_MAX = ATTACH_FILE_MAX;
/** Saved attachments older than this are removed when the next ones are saved. */
export const ATTACH_KEEP_MS = 30 * 24 * 3600 * 1000;

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const B64 = /^[A-Za-z0-9+/]*={0,2}$/;
const MIME = /^[\w.+-]+\/[\w.+-]+$/;

export interface AgentAttachment {
  /** A UUID the page made: the attachment's folder, and how the page shows it again. */
  id: string;
  name: string;
  /** Its MIME type, as the page knew it ("" when it didn't). */
  type: string;
  /** Its bytes, base64. */
  data: string;
}

export interface SavedAttachment {
  id: string;
  name: string;
  type: string;
  size: number;
  /** Absolute (real) path of the saved file. */
  path: string;
  /** How Claude gets it besides the path. */
  inline?: "image" | "document";
}

/** A file name safe to write: no folders, no control characters, no leading dot, at most 120 characters. */
export function safeName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "";
  // eslint-disable-next-line no-control-regex
  let out = base.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, "_").replace(/^[.\s]+/, "").trim();
  if (out.length > 120) {
    const ext = extname(out).slice(0, 16);
    out = out.slice(0, 120 - ext.length) + ext;
  }
  return out || "file";
}

const decodedSize = (b64: string) => Math.floor((b64.length * 3) / 4) - (b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0);

/** Reads an /api/agent request's `attachments`: the list checked, or an error to send back (400 / 413). */
export function parseAttachments(raw: unknown): AgentAttachment[] | { error: string; status?: number } {
  if (!Array.isArray(raw)) return { error: appSent("attachments", "a list") };
  if (raw.length > ATTACH_MAX) return { error: `At most ${ATTACH_MAX} attachments with one message` };
  const out: AgentAttachment[] = [];
  const ids = new Set<string>();
  let total = 0;
  for (const a of raw) {
    const r = (a && typeof a === "object" ? a : {}) as Record<string, unknown>;
    if (typeof r.id !== "string" || !ID.test(r.id) || ids.has(r.id)) return { error: "each attachment needs its own id (a UUID)" };
    if (typeof r.name !== "string" || !r.name.trim() || r.name.length > 500) return { error: "each attachment needs a name" };
    if (r.type !== undefined && (typeof r.type !== "string" || (r.type !== "" && !MIME.test(r.type)))) return { error: appSent("an attachment's type", "a MIME type") };
    if (typeof r.data !== "string" || !B64.test(r.data) || r.data.length % 4 !== 0) return { error: appSent("an attachment's data", "base64") };
    const size = decodedSize(r.data);
    if (size > ATTACH_FILE_MAX) return { error: `${r.name} is larger than ${ATTACH_FILE_MAX / 1024 / 1024} MB`, status: 413 };
    total += size;
    if (total > ATTACH_TOTAL_MAX) return { error: `The attachments are larger than ${ATTACH_TOTAL_MAX / 1024 / 1024} MB together`, status: 413 };
    if (r.type && !matchesType(r.type as string, Buffer.from(r.data.slice(0, 16), "base64")))
      return { error: "Attachment content does not match the selected type." };
    ids.add(r.id);
    out.push({ id: r.id, name: r.name, type: (r.type as string | undefined) ?? "", data: r.data });
  }
  return out;
}

/** How an attachment reaches Claude besides its path. */
export function inlineKind(type: string, size: number): SavedAttachment["inline"] {
  if ((IMAGE_TYPES as readonly string[]).includes(type) && size <= IMAGE_INLINE_MAX) return "image";
  if (type === "application/pdf" && size <= PDF_INLINE_MAX) return "document";
  return undefined;
}

/** Removes saved attachments older than ATTACH_KEEP_MS (best effort). */
export function sweepAttachments(root: string, now = Date.now()): void {
  if (!existsSync(root) || !lstatSync(root).isDirectory()) return;
  for (const d of readdirSync(root)) {
    if (!ID.test(d)) continue;
    try {
      if (now - statSync(join(root, d)).mtimeMs > ATTACH_KEEP_MS) rmSync(join(root, d), { recursive: true, force: true });
    } catch {
      /* gone already */
    }
  }
}

/** A declared content type alone cannot authorize an inline image or document. */
export function matchesType(type: string, data: Buffer) {
  const head = data.subarray(0, 12).toString("latin1");
  switch (type) {
    case "image/png": return head.startsWith("\x89PNG\r\n\x1a\n");
    case "image/jpeg": return head.startsWith("\xff\xd8\xff");
    case "image/gif": return head.startsWith("GIF87a") || head.startsWith("GIF89a");
    case "image/webp": return head.startsWith("RIFF") && head.slice(8,12) === "WEBP";
    case "application/pdf": return head.startsWith("%PDF-");
    default: return true;
  }
}

const STORE_MAX = 512 * 1024 * 1024;
function storedSize(root: string) {
  let total = 0;
  for (const id of readdirSync(root)) {
    if (!ID.test(id)) continue;
    const dir = join(root,id);
    if (!lstatSync(dir).isDirectory()) continue;
    for (const f of readdirSync(dir)) total += lstatSync(join(dir,f)).size;
  }
  return total;
}

/** Saves a message's attachments under `root` (each in its own folder). */
export function saveAttachments(root: string, list: readonly AgentAttachment[]): SavedAttachment[] {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  if (!lstatSync(root).isDirectory()) throw new Error("Invalid attachment store");
  sweepAttachments(root);
  const real = realpathSync(root);
  if (storedSize(real) + list.reduce((n,a) => n + decodedSize(a.data),0) > STORE_MAX)
    throw new Error("Saved attachments exceed 512 MiB. Clear old attachments first.");
  return list.map((a) => {
    if (!ID.test(a.id)) throw new Error("Invalid attachment identifier");
    const dir = join(real, a.id);
    const old = lstatSync(dir, { throwIfNoEntry: false });
    if (!old) mkdirSync(dir, { mode: 0o700 });
    else if (!old.isDirectory()) throw new Error("Invalid attachment folder");
    const name = safeName(a.name);
    const bytes = Buffer.from(a.data, "base64");
    const path = join(dir, name);
    if (old) {
      const existing = attachmentFile(real, a.id);
      if (!existing || existing.name !== name || !readFileSync(path).equals(bytes)) throw new Error("Attachment is already in use");
    } else writeFileSync(path, bytes, { flag: "wx", mode: 0o600 });
    const inline = inlineKind(a.type, bytes.length);
    return { id: a.id, name, type: a.type, size: bytes.length, path, ...(inline ? { inline } : {}) };
  });
}

const sizeText = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

/** The lines under the message that list the attachments (paths Claude can open or copy). */
export function attachmentNote(saved: readonly SavedAttachment[], inlineDocuments = true): string {
  if (!saved.length) return "";
  const lines = saved.map((s) => `- ${s.name} (${s.type || "unknown type"}, ${sizeText(s.size)}${s.inline === "image" ? ", shown above" : inlineDocuments && s.inline === "document" ? ", included above" : ""}): ${s.path}`);
  return `\n\nThe user attached ${saved.length === 1 ? "this file" : "these files"} in Pervidere (saved outside the project; read ${saved.length === 1 ? "it" : "them"} from there, or copy into the project if asked):\n${lines.join("\n")}`;
}

/** The prompt for the SDK: plain text, or one user message with the images / PDFs as blocks before the text. */
export function promptWith(text: string, list: readonly AgentAttachment[], saved: readonly SavedAttachment[], inlineDocuments = true): string | AsyncIterable<SDKUserMessage> {
  // Codex and Gemini accept images and text. A PDF is available by path only.
  const full = text + attachmentNote(saved, inlineDocuments);
  const blocks: unknown[] = [];
  saved.forEach((s, i) => {
    const data = list[i]!.data;
    if (s.inline === "image") blocks.push({ type: "image", source: { type: "base64", media_type: s.type, data } });
    else if (inlineDocuments && s.inline === "document") blocks.push({ type: "document", source: { type: "base64", media_type: "application/pdf", data }, title: s.name });
  });
  if (!blocks.length) return full;
  const message = { type: "user", message: { role: "user", content: [...blocks, { type: "text", text: full }] }, parent_tool_use_id: null } as unknown as SDKUserMessage;
  return (async function* () {
    yield message;
  })();
}

/** The text of a prompt (`promptWith`'s either shape), for whoever reads only text (the fake agent). */
export async function promptParts(prompt: string | AsyncIterable<unknown>): Promise<{ text: string; images: number; documents: number }> {
  if (typeof prompt === "string") return { text: prompt, images: 0, documents: 0 };
  let text = "";
  let images = 0;
  let documents = 0;
  for await (const m of prompt) {
    const content = (m as { message?: { content?: unknown } }).message?.content;
    if (typeof content === "string") text += content;
    else if (Array.isArray(content))
      for (const b of content as { type?: string; text?: string }[]) {
        if (b.type === "text") text += b.text ?? "";
        else if (b.type === "image") images++;
        else if (b.type === "document") documents++;
      }
  }
  return { text, images, documents };
}

const TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".bmp": "image/bmp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".pdf": "application/pdf",
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/plain; charset=utf-8",
  ".json": "text/plain; charset=utf-8",
  ".csv": "text/plain; charset=utf-8",
  ".log": "text/plain; charset=utf-8",
};

/** A saved attachment by its id (the only file in its folder), for the app to show again. */
export function attachmentFile(root: string, id: string): { path: string; name: string; type: string; size: number } | undefined {
  if (!ID.test(id)) return undefined;
  const dir = join(root, id);
  try {
    if (!lstatSync(dir).isDirectory()) return undefined;
    const names = readdirSync(dir).filter((n) => lstatSync(join(dir, n)).isFile());
    if (names.length !== 1) return undefined;
    const name = names[0]!;
    const path = join(dir, name);
    return { path, name, type: TYPES[extname(name).toLowerCase()] ?? "application/octet-stream", size: statSync(path).size };
  } catch {
    return undefined;
  }
}

/** Headers for serving one: never run as a page on the app's origin (an SVG's script, an HTML file). */
export const ATTACHMENT_HEADERS = { "Content-Security-Policy": "default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'; sandbox", "X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store" } as const;
