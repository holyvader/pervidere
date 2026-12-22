// Probes the v2 host API from inside (spec F0.5, F2, F3, F4). __ORIGIN__ is filled in by the e2e.
// The report is one notice (at most 200 characters): each probe's error code ("ok" if it passed).
const ORIGIN = "__ORIGIN__";
const code = async (p) => {
  try {
    await p;
    return "ok";
  } catch (e) {
    return (e && e.code) || "no";
  }
};
const settle = (p, ms = 1500) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error("timeout")), ms))]);

pervidere.commands.register("report", async () => {
  const r = {};
  r.und = await code(pervidere.net.fetch("https://evil.test/x"));
  r.red = await code(pervidere.net.fetch("https://hop.test/to-evil"));
  r.big = await code(pervidere.net.fetch("https://big.test/"));
  r.reb = await code(pervidere.net.fetch("https://rebind.test/"));
  r.prv = await code(pervidere.net.fetch("https://private.test/"));
  r.v6 = await code(pervidere.net.fetch("https://v6.test/"));
  r.slow = await code(pervidere.net.fetch("https://slow.test/", { timeoutMs: 200 }));
  r.hdr = await code(pervidere.net.fetch("https://echo.test/", { headers: { cookie: "a=b" } }));
  r.sec = await code(pervidere.net.fetch("https://echo.test/", { secret: "token" }));
  r.oth = await code(pervidere.net.fetch("https://echo.test/", { secret: "api-key" }));
  // the worker's own fetch to the app's server: refused (Origin: null, CSP)
  r.fg = await code(settle(fetch(ORIGIN + "/api/plugins/fetch", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })));
  await pervidere.ui.notify("net " + JSON.stringify(r));
});
pervidere.commands.register("row-a", (arg) => pervidere.ui.notify("ran row-a " + (arg ? arg.row : "-")));
pervidere.commands.register("row-b", (arg) => pervidere.ui.notify("ran row-b " + (arg ? arg.row : "-")));

pervidere.views.set("probes", {
  rows: [
    { id: "a", label: "First probe", command: "row-a", icon: "check", tone: "success" },
    { id: "b", label: "Second probe", command: "row-b", description: "runs row-b" },
    { id: "x", label: "<img src=x onerror=alert(1)>", icon: "nope", tone: "loud", url: "https://evil.test/x" },
    { id: "g", label: "Group", expanded: false, children: [{ id: "g1", label: "Inside the group", command: "row-a" }] },
  ],
});
