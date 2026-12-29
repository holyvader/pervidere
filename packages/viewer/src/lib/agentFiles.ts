/**
 * Images and other files attached to a message in the Claude panel (dropped on the panel, pasted into
 * the message box, or picked with the paperclip). They go with the message as base64
 * (scanner/src/agentAttachments.ts: saved where Claude can read them; images and PDFs also inline).
 * Big photos are scaled down first, the way Claude Code does, so they fit the API's image limit.
 */

/** The server's limits (agentAttachments.ts), checked here first so the user hears why at once. */
export const ATTACH_MAX = 10;
export const ATTACH_FILE_MAX = 20 * 1024 * 1024;
export const ATTACH_TOTAL_MAX = 30 * 1024 * 1024;
/** Images Claude sees inline. */
export const INLINE_IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
/** An inline image larger than this many bytes, or wider / taller than IMAGE_EDGE, is scaled down. */
export const IMAGE_BYTES = 3_700_000;
export const IMAGE_EDGE = 2000;
/** The thumbnail kept with the message (in the conversation's history): its longest edge. */
export const THUMB_EDGE = 160;

export type AgentFileKind = "image" | "pdf" | "video" | "audio" | "text" | "file";

export interface AgentFile {
  /** A UUID: the saved file's folder on the server (GET /api/agent/attachment?id=). */
  id: string;
  name: string;
  /** MIME type ("" when the browser didn't know). */
  type: string;
  /** Bytes as sent (after scaling down). */
  size: number;
  kind: AgentFileKind;
  /** A small preview (data URL): images, kept with the message. */
  thumb?: string;
  /** Scaled down from width × height. */
  scaled?: [number, number];
  /** The bytes, base64: only until the message is sent (never kept in the history). */
  data?: string;
}

const TEXT_EXT = /\.(txt|md|markdown|json|jsonc|ya?ml|toml|csv|tsv|log|xml|html?|css|scss|less|[cm]?[jt]sx?|py|rb|go|rs|java|kt|swift|c|cc|cpp|h|hpp|sh|zsh|sql|graphql|env|ini|conf|diff|patch)$/i;

/** What a file is, by its MIME type, else its name. */
export function fileKind(type: string, name: string): AgentFileKind {
  const t = type.toLowerCase();
  if (t.startsWith("image/")) return "image";
  if (t === "application/pdf" || /\.pdf$/i.test(name)) return "pdf";
  if (t.startsWith("video/")) return "video";
  if (t.startsWith("audio/")) return "audio";
  if (t.startsWith("text/") || t === "application/json" || TEXT_EXT.test(name)) return "text";
  if (/\.(png|jpe?g|gif|webp|avif|bmp|svg|heic)$/i.test(name)) return "image";
  if (/\.(mp4|m4v|mov|webm|mkv|avi)$/i.test(name)) return "video";
  if (/\.(mp3|m4a|wav|ogg|flac|aac)$/i.test(name)) return "audio";
  return "file";
}

/** Whether Claude sees it inline (else it reads it from the saved file). */
export const seenInline = (f: Pick<AgentFile, "type">) => INLINE_IMAGE_TYPES.includes(f.type) || f.type === "application/pdf";

export const sizeText = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

/**
 * Which of the files picked can join the ones attached: the limits in order (count, one file's size,
 * all together), each refusal with its reason (one line for a notice).
 */
export function fitAttachments<T extends { name: string; size: number }>(have: readonly { size: number }[], incoming: readonly T[]): { take: T[]; refused: string[] } {
  const take: T[] = [];
  const refused: string[] = [];
  let count = have.length;
  let total = have.reduce((a, f) => a + f.size, 0);
  for (const f of incoming) {
    if (count >= ATTACH_MAX) {
      refused.push(`${f.name}: at most ${ATTACH_MAX} files with one message`);
      continue;
    }
    if (f.size > ATTACH_FILE_MAX) {
      refused.push(`${f.name}: larger than ${ATTACH_FILE_MAX / 1024 / 1024} MB`);
      continue;
    }
    if (total + f.size > ATTACH_TOTAL_MAX) {
      refused.push(`${f.name}: the files would be over ${ATTACH_TOTAL_MAX / 1024 / 1024} MB together`);
      continue;
    }
    count++;
    total += f.size;
    take.push(f);
  }
  return { take, refused };
}

/** The size an image is drawn at to fit `edge` (never larger than it is). */
export function fitEdge(w: number, h: number, edge: number): [number, number] {
  const k = Math.min(1, edge / Math.max(w, h, 1));
  return [Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k))];
}

/** The attachments as the server takes them (only those still holding their bytes). */
export const attachmentsPayload = (files: readonly AgentFile[]) => files.filter((f) => f.data !== undefined).map((f) => ({ id: f.id, name: f.name, type: f.type, data: f.data! }));

/** An attachment as the conversation keeps it: no bytes. */
export const keptFile = ({ data: _data, ...rest }: AgentFile): AgentFile => rest;

/** The message Claude gets when only files were sent. */
export const FILES_ONLY_PROMPT = "Take a look at the attached files.";

/** Where a sent attachment is shown from (saved by the server). */
export const attachmentUrl = (id: string) => `/api/agent/attachment?id=${encodeURIComponent(id)}`;

/** A file's copy shown before sending (an object URL), by id: made on demand, dropped with the file. */
const objectUrls = new Map<string, string>();
const blobs = new Map<string, Blob>();
export const localUrl = (id: string): string | undefined => {
  const have = objectUrls.get(id);
  if (have) return have;
  const b = blobs.get(id);
  if (!b) return undefined;
  const url = URL.createObjectURL(b);
  objectUrls.set(id, url);
  return url;
};
/** Where an attachment is shown from: its local copy before sending, the server's after. */
export const fileUrl = (f: Pick<AgentFile, "id" | "data">) => localUrl(f.id) ?? (f.data === undefined ? attachmentUrl(f.id) : undefined);
export function forgetLocal(id: string) {
  const url = objectUrls.get(id);
  if (url) URL.revokeObjectURL(url);
  objectUrls.delete(id);
  blobs.delete(id);
}

// ── Reading files (browser only) ─────────────────────────────────────────────────────────────────

const toBase64 = async (blob: Blob): Promise<string> => {
  const buf = new Uint8Array(await blob.arrayBuffer());
  let s = "";
  for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return btoa(s);
};

const canvasBlob = (c: HTMLCanvasElement, type: string, quality?: number) => new Promise<Blob | null>((ok) => c.toBlob(ok, type, quality));

function draw(img: ImageBitmap, w: number, h: number): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  c.getContext("2d")!.drawImage(img, 0, 0, w, h);
  return c;
}

/** Reads a dropped / pasted / picked file into an attachment (scaling a big image down, making its thumbnail). */
export async function readAttachment(file: File | Blob, name?: string): Promise<AgentFile> {
  if (file.size > ATTACH_FILE_MAX) throw new Error("Attachment exceeds 20 MiB");
  const fileName = name ?? ((file as File).name || "pasted");
  const id = crypto.randomUUID();
  let blob: Blob = file;
  let type = file.type;
  const kind = fileKind(type, fileName);
  let thumb: string | undefined;
  let scaled: [number, number] | undefined;
  let outName = fileName;
  if (kind === "image" && type !== "image/svg+xml") {
    const img = await createImageBitmap(file).catch(() => undefined);
    if (img) {
      if (img.width * img.height > 64_000_000) {
        img.close();
        throw new Error("Choose an image smaller than 64 megapixels.");
      }
      const big = img.width > IMAGE_EDGE || img.height > IMAGE_EDGE || file.size > IMAGE_BYTES;
      // only images Claude sees inline are scaled (and an animated GIF only when it must be)
      if (INLINE_IMAGE_TYPES.includes(type) && big) {
        const [w, h] = fitEdge(img.width, img.height, IMAGE_EDGE);
        const c = draw(img, w, h);
        const asPng = type === "image/png" ? await canvasBlob(c, "image/png") : null;
        const out = asPng && asPng.size <= IMAGE_BYTES ? asPng : await canvasBlob(c, "image/jpeg", 0.88);
        if (out) {
          scaled = [img.width, img.height];
          blob = out;
          if (out.type !== type) outName = fileName.replace(/\.[^.]+$/, "") + (out.type === "image/png" ? ".png" : ".jpg");
          type = out.type;
        }
      }
      const [tw, th] = fitEdge(img.width, img.height, THUMB_EDGE);
      thumb = draw(img, tw, th).toDataURL("image/webp", 0.8);
      img.close();
    }
  }
  blobs.set(id, blob);
  return { id, name: outName, type, size: blob.size, kind, data: await toBase64(blob), ...(thumb ? { thumb } : {}), ...(scaled ? { scaled } : {}) };
}

/** The files a drop or paste carries (a pasted screenshot has no name: "pasted-image.png"). */
export function filesOf(dt: DataTransfer | null): File[] {
  if (!dt) return [];
  const out = [...dt.files];
  if (out.length) return out;
  for (const it of dt.items ?? []) {
    if (it.kind !== "file") continue;
    const f = it.getAsFile();
    if (f) out.push(f);
  }
  return out;
}

/** Whether a drag carries files from outside the page (not text or a link). */
export const dragHasFiles = (dt: DataTransfer | null) => !!dt && [...dt.types].includes("Files");
