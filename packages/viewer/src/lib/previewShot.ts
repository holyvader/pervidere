import type { PreviewBox, PreviewMark, PreviewShotStep } from "@pervidere/schema";

/*
 * Live preview screenshots (the page's menu ▸ Screenshot, the bar's camera). The page is on another
 * origin (the preview proxy), so its pixels can't be read from here: the window is captured instead
 * (getDisplayMedia; the desktop app grants its own window without asking, packages/desktop/main.cjs;
 * a browser asks to share this tab) and the frame's part of it cropped. The page script does the
 * rest over postMessage (`PreviewShotStep`): where the region is, scrolling a tall one slice by
 * slice (whole page, a long component), hiding the hover / selection marks and fixed / sticky
 * elements (a whole page keeps them on its top slice only; a component never has what floats over
 * it). The result is a PNG at the screen's pixel density.
 */

export type ShotWhat = "view" | "page" | "component" | "changed";

/** The page's answer to a step. */
export interface ShotAnswer {
  region?: PreviewBox;
  scroll: { x: number; y: number };
  view: { w: number; h: number };
}

export interface ShotPage {
  frame: () => HTMLIFrameElement | null;
  step: (s: PreviewShotStep) => Promise<ShotAnswer>;
}

export interface Shot {
  blob: Blob;
  /** CSS px. */
  width: number;
  height: number;
  /** Taller than a picture can be: cut at `height`. */
  cut: boolean;
}

/** The tallest picture, in device px (canvases stop well past this; a PNG this size is already large). */
export const MAX_SHOT_PX = 16384;

/** A part of the region, in page y: from, up to. */
export interface Slice {
  from: number;
  to: number;
}

/** A file name for a shot: the project, the page's path, what was taken. */
export function shotName(project: string, path: string, what: string): string {
  const slug = (s: string) =>
    s
      .replace(/[?#].*$/, "")
      .replace(/[^\w.-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60);
  return [slug(project), slug(path) || "home", slug(what)].filter(Boolean).join("-") + ".png";
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Up to `n` new video frames, or `max` ms (a still page sends none: the last frame is current). */
function frames(video: HTMLVideoElement, n: number, max: number): Promise<void> {
  return new Promise((done) => {
    let left = n;
    const timer = setTimeout(done, max);
    const tick = () => {
      if (--left <= 0) {
        clearTimeout(timer);
        done();
      } else video.requestVideoFrameCallback(tick);
    };
    if (typeof video.requestVideoFrameCallback === "function") video.requestVideoFrameCallback(tick);
  });
}

/** That window as a video (the desktop app's own frame, or the tab a browser was told to share). */
async function captureWindow(w: Window): Promise<{ video: HTMLVideoElement; stop: () => void }> {
  if (!w.navigator.mediaDevices?.getDisplayMedia) throw new Error("this browser can't capture the page");
  const stream = await w.navigator.mediaDevices.getDisplayMedia({
    video: { displaySurface: "browser", frameRate: 30, width: { ideal: Math.round(w.innerWidth * w.devicePixelRatio) }, height: { ideal: Math.round(w.innerHeight * w.devicePixelRatio) } },
    audio: false,
    // Chrome: offer this tab only, no other tab, window or screen
    preferCurrentTab: true,
    selfBrowserSurface: "include",
    surfaceSwitching: "exclude",
    monitorTypeSurfaces: "exclude",
  } as DisplayMediaStreamOptions);
  const stop = () => stream.getTracks().forEach((t) => t.stop());
  const surface = stream.getVideoTracks()[0]?.getSettings().displaySurface;
  if (surface === "monitor" || surface === "window") {
    stop();
    throw new Error("share this tab, not a window or a screen");
  }
  const video = w.document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.srcObject = stream;
  try {
    await video.play();
    for (let i = 0; i < 50 && !video.videoWidth; i++) await sleep(20);
    if (!video.videoWidth) throw new Error("the capture sent no picture");
  } catch (e) {
    stop();
    throw e;
  }
  return { video, stop };
}

/**
 * Takes a screenshot of the page in the frame: `what` = the visible area, the whole page (its full
 * height when the document scrolls), instances (`ids`: their union), with `outline` (the changed
 * components' marks) the only ones drawn. `settleMs`: time for the viewer's menu to fade first.
 */
export async function takeShot(page: ShotPage, what: "view" | "page" | "ids", opts: { ids?: number[]; outline?: PreviewMark[]; settleMs: number }): Promise<Shot> {
  // the window the page is in: the app's, or the preview's own
  const w = page.frame()?.ownerDocument.defaultView ?? window;
  const cap = await captureWindow(w);
  let begun = false;
  try {
    await sleep(opts.settleMs);
    const begin = await page.step({ op: "begin", what, ids: opts.ids, outline: opts.outline });
    begun = true;
    const region = begin.region;
    if (!region) throw new Error(what === "ids" ? "it isn't on the page any more" : "the page has nothing to show");
    const { video } = cap;
    // the picture's pixels per CSS px: the screen's (a capture a pixel off the window's size is that, stretched)
    const measured = video.videoWidth / w.innerWidth;
    const scale = Math.abs(measured - w.devicePixelRatio) / w.devicePixelRatio < 0.02 ? w.devicePixelRatio : measured;
    const maxH = MAX_SHOT_PX / scale;
    const cut = region.h > maxH && what !== "view";
    /**
     * The page's rows the capture shows whole, as scrolled (`scroll`): the frame may start part way
     * into a screen pixel (bars sized in fractions), and that row blends with what's around it.
     */
    const band = (scroll: { y: number }) => {
      const frame = page.frame();
      if (!frame) throw new Error("the page was closed");
      const box = frame.getBoundingClientRect();
      const sy = video.videoHeight / w.innerHeight;
      const top = box.top + frame.clientTop;
      const bottom = Math.min(top + frame.clientHeight, w.innerHeight);
      // on whole picture pixels of the page too, so slices meet without a blended row; two pixels in
      // from each edge, as a capture a pixel narrower than the window (the desktop app's, at an odd
      // width) is scaled and blends its edge rows. `end`: the bottom as far as it goes (the page's last slice)
      const at = (edge: number) => Math.floor((scroll.y + (Math.floor(bottom * sy) - 2 * edge) / sy - top) * sy) / sy;
      return { top: Math.ceil((scroll.y + (Math.ceil(top * sy) + 2) / sy - top) * sy) / sy, bottom: at(1), end: at(0) };
    };
    const b0 = band(begin.scroll);
    // the visible area: the rows shown whole
    const shown = what === "view" ? { ...region, y: b0.top, h: b0.bottom - b0.top } : region;
    const r = { ...shown, h: Math.min(shown.h, maxH) };
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(r.w * scale));
    canvas.height = Math.max(1, Math.round(r.h * scale));
    const g = canvas.getContext("2d");
    if (!g) throw new Error("no canvas to draw on");
    const draw = (slice: Slice, scroll: { x: number; y: number }) => {
      const frame = page.frame();
      if (!frame) throw new Error("the page was closed");
      const box = frame.getBoundingClientRect();
      // the capture's pixels per CSS px (the window may have resized since it started)
      const sx = video.videoWidth / w.innerWidth;
      const sy = video.videoHeight / w.innerHeight;
      const left = box.left + frame.clientLeft + (r.x - scroll.x);
      const top = box.top + frame.clientTop + (slice.from - scroll.y);
      const dy = Math.round((slice.from - r.y) * scale);
      const dh = (slice.to >= r.y + r.h ? canvas.height : Math.round((slice.to - r.y) * scale)) - dy;
      // never the frame's partly covered first row (the page's very top: it starts under a fraction)
      // (on whole capture pixels: a fraction would blend each slice's edge rows with their neighbours)
      const srcTop = Math.round(Math.max(top * sy, Math.ceil((box.top + frame.clientTop) * sy)));
      g.drawImage(video, Math.round(left * sx), srcTop, Math.round(r.w * sx), Math.round((dh / scale) * sy), 0, dy, canvas.width, dh);
    };
    /** Page y drawn up to. */
    let done = r.y + r.h;
    if (r.y >= b0.top && r.y + r.h <= b0.bottom + 0.01) {
      await frames(video, 2, 300);
      draw({ from: r.y, to: r.y + r.h }, begin.scroll);
    } else {
      done = r.y;
      // each slice scrolls the region's next unseen part to the top (the last may overlap the one before)
      let first = true;
      for (let y = r.y; y < r.y + r.h; first = false) {
        // a few pixels short, so the slice starts inside the rows shown whole (`band`)
        const at = await page.step({ op: "scroll", y: first ? y : Math.max(0, y - 4), first: first && what !== "ids" });
        // where the page really went (it stops at its end)
        const b = band(at.scroll);
        let to = Math.min(r.y + r.h, b.bottom);
        // the page goes no further: its last pixel row too
        if (to <= y) to = Math.min(r.y + r.h, b.end);
        if (to <= y || at.scroll.y > y + 1) break;
        await frames(video, 2, 300);
        draw({ from: y, to }, at.scroll);
        y = done = to;
      }
    }
    // the page ended a row short of what it said (a fractional height): no empty row at the bottom
    let out = canvas;
    const rows = Math.round((done - r.y) * scale);
    if (rows > 0 && rows < canvas.height) {
      out = document.createElement("canvas");
      out.width = canvas.width;
      out.height = rows;
      out.getContext("2d")?.drawImage(canvas, 0, 0);
    }
    const blob = await new Promise<Blob | null>((res) => out.toBlob(res, "image/png"));
    if (!blob) throw new Error("the picture couldn't be made");
    return { blob, width: Math.round(r.w), height: Math.round(out.height / scale), cut };
  } finally {
    cap.stop();
    if (begun) await page.step({ op: "end" }).catch(() => undefined);
  }
}
