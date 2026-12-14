/** React Router (framework mode, routes.ts) and Remix (flat routes) projects: golden snapshots and reactRouter.test.ts. */

const ROOT = `import { Links, Outlet, Scripts } from "react-router";
export function Layout({ children }: { children: unknown }) { return <html><head><Links /></head><body>{children as never}<Scripts /></body></html>; }
export default function App() { return <Outlet />; }
export function ErrorBoundary() { return <p>Oops</p>; }
`;

export const REACT_ROUTER_PROJECTS: Record<string, Record<string, string>> = {
  "react-router": {
    "package.json": `{ "name": "rr", "dependencies": { "react-router": "7", "@react-router/node": "7" }, "devDependencies": { "@react-router/dev": "7", "@react-router/fs-routes": "7" } }`,
    "react-router.config.ts": `export default { ssr: true };`,
    "app/root.tsx": ROOT,
    "app/routes.ts": `import { type RouteConfig, route, index, layout, prefix } from "@react-router/dev/routes";
import { flatRoutes } from "@react-router/fs-routes";
export default [
  index("./home.tsx"),
  route("about", "./about.tsx"),
  layout("./auth/layout.tsx", [route("login", "./auth/login.tsx"), route("register", "./auth/register.tsx")]),
  ...prefix("concerts", [index("./concerts/home.tsx"), route(":city", "./concerts/city.tsx"), route("trending", "./concerts/trending.tsx")]),
  route("dashboard", "./dashboard.tsx", [index("./dashboard-home.tsx"), route("settings", "./dashboard-settings.tsx")]),
  route(":lang?/categories", "./categories.tsx"),
  route("files/*", "./files.tsx"),
  route("api/items", "./api.items.ts"),
  ...(await flatRoutes({ rootDirectory: "fs" })),
] satisfies RouteConfig;
`,
    "app/home.tsx": `import { Link, useNavigate } from "react-router";
export default function Home() { const navigate = useNavigate(); return <main><Link to="/about">About</Link><Link to={\`/concerts/\${"x"}\`}>City</Link><button onClick={() => navigate("/dashboard/settings")} /></main>; }
`,
    "app/about.tsx": `export default function About() { return <p>About</p>; }`,
    "app/auth/layout.tsx": `import { Outlet } from "react-router";\nexport default function AuthLayout() { return <section><Outlet /></section>; }`,
    "app/auth/login.tsx": `import { Form, redirect } from "react-router";
import { session } from "../session.server";
export async function action() { await session(); return redirect("/dashboard"); }
export default function Login() { return <Form method="post" action="/login"><button /></Form>; }
`,
    "app/auth/register.tsx": `export default function Register() { return <p />; }`,
    "app/session.server.ts": `import { secret } from "./secret";\nexport async function session() { return secret; }`,
    "app/secret.ts": `export const secret = "s";`,
    "app/concerts/home.tsx": `export default function Concerts() { return <ul />; }`,
    "app/concerts/city.tsx": `export async function loader({ params }: { params: { city: string } }) { return { city: params.city }; }\nexport default function City() { return <h1 />; }`,
    "app/concerts/trending.tsx": `import { useFetcher } from "react-router";\nexport default function Trending() { const fetcher = useFetcher(); return <button onClick={() => fetcher.load("/api/items")} />; }`,
    "app/dashboard.tsx": `import { NavLink, Outlet } from "react-router";\nexport default function Dashboard() { return <div><NavLink to="/dashboard">Home</NavLink><Outlet /></div>; }`,
    "app/dashboard-home.tsx": `export default function DashboardHome() { return <p />; }`,
    "app/dashboard-settings.tsx": `export default function Settings() { return <p />; }`,
    "app/categories.tsx": `export default function Categories() { return <p />; }`,
    "app/files.tsx": `export default function Files() { return <p />; }`,
    "app/api.items.ts": `export async function loader() { return Response.json([]); }\nexport async function action() { return Response.json({}); }`,
    "app/fs/blog._index.tsx": `export default function BlogIndex() { return <p />; }`,
    "app/fs/blog.tsx": `import { Outlet } from "react-router";\nexport default function Blog() { return <Outlet />; }`,
    "app/fs/blog.$slug.tsx": `export default function Post() { return <article />; }`,
    "app/components/Button.client.tsx": `export function Button() { return <button />; }`,
  },
  remix: {
    "package.json": `{ "name": "rmx", "dependencies": { "@remix-run/react": "2", "@remix-run/node": "2" }, "devDependencies": { "@remix-run/dev": "2" } }`,
    "app/root.tsx": ROOT.replaceAll('"react-router"', '"@remix-run/react"'),
    "app/routes/_index.tsx": `import { Link } from "@remix-run/react";\nexport default function Index() { return <Link to="/concerts/salt-lake-city">SLC</Link>; }`,
    "app/routes/about.tsx": `export default function About() { return <p />; }`,
    "app/routes/concerts.tsx": `import { Outlet } from "@remix-run/react";\nexport default function Concerts() { return <Outlet />; }`,
    "app/routes/concerts._index.tsx": `export default function ConcertsIndex() { return <p />; }`,
    "app/routes/concerts.$city.tsx": `export default function City() { return <p />; }`,
    "app/routes/concerts.trending.tsx": `export default function Trending() { return <p />; }`,
    "app/routes/concerts_.mine.tsx": `export default function Mine() { return <p />; }`,
    "app/routes/_auth.tsx": `import { Outlet } from "@remix-run/react";\nexport default function Auth() { return <Outlet />; }`,
    "app/routes/_auth.login.tsx": `export default function Login() { return <p />; }`,
    "app/routes/($lang).categories.tsx": `export default function Categories() { return <p />; }`,
    "app/routes/files.$.tsx": `export default function Files() { return <p />; }`,
    "app/routes/sitemap[.]xml.ts": `export async function loader() { return new Response("<urlset />"); }`,
    "app/routes/app.projects/route.tsx": `import { ProjectCard } from "./project-card";\nexport default function Projects() { return <ProjectCard />; }`,
    "app/routes/app.projects/project-card.tsx": `export function ProjectCard() { return <div />; }`,
    "app/routes/app.projects/get-projects.server.ts": `export async function getProjects() { return []; }`,
  },
};
