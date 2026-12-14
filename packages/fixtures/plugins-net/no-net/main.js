// Calls every v2 method without the permissions (spec F0.5, F2.14, F5.7): each must be refused.
const code = async (p) => {
  try {
    await p;
    return "ok";
  } catch (e) {
    return (e && e.code) || "no";
  }
};
rae.commands.register("report", async () => {
  const r = {};
  r.net = await code(rae.net.fetch("https://api.linear.app/graphql"));
  r.has = await code(rae.secrets.has("api-key"));
  r.git = await code(rae.git.current());
  r.branch = await code(rae.git.createBranch("feature/x"));
  r.thread = await code(rae.threads.start({ title: "x", prompt: "y" }));
  r.view = await code(rae.views.set("nope", { rows: [] }));
  await rae.ui.notify("nonet " + JSON.stringify(r));
});
