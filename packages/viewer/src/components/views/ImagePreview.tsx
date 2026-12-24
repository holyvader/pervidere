import { useEffect, useMemo, useState } from "react";
import { useCodeEditor } from "../../lib/codeEditor.ts";
import { useDiskVersion } from "../../lib/diskFiles.ts";
import { rawFileUrl } from "../../lib/markdownPreview.ts";
import { useLiveText } from "../../lib/liveText.ts";
import "./imagePreview.css";
import { useExplorer } from "../../store.ts";
import { groups } from "../menus/elementMenu.tsx";
import { pathCopySubmenu, revealEntries } from "../menus/fileMenu.tsx";
import { openMenu } from "../../lib/menuHost.ts";

const formatBytes = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

/** The picture, on a checkerboard (transparency shows), fitted; clicked: its real size (scrolls). */
function Picture({ url, file, size, error }: { url?: string; file: string; size?: number; error?: string }) {
  const [dims, setDims] = useState<{ url: string; w: number; h: number }>();
  const [actual, setActual] = useState(false);
  const shown = dims?.url === url ? dims : undefined;
  return (
    <div
      className="pv-imgprev"
      aria-label={`Preview of ${file}`}
      onContextMenu={(e) =>
        openMenu(
          e,
          groups(
            [{ type: "item", value: "size", label: actual ? "Fit to the view" : "Actual size", disabled: !url, onSelect: () => setActual(!actual) }],
            url ? [{ type: "item", value: "copy-image", label: "Copy image", onSelect: () => void copyImage(url) }] : [],
            [pathCopySubmenu(file), ...revealEntries(file)],
          ),
          file.split("/").pop(),
        )
      }
    >
      <div className="pv-imgprev__stage" data-actual={actual || undefined}>
        {error ? (
          <p className="pv-imgprev__note">Couldn't show {file}: {error}</p>
        ) : url ? (
          <img
            src={url}
            alt={file}
            title={actual ? "Click to fit" : "Click for actual size"}
            onClick={() => setActual(!actual)}
            onLoad={(e) => setDims({ url, w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
          />
        ) : (
          <p className="pv-imgprev__note">Reading {file}…</p>
        )}
      </div>
      <div className="pv-imgprev__info">
        {[shown && `${shown.w} × ${shown.h}`, size !== undefined && formatBytes(size), actual ? "actual size" : "fitted"].filter(Boolean).join(" · ")}
      </div>
    </div>
  );
}

/**
 * An image file (png, jpg, gif, webp…) opened in the Code view: the picture, not its bytes. Read
 * again after files are written here, when it changes on disk, and with each snapshot.
 */
export function ImagePreview({ root, file, sha, version }: { root: string; file: string; sha: string; version?: unknown }) {
  const written = useCodeEditor((s) => s.written);
  const disk = useDiskVersion(root, file, sha);
  const [got, setGot] = useState<{ key: string; url?: string; size?: number; error?: string }>();
  const key = `${root}|${file}|${sha}`;
  useEffect(() => {
    let live = true;
    let url: string | undefined;
    fetch(rawFileUrl(root, file, sha), { cache: "no-store" })
      .then(async (res) => {
        if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${res.status}`);
        const blob = await res.blob();
        url = URL.createObjectURL(blob);
        if (live) setGot({ key, url, size: blob.size });
        else URL.revokeObjectURL(url);
      })
      .catch((e: Error) => live && setGot({ key, error: e.message }));
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [root, file, sha, key, written, version, disk]);
  const now = got?.key === key ? got : undefined;
  return <Picture url={now?.url} file={file} size={now?.size} error={now?.error} />;
}

/** An SVG's picture, from the text as typed (in an image: its scripts never run). */
export function SvgPreview({ file }: { file: string }) {
  const text = useLiveText(file);
  const blob = useMemo(() => (text === undefined ? undefined : new Blob([text], { type: "image/svg+xml" })), [text]);
  const url = useMemo(() => (blob ? URL.createObjectURL(blob) : undefined), [blob]);
  useEffect(() => () => void (url && URL.revokeObjectURL(url)), [url]);
  return <Picture url={url} file={file} size={blob?.size} />;
}

/** The picture on the clipboard (as PNG where the browser takes only that). */
async function copyImage(url: string) {
  try {
    const blob = await fetch(url).then((r) => r.blob());
    const png = blob.type === "image/png" ? blob : await toPng(blob);
    await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
    useExplorer.getState().notify("Copied the image");
  } catch {
    useExplorer.getState().notify("Couldn't copy the image");
  }
}

async function toPng(blob: Blob): Promise<Blob> {
  const bmp = await createImageBitmap(blob);
  const c = document.createElement("canvas");
  c.width = bmp.width;
  c.height = bmp.height;
  c.getContext("2d")!.drawImage(bmp, 0, 0);
  return new Promise((ok, fail) => c.toBlob((b) => (b ? ok(b) : fail(new Error("no png"))), "image/png"));
}
