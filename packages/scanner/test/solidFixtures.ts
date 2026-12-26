/** Solid (routes in code), SolidStart (routes in files) and tRPC: golden snapshots, solid.test.ts, trpc.test.ts. */
export const SOLID_PROJECTS: Record<string, Record<string, string>> = {
  solid: {
    "package.json": `{ "name": "sol", "dependencies": { "solid-js": "1", "@solidjs/router": "0.15" } }`,
    "src/index.tsx": `import { render } from "solid-js/web";
import { lazy } from "solid-js";
import { Route, Router } from "@solidjs/router";
import { Shell } from "./Shell";
import { Users } from "./Users";
import { loadUsers } from "./api";
const About = lazy(() => import("./About"));
render(() => (
  <Router root={Shell}>
    <Route path="/" component={About} />
    <Route path="/users">
      <Route path="/" component={Users} preload={loadUsers} />
      <Route path="/:id" component={lazy(() => import("./User"))} />
    </Route>
  </Router>
), document.body);
`,
    "src/Shell.tsx": `import { A } from "@solidjs/router";\nexport function Shell(props) {\n  return <main><A href="/users/7">Seven</A>{props.children}</main>;\n}\n`,
    "src/About.tsx": `export default function About() { return <p>About</p>; }\n`,
    "src/User.tsx": `export default function User() { return <p>User</p>; }\n`,
    "src/api.ts": `export const loadUsers = () => fetch("/api/users");\nexport const drop = (id) => fetch(\`/api/users/\${id}\`, { method: "DELETE" });\n`,
    "src/Row.tsx": `export const Row = (props) => <li>{props.name}</li>;\nexport const Empty = () => <p>None</p>;\n`,
    "src/Users.tsx": `import { createResource, For, Match, Show, Switch } from "solid-js";
import { Dynamic } from "solid-js/web";
import { drop, loadUsers } from "./api";
import { Empty, Row } from "./Row";
export function Users() {
  const [users] = createResource(() => loadUsers());
  return (
    <Show when={users()} fallback={<i>…</i>}>
      <For each={users()} fallback={<Empty />}>{(u) => <Row name={u.name} />}</For>
      <Switch fallback={<b>?</b>}>
        <Match when={users().length > 9}><u>many</u></Match>
      </Switch>
      <Dynamic component={Empty} />
      <button on:click={() => drop(1)}>x</button>
    </Show>
  );
}
`,
  },
  solidstart: {
    "package.json": `{ "name": "ss", "dependencies": { "solid-js": "1", "@solidjs/start": "1", "@solidjs/router": "0.15" } }`,
    "src/app.tsx": `import { Router } from "@solidjs/router";\nimport { FileRoutes } from "@solidjs/start/router";\nexport default function App() { return <Router><FileRoutes /></Router>; }\n`,
    "src/routes/index.tsx": `export default function Home() { return <a href="/users/3">3</a>; }\n`,
    "src/routes/users.tsx": `export default function UsersLayout(props) { return <div>{props.children}</div>; }\n`,
    "src/routes/users/index.tsx": `export default function Users() { return <p>all</p>; }\n`,
    "src/routes/users/[id].tsx": `export default function User() { return <p>one</p>; }\n`,
    "src/routes/(auth)/login.tsx": `export default function Login() { return <p>in</p>; }\n`,
    "src/routes/api/ping.ts": `export function GET() { return new Response("pong"); }\n`,
    "src/routes/[...rest].tsx": `export default function Missing() { return <p>404</p>; }\n`,
  },
  trpc: {
    "package.json": `{ "name": "tr", "dependencies": { "@trpc/server": "11", "@trpc/client": "11", "react": "19" } }`,
    "server/trpc.ts": `import { initTRPC } from "@trpc/server";
const t = initTRPC.create();
export const router = t.router;
export const mergeRouters = t.mergeRouters;
export const publicProcedure = t.procedure.use(async ({ next }) => next());
export const protectedProcedure = publicProcedure.use(isUser);
async function isUser({ next }) { await fetch("https://id.example.com/me"); return next(); }
`,
    "server/posts.ts": `import { protectedProcedure, publicProcedure, router } from "./trpc";
import { byId } from "./byId";
export const postsRouter = router({
  list: publicProcedure.query(async () => {
    const { listPosts } = await import("./list");
    return listPosts();
  }),
  byId: publicProcedure.input(String).query(byId),
  admin: router({ remove: protectedProcedure.mutation(({ input }) => fetch("https://db.example.com/" + input, { method: "DELETE" })) }),
});
`,
    "server/byId.ts": `export const byId = async () => 1;\nexport const other = 2;\n`,
    "server/list.ts": `export const listPosts = () => fetch("https://db.example.com/posts");\nexport const more = 1;\n`,
    "server/ping.ts": `import { publicProcedure } from "./trpc";\nexport const ping = publicProcedure.query(() => "pong");\n`,
    "server/root.ts": `import { mergeRouters, router } from "./trpc";\nimport { ping } from "./ping";\nimport { postsRouter } from "./posts";\nconst misc = router({ ping });\nexport const appRouter = mergeRouters(misc, router({ posts: postsRouter }));\nexport type AppRouter = typeof appRouter;\n`,
    "app/Posts.tsx": `import { trpc } from "./client";
export function Posts() {
  const { data } = trpc.posts.list.useQuery();
  const remove = trpc.posts.admin.remove.useMutation();
  return <button onClick={() => remove.mutate("1")}>{data}</button>;
}
`,
    "app/client.ts": `import { createTRPCReact } from "@trpc/react-query";\nimport type { AppRouter } from "../server/root";\nexport const trpc = createTRPCReact<AppRouter>();\n`,
  },
};
