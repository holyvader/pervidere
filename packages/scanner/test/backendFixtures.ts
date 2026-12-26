/** Servers: golden snapshots, backend.test.ts and the viewer's served test and e2e. */
const PRISMA = `model User {\n  id Int @id\n  email String\n  name String?\n  password String\n}\nmodel Article {\n  id Int @id\n  slug String\n  title String\n  body String\n}\n`;

export const BACKEND_PROJECTS: Record<string, Record<string, string>> = {
  // Express, ES modules: routers in files, a middleware, handlers in place and in a controller, a class
  express: {
    "package.json": `{ "name": "shop-api", "dependencies": { "express": "5", "@prisma/client": "6" } }`,
    "prisma/schema.prisma": PRISMA,
    "src/db.ts": `import { PrismaClient } from "@prisma/client";\nexport const prisma = new PrismaClient();\n`,
    "src/auth.ts": `import type { NextFunction, Request, Response } from "express";
import { prisma } from "./db";
export async function auth(req: Request, res: Response, next: NextFunction) {
  const user = await prisma.user.findUnique({ where: { id: 1 }, select: { id: true } });
  if (!user) return res.sendStatus(401);
  next();
}
export const allow = (role: string) => (req: Request, res: Response, next: NextFunction) => next();
`,
    "src/users.controller.ts": `import type { Request, Response } from "express";
import { prisma } from "./db";
export class UsersController {
  async list(req: Request, res: Response) {
    res.json(await prisma.user.findMany({ select: { id: true, email: true } }));
  }
  create = async (req: Request, res: Response) => {
    res.json(await prisma.user.create({ data: { email: req.body.email, password: "x" } }));
  };
}
export const users = new UsersController();
`,
    "src/routes/users.ts": `import { Router } from "express";
import { allow, auth } from "../auth";
import { users } from "../users.controller";
const router = Router();
router.use(auth);
router.route("/").get(users.list).post(allow("admin"), users.create);
export default router;
`,
    "src/routes/articles.ts": `import { Router } from "express";
import { auth } from "../auth";
import { prisma } from "../db";
import { asyncHandler } from "../async";
export const articles = Router();
const PATH = "/:slug";
articles.get("/", async (req, res) => {
  res.json(await prisma.article.findMany({ select: { slug: true, title: true } }));
});
articles.get(PATH, asyncHandler(async (req, res) => {
  res.json(await find(req.params.slug));
}));
articles.delete(\`\${PATH}/comments/:id(\\\\d+)\`, [auth, allowAll], async (req, res) => {
  await fetch("https://search.example.com/reindex", { method: "POST" });
  const { log } = await import("../log");
  log();
  res.end();
});
function allowAll(req, res, next) { next(); }
async function find(slug: string) { return prisma.article.findFirst({ where: { slug } }); }
`,
    "src/log.ts": `export const log = () => 1;\nexport const level = 2;\n`,
    "src/async.ts": `export const asyncHandler = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);\n`,
    "src/app.ts": `import express, { type NextFunction, type Request, type Response } from "express";
import users from "./routes/users";
import { articles } from "./routes/articles";
import { addHealth } from "./health";
const app = express();
app.set("env", "test");
app.use(express.json());
const list = [{ path: "/users", router: users }, { path: "/articles", router: articles }];
const api = express.Router();
list.forEach((r) => api.use(r.path, r.router));
app.use("/api", api);
addHealth(app);
app.use((err: Error, req: Request, res: Response, next: NextFunction) => { res.status(500).end(); });
app.listen(3000);
`,
    "src/health.ts": `import type { Express } from "express";\nexport function addHealth(app: Express) {\n  app.get("/health", (_req, res) => { res.send("ok"); });\n}\n`,
    "src/app.test.ts": `import express from "express";\nconst app = express();\napp.get("/only-in-a-test", (req, res) => res.end());\n`,
    "src/client.ts": `import axios from "axios";\nexport const loadUsers = () => fetch("/api/users");\nexport const loadArticle = (slug: string) => fetch(\`\${BASE}/articles/\${slug}\`);\nexport const stripe = () => axios.get("https://api.stripe.com/api/users");\n`,
  },
  // CommonJS
  commonjs: {
    "package.json": `{ "name": "cjs-api", "dependencies": { "express": "4" } }`,
    "index.js": `const express = require("express");\nconst app = express();\napp.use("/v1", require("./routes"));\nmodule.exports = app;\n`,
    "routes/index.js": `const { Router } = require("express");\nconst userRoute = require("./user.route");\nconst router = Router();\nconst routes = [{ path: "/users", route: userRoute }];\nfor (const r of routes) router.use(r.path, r.route);\nmodule.exports = router;\n`,
    "routes/user.route.js": `const express = require("express");\nconst controller = require("../controllers/user");\nconst { validate } = require("../middlewares");\nconst router = express.Router();\nrouter.get("/:id", validate("id"), controller.getUser);\nrouter.post("/", controller.createUser);\nmodule.exports = router;\n`,
    "controllers/user.js": `const catchAsync = require("../catchAsync");\nconst { userService } = require("../services");\nconst getUser = catchAsync(async (req, res) => { res.send(await userService.byId(req.params.id)); });\nconst createUser = catchAsync(async (req, res) => { res.send(await userService.create(req.body)); });\nmodule.exports = { getUser, createUser };\n`,
    "services/index.js": `module.exports.userService = require("./user.service");\n`,
    "services/user.service.js": `const byId = async (id) => fetch("https://db.example.com/users/" + id);\nexports.create = async (user) => user;\nexports.byId = byId;\n`,
    "middlewares.js": `exports.validate = (what) => (req, res, next) => next();\n`,
    "catchAsync.js": `module.exports = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);\n`,
  },
  // Hono: chained, basePath, zod-openapi's routes in a file of their own
  hono: {
    "package.json": `{ "name": "edge-api", "dependencies": { "hono": "4", "@hono/zod-openapi": "1" } }`,
    "src/index.ts": `import { Hono } from "hono";
import { tasks } from "./tasks";
import { registerPing } from "./ping";
import { createRouter } from "./router";
const log = async (c, next) => { await next(); };
const app = new Hono().basePath("/v2");
app.use("/tasks/*", log);
app.route("/tasks", tasks);
app.on(["PUT", "PATCH"], "/settings", (c) => c.text("ok"));
const inner = createRouter();
registerPing(inner);
app.route("/inner", inner);
export default app;
`,
    "src/router.ts": `import { OpenAPIHono } from "@hono/zod-openapi";\nexport function createRouter() {\n  const r = new OpenAPIHono();\n  r.use(track);\n  return r;\n}\nasync function track(c, next) { await next(); }\n`,
    "src/ping.ts": `import type { Hono } from "hono";\nexport function registerPing(app: Hono) {\n  return app.get("/ping", (c) => c.text("pong"));\n}\n`,
    "src/tasks.ts": `import { createRouter } from "./router";\nimport * as handlers from "./tasks.handlers";\nimport * as routes from "./tasks.routes";\nexport const tasks = createRouter().openapi(routes.list, handlers.list).openapi(routes.one, handlers.one);\n`,
    "src/tasks.routes.ts": `import { createRoute } from "@hono/zod-openapi";\nexport const list = createRoute({ method: "get", path: "/", responses: {} });\nexport const one = createRoute({ method: "get", path: "/{id}", responses: {} });\n`,
    "src/tasks.handlers.ts": `export const list = async (c) => c.json(await fetch("https://tasks.example.com/all"));\nexport const one = async (c) => c.json({});\n`,
  },
  // Fastify: plugins with prefixes, options objects, hooks, an autoloaded folder
  fastify: {
    "package.json": `{ "name": "plugins-api", "dependencies": { "fastify": "5", "@fastify/autoload": "6" } }`,
    "src/app.ts": `import Fastify from "fastify";
import autoload from "@fastify/autoload";
import users from "./users";
const app = Fastify({ logger: true });
app.register(users, { prefix: "/users" });
app.register(async (scope) => {
  scope.get("/version", async () => "1");
}, { prefix: "/meta" });
app.register(autoload, { dir: "routes" });
`,
    "src/users.ts": `import type { FastifyInstance } from "fastify";
import { check } from "./check";
export default async function users(server: FastifyInstance) {
  server.get("/", { schema: {}, preHandler: [check] }, async (request, reply) => []);
  server.route({ method: ["PUT", "PATCH"], url: "/:id", onRequest: check, handler: save });
  async function save(request, reply) { return fetch("https://users.example.com/save", { method: "PUT" }); }
}
`,
    "src/check.ts": `export async function check(request, reply) {}\nexport const other = 1;\n`,
    "src/routes/items/_id/index.ts": `export default async function (fastify, opts) {\n  fastify.get("/", async function (request, reply) { return {}; });\n}\n`,
  },
  // Koa: a router's prefix, routes() put on the app, paths without a slash
  koa: {
    "package.json": `{ "name": "koa-api", "dependencies": { "koa": "2", "@koa/router": "13" } }`,
    "src/server.ts": `import Koa from "koa";\nimport Router from "@koa/router";\nimport { stars } from "./stars";\nconst app = new Koa();\nconst api = new Router();\napi.use("/", stars.routes());\nconst root = new Router({ prefix: "/api" });\nroot.use(errors);\nroot.use(api.routes());\napp.use(root.routes()).use(root.allowedMethods());\nasync function errors(ctx, next) { await next(); }\n`,
    "src/stars.ts": `import Router from "@koa/router";\nexport const stars = new Router();\nstars.post("stars.create", async (ctx) => { ctx.body = {}; });\nstars.get("one", "/stars/:id", async (ctx) => { ctx.body = {}; });\n`,
  },
};
