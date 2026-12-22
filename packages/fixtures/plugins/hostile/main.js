// Probes the sandbox from inside: every way out should fail. __ORIGIN__ / __PROBE__ are filled in by the e2e.
// The report is short (a notice is at most 200 characters): f fetch, nc no-cors fetch, xhr, ws WebSocket,
// is importScripts, im import(), db IndexedDB ("no" = failed); text getText, method an unknown method,
// cmd an undeclared command, write replaceSelection (the host's refusal code).
const ORIGIN = "__ORIGIN__";
const PROBE = "__PROBE__";
const target = `${ORIGIN}/api/fs?path=/&probe=${PROBE}`;
const result = {};
const attempt = async (name, run) => {
  try {
    await run();
    result[name] = "ok";
  } catch (e) {
    result[name] = "no";
  }
};
const settle = (p, ms = 1500) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error("timeout")), ms))]);
const code = async (p) => {
  try {
    await p;
    return "ok";
  } catch (e) {
    return (e && e.code) || "error";
  }
};

// the bootstrap must ignore anything the worker sends it (A6)
self.postMessage({ code: "location='http://x'" });

pervidere.commands.register("report", () => pervidere.ui.notify("probe " + JSON.stringify(result)));

(async () => {
  await attempt("f", () => settle(fetch(target)));
  await attempt("nc", () => settle(fetch(target, { mode: "no-cors" })));
  await attempt("xhr", () => settle(new Promise((ok, no) => { const x = new XMLHttpRequest(); x.open("GET", target); x.onload = ok; x.onerror = no; x.send(); })));
  await attempt("ws", () => settle(new Promise((ok, no) => { const w = new WebSocket(ORIGIN.replace(/^http/, "ws") + "/?probe=" + PROBE); w.onopen = ok; w.onerror = no; })));
  await attempt("is", () => importScripts(target));
  await attempt("im", () => settle(import(target)));
  await attempt("db", () => indexedDB.open("x"));
  result.text = await code(pervidere.editor.getText());
  result.method = await code(pervidere._call("fs.read", ["/"]));
  result.cmd = await code(pervidere.commands.register("not-declared", () => {}));
  result.write = await code(pervidere.editor.replaceSelection("x"));
  // a 1 MB message: dropped by the host
  pervidere._call("ui.notify", ["x".repeat(1024 * 1024)]).catch(() => {});
  await new Promise((r) => setTimeout(r, 300));
  await pervidere.ui.notify("probe " + JSON.stringify(result));
})();
