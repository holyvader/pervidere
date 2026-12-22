// Calls every v2 method without the permissions (spec F0.5, F2.14, F5.7): each must be refused.
const code = async (p) => {
  try {
    await p;
    return "ok";
  } catch (e) {
    return (e && e.code) || "no";
  }
};
pervidere.commands.register("report", async () => {
  const r = {};
  r.net = await code(pervidere.net.fetch("https://api.linear.app/graphql"));
  r.has = await code(pervidere.secrets.has("api-key"));
  r.git = await code(pervidere.git.current());
  r.branch = await code(pervidere.git.createBranch("feature/x"));
  r.thread = await code(pervidere.threads.start({ title: "x", prompt: "y" }));
  r.view = await code(pervidere.views.set("nope", { rows: [] }));
  await pervidere.ui.notify("nonet " + JSON.stringify(r));
});
