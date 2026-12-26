/** Routers whose routes are written in code, and Expo Router's files: golden snapshots and codeRoutes.test.ts. */
const page = (name: string, body = "<p />") => `export function ${name}() { return ${body}; }\n`;

export const CODE_ROUTE_PROJECTS: Record<string, Record<string, string>> = {
  // React Router as a library: a router object, lists in other files, constants, lazy files, <Routes> under a splat
  "router-object": {
    "package.json": `{ "name": "ro", "dependencies": { "react": "19", "react-router": "7" } }`,
    "src/main.tsx": `import { createRoot } from "react-dom/client";\nimport { RouterProvider } from "react-router/dom";\nimport { router } from "./router";\ncreateRoot(document.body).render(<RouterProvider router={router} />);\n`,
    "src/router.tsx": `import { createBrowserRouter, Navigate } from "react-router";
import { paths } from "./paths";
import { adminRoutes } from "./admin/routes";
import more from "./more";
import { Shell, Broken } from "./Shell";
import { Auth } from "./Auth";
import { Home } from "./Home";
import { Admin } from "./admin/Admin";
import { usersLoader } from "./api";
export const router = createBrowserRouter([
  {
    path: "/",
    element: <Auth><Shell /></Auth>,
    errorElement: <Broken />,
    children: [
      { index: true, element: <Home /> },
      { path: paths.users.list, lazy: () => import("./Users"), loader: usersLoader },
      { path: \`\${paths.users.list}/:id\`, lazy: async () => { const { UserPage } = await import("./User"); return { Component: UserPage }; } },
      { path: "old", element: <Navigate to="/users" /> },
      { path: "admin/*", element: <Admin /> },
      { children: [...adminRoutes, ...more] },
    ],
  },
  { path: "*", Component: Broken },
]);
`,
    "src/paths.ts": `export const paths = { users: { list: "users" } };\n`,
    "src/api.ts": `export async function usersLoader() { return fetch("/api/users"); }\n`,
    "src/Auth.tsx": `export function Auth({ children }: { children: unknown }) { return <>{children as never}</>; }\n`,
    "src/Shell.tsx": `import { NavLink, Outlet } from "react-router";\nexport function Shell() { return <main><NavLink to="/users">Users</NavLink><Outlet /></main>; }\nexport function Broken() { return <p>!</p>; }\n`,
    "src/Home.tsx": `import { Link, useNavigate } from "react-router";\nexport function Home() { const navigate = useNavigate(); return <><Link to="/users/7">Seven</Link><button onClick={() => navigate("/reports")} /></>; }\n`,
    "src/Users.tsx": `export function Component() { return <ul />; }\nexport function ErrorBoundary() { return <p />; }\n`,
    "src/User.tsx": page("UserPage"),
    "src/admin/routes.tsx": `import { Reports } from "./Reports";\nexport const adminRoutes = [{ path: "reports", element: <Reports /> }];\n`,
    "src/admin/Reports.tsx": page("Reports"),
    "src/admin/Admin.tsx": `import { Route, Routes } from "react-router";\nimport { Reports } from "./Reports";\nconst Logs = () => <pre />;\nexport function Admin() { return <Routes><Route index element={<Reports />} /><Route path="logs" element={<Logs />} /></Routes>; }\n`,
    "src/more.tsx": `import { Reports } from "./admin/Reports";\nexport default [{ path: "more", element: <Reports /> }];\n`,
  },
  // v5: <Switch>, component / render, a path list, a route of the project's own, a page wrapped in connect()
  "router-switch": {
    "package.json": `{ "name": "rs", "dependencies": { "react": "16", "react-router-dom": "5" } }`,
    "src/index.jsx": `import { render } from "react-dom";\nimport { BrowserRouter, Route } from "react-router-dom";\nimport App from "./App";\nrender(<BrowserRouter><Route path="/" component={App} /></BrowserRouter>, document.body);\n`,
    "src/App.jsx": `import { connect } from "react-redux";
import { Redirect, Route, Switch } from "react-router-dom";
import { Home, Item, Profile, Secret, Lost } from "./pages";
import PrivateRoute from "./PrivateRoute";
import { draftsPath } from "./paths";
function App({ admin }) {
  return (
    <Switch>
      <Route exact path="/" component={Home} />
      <Route exact path={["/items/:id(\\\\d+)", "/i/:id"]} render={() => <Item />} />
      <Route exact path="/@:name" component={Profile} />
      {admin && <PrivateRoute exact path={draftsPath()} component={Secret} />}
      <Redirect exact from="/home" to="/" />
      <Route component={Lost} />
    </Switch>
  );
}
export default connect((s) => s)(App);
`,
    "src/paths.js": `export function draftsPath() { return "/drafts"; }\n`,
    "src/PrivateRoute.jsx": `import { Route } from "react-router-dom";\nexport default function PrivateRoute({ component: C, ...rest }) { return <Route {...rest} render={() => <C />} />; }\n`,
    "src/pages.jsx": `import { useHistory } from "react-router-dom";\nexport const Home = () => { const history = useHistory(); return <button onClick={() => history.push("/items/3")} />; };\n${["Item", "Profile", "Secret", "Lost"].map((n) => page(n)).join("")}`,
  },
  wouter: {
    "package.json": `{ "name": "w", "dependencies": { "react": "19", "wouter": "3" } }`,
    "src/App.tsx": `import { lazy } from "react";
import { Route, Switch, useLocation } from "wouter";
import { Home, Item, Settings, Lost } from "./pages";
const About = lazy(() => import("./About"));
export function App() {
  const [, setLocation] = useLocation();
  return (
    <>
      <button onClick={() => setLocation("/about")} />
      <Switch>
        <Route path="/"><Home /></Route>
        <Route path="/about" component={About} />
        <Route path="/items/:id">{(params) => <Item id={params.id} />}</Route>
        <Route path="/app" nest><Route path="/settings"><Settings /></Route></Route>
        <Route><Lost /></Route>
      </Switch>
    </>
  );
}
`,
    "src/About.tsx": `export default function About() { return <p />; }\n`,
    "src/pages.tsx": `${["Home", "Settings", "Lost"].map((n) => page(n)).join("")}export function Item({ id }: { id: string }) { return <p>{id}</p>; }\n`,
  },
  expo: {
    "package.json": `{ "name": "e", "dependencies": { "expo": "54", "expo-router": "6" } }`,
    "app/_layout.tsx": `import { Stack } from "expo-router";\nexport default function Root() { return <Stack />; }\n`,
    "app/(tabs)/_layout.tsx": `import { Tabs } from "expo-router";\nexport default function TabsLayout() { return <Tabs />; }\n`,
    "app/(tabs)/index.tsx": `import { Link, router } from "expo-router";\nexport default function Home() { return <><Link href="/users/7">Seven</Link><Link href={{ pathname: "/docs/[...rest]" }}>Docs</Link></>; }\nexport function go() { router.push("/settings"); }\n`,
    "app/(tabs)/settings.tsx": `export default function Settings() { return null; }\n`,
    "app/(tabs)/settings.web.tsx": `export default function WebSettings() { return null; }\n`,
    "app/users/[id].tsx": `export default function User() { return null; }\n`,
    "app/docs/[...rest].tsx": `export default function Docs() { return null; }\n`,
    "app/+not-found.tsx": `export default function Lost() { return null; }\n`,
    "app/+html.tsx": `export default function Html() { return null; }\n`,
    "app/api/hello+api.ts": `import { secret } from "../../lib/secret";\nexport function GET() { return Response.json(secret); }\nexport function POST() { return Response.json({}); }\n`,
    "lib/secret.ts": `export const secret = "s";\n`,
  },
  // TanStack Router with its routes in code
  "tanstack-code": {
    "package.json": `{ "name": "tc", "dependencies": { "react": "19", "@tanstack/react-router": "1" } }`,
    "src/main.tsx": `import { createRootRoute, createRoute, createRouter, lazyRouteComponent, RouterProvider } from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { Home, Login, Post, Root, Shell, Team } from "./pages";
const rootRoute = createRootRoute({ component: Root });
const indexRoute = createRoute({ getParentRoute: () => rootRoute, path: "/", component: Home });
export const postsRoute = createRoute({ getParentRoute: () => rootRoute, path: "posts" }).lazy(() => import("./posts.lazy").then((d) => d.Route));
const postsIndex = createRoute({ getParentRoute: () => postsRoute, path: "/", component: () => <p>Pick</p> });
const postRoute = createRoute({ getParentRoute: () => postsRoute, path: "$postId", component: Post });
const loginRoute = createRoute({ getParentRoute: () => rootRoute, path: "login" }).update({ component: Login });
const shellRoute = createRoute({ getParentRoute: () => rootRoute, id: "shell", component: Shell });
const teamRoute = createRoute({ getParentRoute: () => shellRoute, path: "team/$id", component: Team });
const aboutRoute = createRoute({ getParentRoute: () => rootRoute, path: "about", component: lazyRouteComponent(() => import("./About"), "About") });
const router = createRouter({ routeTree: rootRoute.addChildren([indexRoute, postsRoute.addChildren([postsIndex, postRoute]), loginRoute, shellRoute.addChildren([teamRoute]), aboutRoute]) });
createRoot(document.body).render(<RouterProvider router={router} />);
`,
    "src/posts.lazy.tsx": `import { createLazyRoute, Outlet } from "@tanstack/react-router";\nexport const Route = createLazyRoute("/posts")({ component: Posts });\nfunction Posts() { return <section><Outlet /></section>; }\n`,
    "src/About.tsx": page("About"),
    "src/pages.tsx": `import { Outlet } from "@tanstack/react-router";\n${["Root", "Shell"].map((n) => page(n, "<main><Outlet /></main>")).join("")}${["Home", "Login", "Post", "Team"].map((n) => page(n)).join("")}`,
  },
};
