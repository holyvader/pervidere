import { describe, expect, test } from "bun:test";
import { fakeNet } from "../src/fakeNet.ts";
import { MEDIA, NetError, NetLimiter, okMediaType, okRange, pluginMedia, sniffMedia } from "../src/pluginNet.ts";

// Bart (2026-12-15): a ticket's pictures, videos and recordings, streamed through the app with the plugin's secret
const basic = { id: "api-token", label: "Jira API token", userHost: { suffix: ".atlassian.net" }, header: "Authorization", scheme: "basic" } as const;
const jira = { id: "jira", manifest: { network: { hosts: ["api.atlassian.com"] }, secrets: [basic] }, savedHosts: { "api-token": "acme.atlassian.net" } } as never;
const linear = { id: "linear", manifest: { network: { hosts: ["api.linear.app", "uploads.linear.app"] }, secrets: [{ id: "api-key", label: "Linear API key", hosts: ["api.linear.app", "uploads.linear.app"], header: "Authorization" }] } } as never;
const jiraKey = async () => "bart@acme.test:jira_tok_test";
const linearKey = async () => "lin_api_test";
const file = (id: string, redirect = true) => `https://acme.atlassian.net/rest/api/3/attachment/content/${id}${redirect ? "?redirect=false" : ""}`;
const bytes = async (it: AsyncIterable<Uint8Array>) => {
  let n = 0;
  for await (const c of it) n += c.length;
  return n;
};
const code = async (p: Promise<unknown>) => {
  try {
    await p;
    return "ok";
  } catch (e) {
    return e instanceof NetError ? e.code : String(e);
  }
};

describe("media types and ranges", () => {
  test("bitmaps, videos and recordings only; never SVG, HTML, PDF or JSON", () => {
    expect(okMediaType("image/PNG; charset=binary")).toBe("image/png");
    expect(okMediaType("video/mp4")).toBe("video/mp4");
    expect(okMediaType("audio/mp4")).toBe("audio/mp4");
    for (const t of ["image/svg+xml", "text/html", "application/pdf", "application/json", "video/x-evil", undefined, ""]) expect(okMediaType(t)).toBeUndefined();
  });
  test("one bytes= range passes; anything else is dropped", () => {
    expect(okRange("bytes=0-")).toBe("bytes=0-");
    expect(okRange("bytes=100-199")).toBe("bytes=100-199");
    for (const r of ["bytes=-", "bytes=0-1,5-9", "items=0-1", "bytes=0-1\r\nx: y", undefined]) expect(okRange(r)).toBeUndefined();
  });
});

describe("pluginMedia", () => {
  test("Jira: the saved site's attachment, streamed with the token the server adds; a picture's type and length", async () => {
    const w = fakeNet();
    const m = await pluginMedia(jira, file("10001"), undefined, w.deps, jiraKey);
    expect(m.status).toBe(200);
    expect(m.headers["content-type"]).toBe("image/png");
    const n = await bytes(m.body);
    expect(String(n)).toBe(m.headers["content-length"]!);
    expect(w.log.at(-1)).toMatchObject({ host: "acme.atlassian.net", key: "test", emailOk: true });
    expect(w.log.at(-1)!.headers).toContain("authorization");
  });
  test("a recording seeks: the Range goes to the site and the 206 comes back with its Content-Range", async () => {
    const w = fakeNet();
    const m = await pluginMedia(jira, file("10004"), "bytes=1000-1999", w.deps, jiraKey);
    expect(m.status).toBe(206);
    expect(m.headers).toMatchObject({ "content-type": "audio/mp4", "content-range": "bytes 1000-1999/65536", "accept-ranges": "bytes", "content-length": "1000" });
    expect(await bytes(m.body)).toBe(1000);
    expect(w.log.at(-1)!.range).toBe("bytes=1000-1999");
  });
  test("without ?redirect=false Jira redirects: refused, never followed", async () => {
    const w = fakeNet();
    expect(await code(pluginMedia(jira, file("10001", false), undefined, w.deps, jiraKey))).toBe("redirect");
    expect(w.log.some((e) => e.host === "api.media.atlassian.com")).toBe(false);
  });
  test("a log file isn't media: unsupported; a missing file comes back as its 404", async () => {
    const w = fakeNet();
    expect(await code(pluginMedia(jira, file("10005"), undefined, w.deps, jiraKey))).toBe("unsupported");
    expect((await pluginMedia(jira, file("99999"), undefined, w.deps, jiraKey)).status).toBe(404);
  });
  test("only the plugin's own sites, over https, no ports; another site's token is never sent", async () => {
    const w = fakeNet();
    expect(await code(pluginMedia(jira, "https://evil.test/p.png", undefined, w.deps, jiraKey))).toBe("denied");
    expect(await code(pluginMedia(jira, "http://acme.atlassian.net/x.png", undefined, w.deps, jiraKey))).toBe("denied");
    expect(await code(pluginMedia(jira, "https://other.atlassian.net/x.png", undefined, w.deps, jiraKey))).toBe("denied");
    expect(await code(pluginMedia(jira, 7, undefined, w.deps, jiraKey))).toBe("invalid");
    expect(w.log).toEqual([]);
  });
  test("Linear: a picture on uploads.linear.app with the API key; no key → 401 back", async () => {
    const w = fakeNet();
    const m = await pluginMedia(linear, "https://uploads.linear.app/fake/shot.png", undefined, w.deps, linearKey);
    expect([m.status, m.headers["content-type"]]).toEqual([200, "image/png"]);
    expect(w.log.at(-1)).toMatchObject({ host: "uploads.linear.app", key: "test" });
    expect((await pluginMedia(linear, "https://uploads.linear.app/fake/shot.png", undefined, w.deps, async () => "nope")).status).toBe(401);
  });
  test("no key saved: no_secret, nothing sent", async () => {
    const w = fakeNet();
    expect(await code(pluginMedia(linear, "https://uploads.linear.app/fake/shot.png", undefined, w.deps, async () => null))).toBe("no_secret");
    expect(w.log).toEqual([]);
  });
  test("its own limits: 6 at once, 240 a minute", () => {
    const l = new NetLimiter(() => 0, MEDIA);
    const slots = Array.from({ length: 6 }, () => l.take("jira"));
    expect(slots.every((s) => "done" in s)).toBe(true);
    expect("busy" in l.take("jira")).toBe(true);
  });
});

// Bart (2026-12-15): on his real Jira none of the files loaded. The site can send a file on to its media service
// (a 303 with a signed link) even with ?redirect=false, can label it application/octet-stream, and refuses a narrow Accept.
describe("Jira's media service", () => {
  const jiraMedia = { id: "jira", manifest: { network: { hosts: ["api.media.atlassian.com"] }, secrets: [basic] }, savedHosts: { "api-token": "acme.atlassian.net" } } as never;
  test("a redirect to the media service is followed, without the token", async () => {
    const w = fakeNet();
    const m = await pluginMedia(jiraMedia, file("10003"), "bytes=0-99", w.deps, jiraKey);
    expect(m.status).toBe(206);
    expect(m.headers).toMatchObject({ "content-type": "video/mp4", "content-range": "bytes 0-99/262144" });
    expect(await bytes(m.body)).toBe(100);
    const [site, media] = w.log.slice(-2);
    expect(site).toMatchObject({ host: "acme.atlassian.net", key: "test" });
    expect(site!.headers).toContain("authorization");
    expect(media).toMatchObject({ host: "api.media.atlassian.com", range: "bytes=0-99" });
    expect(media!.headers).not.toContain("authorization");
  });
  test("a redirect to a host the plugin doesn't list is refused", async () => {
    const w = fakeNet();
    expect(await code(pluginMedia(jira, file("10003"), undefined, w.deps, jiraKey))).toBe("redirect");
  });
  test("a picture sent as application/octet-stream is told by its bytes", async () => {
    const w = fakeNet();
    const m = await pluginMedia(jiraMedia, file("10002"), undefined, w.deps, jiraKey);
    expect(m.headers["content-type"]).toBe("image/png");
    expect(String(await bytes(m.body))).toBe(m.headers["content-length"]!);
  });
  test("an unlabelled file that isn't a picture, video or recording is refused", async () => {
    expect(sniffMedia(new TextEncoder().encode("<svg xmlns="))).toBeUndefined();
    expect(sniffMedia(new TextEncoder().encode("%PDF-1.7"))).toBeUndefined();
    expect(sniffMedia(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(sniffMedia(new TextEncoder().encode("\0\0\0\x20ftypisom"))).toBe("video/mp4");
  });
  test("any Accept (a narrow one gets 406 from Jira)", async () => {
    const w = fakeNet();
    await bytes((await pluginMedia(jiraMedia, file("10001"), undefined, w.deps, jiraKey)).body);
    expect(w.log.at(-1)!.headers).toContain("accept");
  });
});
