import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Snapshot } from "@pervidere/schema";
import { backendsRequest } from "../src/backends.ts";
import { LANG_OF, grammarsDir } from "../src/languages/grammars.ts";
import { withLanguages } from "../src/languages/index.ts";
import { scan } from "../src/scan.ts";
import { CSHARP_FILES, KOTLIN_FILES, MEDIATR_FILES, SPRING_FILES } from "./languageFixtures.ts";

const tmp = mkdtempSync(join(tmpdir(), "pv-languages-"));
const snaps: Record<string, Snapshot> = {};
const put = (name: string, files: Record<string, string>) => {
  const dir = join(tmp, name);
  for (const [p, t] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), t);
  }
  return dir;
};
beforeAll(async () => {
  for (const [name, files] of Object.entries({ spring: SPRING_FILES, kotlin: KOTLIN_FILES, csharp: CSHARP_FILES, mediatr: MEDIATR_FILES })) {
    const dir = put(name, files);
    snaps[name] = await withLanguages(await scan(dir, { cache: false, types: false, mergeSingleExport: false }), dir);
  }
});
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const short = (id: string) => id.split("#")[1]!;
const endpoints = (p: string) => (Object.values(snaps[p]!.nodes).filter((n) => n.kind === "route").map((n) => `${n.name} → ${short(n.route!.files.route!)}${n.route!.member ? `.${n.route!.member}` : ""} (${n.route!.router}, ${n.filePath.split("/").at(-1)}:${n.loc!.line})`)).sort();
const calls = (p: string) => (snaps[p]!.edges.filter((e) => e.kind === "invokes").flatMap((e) => e.calls!.map((c) => `${short(e.from)}${c.in ? `.${c.in}` : ""} → ${short(e.to)}${c.member ? `.${c.member}` : ""}`))).sort();
const db = (p: string) => (Object.values(snaps[p]!.nodes).flatMap((n) => (n.dbCalls ?? []).map((c) => `${short(n.id)}:${c.line} ${c.via} ${c.name}.${c.op}${c.table ? ` ${c.table}` : c.unknown ? " ?" : ""}${c.filters ? ` by ${c.filters[0]!.fields.join(", ")}` : ""}`))).sort();
const tables = (p: string) => ((snaps[p]!.tables ?? []).map((t) => `${t.name} (${t.via}): ${t.fields.map((f) => `${f.name}${f.relation ? ` → ${f.relation}` : ""}`).join(", ")}`)).sort();

describe("Java", () => {
  test("LANG-1 Spring's and JAX-RS's endpoints: the class's address before the method's, constants filled in, each of several addresses", () => {
    expect(endpoints("spring")).toEqual([
      "GET /api/orders → OrderController.list (spring, OrderController.java:15)",
      "GET /api/orders/:id → OrderController.one (spring, OrderController.java:20)",
      "POST /api/orders → OrderController.create (spring, OrderController.java:25)",
      "POST /api/orders/new → OrderController.create (spring, OrderController.java:25)",
      "DELETE /api/orders/:id/cancel → OrderController.cancel (spring, OrderController.java:31)",
      "GET /health → HealthResource.up (jax-rs, HealthResource.java:8)",
      "GET /health/:part → HealthResource.part (jax-rs, HealthResource.java:13)",
      // an API written as an interface is answered by the class that implements it
      "GET /api/stock/:sku → StockController.left (spring, StockApi.java:7)",
    ].sort());
    const one = snaps.spring!.nodes["route:GET /api/orders/:id"]!;
    expect(one.route).toMatchObject({ kind: "api", params: ["id"], methods: ["GET"], member: "one", files: { route: "src/main/java/shop/orders/OrderController.java#OrderController" } });
    // the class that answers is a function with its methods, in its file
    const cls = snaps.spring!.nodes[one.route!.files.route!]!;
    expect([cls.kind, cls.moduleId, cls.functions!.map((f) => `${f.name}:${f.loc.line}-${f.endLine}`)]).toEqual(["function", "src/main/java/shop/orders/OrderController.java", ["constructor:11-13", "list:16-18", "one:21-23", "create:26-29", "cancel:32-34", "check:36-38"]]);
    expect(snaps.spring!.nodes[cls.moduleId!]).toMatchObject({ kind: "module", name: "OrderController.java", lines: 40 });
  });
  test("LANG-2 a call on a field reaches the interface's only implementation, method by method; its own method is its own", () => {
    expect(calls("spring")).toEqual([
      "OrderController.list → DefaultOrderService.all",
      "OrderController.one → DefaultOrderService.one",
      "OrderController.create → DefaultOrderService.create",
      "OrderController.cancel → DefaultOrderService.cancel",
      "StockController.left → StockClient.left",
      "DefaultOrderService.create → Mailer.send",
    ].sort());
    expect(snaps.spring!.nodes["src/main/java/shop/orders/OrderController.java#OrderController"]!.selfCalls).toMatchObject([{ in: "create", member: "check", line: 27 }]);
    // `unknown.thing(id)` has no type written, `order.getTotal()` reads a field: neither is a step
    expect(calls("spring").join()).not.toMatch(/thing|getTotal/);
  });
  test("LANG-3 a Spring Data repository's calls are the entity's: what a method's name looks for, raw SQL told apart", () => {
    expect(db("spring")).toEqual([
      "DefaultOrderService:11 jpa Order.findAll model:Order",
      "DefaultOrderService:15 jpa Order.findById model:Order by id",
      "DefaultOrderService:19 jpa Order.save model:Order",
      "DefaultOrderService:25 jpa Order.deleteByIdAndCustomerEmail model:Order by id, customerEmail",
      "Mailer:7 sql jdbc.update ?",
    ].sort());
    // (a @Transient field isn't the table's)
    expect(tables("spring")).toEqual(["Order (jpa): id, customerEmail, total, customer → model:Customer", "Customer (jpa): id, name"].sort());
    expect(snaps.spring!.nodes["src/main/java/shop/orders/DefaultOrderService.java#DefaultOrderService"]!.dbCalls![2]).toMatchObject({ writes: [{ table: "model:Order", all: true }] });
  });
  test("LANG-4 a Feign client's addresses and a test's controller aren't the backend's", () => {
    expect(endpoints("spring").join()).not.toMatch(/\/stock\/:sku → StockClient|fake/);
    expect(Object.keys(snaps.spring!.nodes).some((id) => id.startsWith("src/test/"))).toBe(false);
  });
});

describe("Kotlin", () => {
  test("LANG-1 Ktor's routes under the addresses their function is called under, and Spring's annotations", () => {
    expect(endpoints("kotlin")).toEqual([
      "DELETE /api/notes/:id → DELETE /api/notes/:id (ktor, NoteRoutes.kt:19)",
      "GET /api/notes → GET /api/notes (ktor, NoteRoutes.kt:8)",
      "GET /api/notes/:id → GET /api/notes/:id (ktor, NoteRoutes.kt:11)",
      "GET /api/teams/:id → TeamController.one (spring, TeamController.kt:8)",
      "GET /health → GET /health (ktor, Application.kt:9)",
      "POST /api/notes → POST /api/notes (ktor, NoteRoutes.kt:15)",
      "POST /api/teams/find → TeamController.find (spring, TeamController.kt:11)",
    ].sort());
    // a route's block is a function of its own, from its first line to its last
    expect(snaps.kotlin!.nodes["src/main/kotlin/app/NoteRoutes.kt#GET /api/notes/:id"]).toMatchObject({ kind: "function", loc: { line: 11 }, endLine: 14 });
  });
  test("LANG-2 a route's block calls what its function was given, and the project's functions", () => {
    expect(calls("kotlin")).toEqual([
      "GET /api/notes → NoteService.all",
      "GET /api/notes/:id → NoteService.one",
      "POST /api/notes → NoteService.add",
      "POST /api/notes → audit",
      "DELETE /api/notes/:id → NoteService.remove",
    ].sort());
  });
  test("LANG-3 an Exposed table object and a repository's entity are tables", () => {
    expect(db("kotlin")).toEqual([
      "TeamController:9 spring-data Team.findById model:Team by id",
      "TeamController:12 spring-data Team.findByNameContaining model:Team by name",
      "NoteService:17 exposed Notes.selectAll model:Notes",
      "NoteService:19 exposed Notes.select model:Notes",
      "NoteService:22 exposed Notes.insert model:Notes",
      "NoteService:26 exposed Notes.deleteWhere model:Notes",
    ].sort());
    expect(tables("kotlin")).toEqual(["Team (spring-data): id, name", "notes (exposed): id, text, author → model:Authors", "Authors (exposed): id, name"].sort());
  });
  test("LANG-4 Ktor's client asks, it doesn't answer", () => {
    expect(endpoints("kotlin").join()).not.toContain("/rates");
  });
});

describe("C#", () => {
  test("LANG-1 ASP.NET's controllers ([controller], constraints, ~/ from the root) and minimal APIs under their groups", () => {
    expect(endpoints("csharp")).toEqual([
      "GET /api/users → UsersController.List (aspnet, UsersController.cs:16)",
      "GET /api/users/:id → UsersController.Get (aspnet, UsersController.cs:19)",
      "POST /api/users/invite → UsersController.Invite (aspnet, UsersController.cs:25)",
      "DELETE /admin/users/:id → UsersController.Remove (aspnet, UsersController.cs:29)",
      "GET /health → GET /health (aspnet, Program.cs:4)",
      "GET /api/teams/:id → GET /api/teams/:id (aspnet, Program.cs:7)",
      // a handler written elsewhere, and endpoints declared by a function the app is handed to
      "POST /api/teams → TeamHandlers.Create (aspnet, Program.cs:8)",
      "GET /v2/reports/* → GET /v2/reports/* (aspnet, Reports.cs:7)",
    ].sort());
  });
  test("LANG-2 a call on what the constructor was given reaches the interface's implementation", () => {
    expect(calls("csharp")).toEqual([
      "UsersController.List → UserService.AllAsync",
      "UsersController.Get → UserService.FindAsync",
      "UsersController.Invite → UserService.AddAsync",
      "UsersController.Remove → UserService.RemoveAsync",
      "GET /v2/reports/* → UserService.AllAsync",
    ].sort());
    expect(snaps.csharp!.nodes["Api/Services/UserService.cs#UserService"]!.selfCalls).toMatchObject([{ in: "RemoveAsync", member: "FindAsync" }]);
  });
  test("LANG-3 an EF Core context's sets are tables: what is done to a set is a database call", () => {
    expect(db("csharp")).toEqual([
      "GET /api/teams/:id:7 ef Teams.Find model:Team",
      "TeamHandlers:15 ef Teams.Add model:Team",
      "UserService:13 ef Users.ToList model:User",
      "UserService:17 ef Users.Where model:User",
      "UserService:22 ef Users.Add model:User",
      "UserService:28 ef Users.Remove model:User",
    ].sort());
    expect(tables("csharp")).toEqual(["Team (ef): Id, Members → model:User", "User (ef): Id, Name, Team → model:Team"].sort());
  });
  test("LANG-4 a test project's controller isn't the backend's", () => {
    expect(endpoints("csharp").join()).not.toContain("fake");
  });
});

describe("C# with MediatR and one repository for every table", () => {
  test("LANG-6 a message sent through MediatR reaches the class that handles its type, its own feature's where names repeat", () => {
    expect(endpoints("mediatr")).toEqual(["DELETE /orders/:id → OrdersController.Delete (aspnet, OrdersController.cs:15)", "GET /orders/:id → OrdersController.Get (aspnet, OrdersController.cs:9)", "POST /orders → OrdersController.Create (aspnet, OrdersController.cs:12)"]);
    const sent = snaps.mediatr!.edges.filter((e) => e.kind === "invokes").flatMap((e) => e.calls!.map((c) => `${c.in} → ${e.to.replace("Shop/Features/", "")}.${c.member}`));
    // (a message made in place, and one the method was handed)
    expect(sent.sort()).toEqual(["Create → Orders/Create.cs#Handler.Handle", "Delete → Orders/Delete.cs#Handler.Handle", "Get → Orders/Details.cs#QueryHandler.Handle"]);
    // a class written in another says so by its name
    expect(snaps.mediatr!.nodes["Shop/Features/Orders/Details.cs#QueryHandler"]!.name).toBe("Details.QueryHandler");
    expect(Object.keys(snaps.mediatr!.nodes).some((id) => id.includes("Baskets/"))).toBe(false);
  });
  test("LANG-7 a repository written with an entity's type is that entity's table; with another type nothing is told", () => {
    expect(db("mediatr")).toEqual(["Handler:11 ef Orders.Remove model:Order", "Handler:11 ef Orders.Find model:Order", "Handler:15 ef Baskets.FirstOrDefault model:Basket", "Handler:16 ef Orders.Add model:Order", "QueryHandler:11 ef Orders.GetById model:Order"].sort());
    expect(db("mediatr").join()).not.toContain("Clear");
    expect(tables("mediatr")).toEqual(["Basket (ef): Id", "Order (ef): Id, Customer"]);
  });
});

describe("Reading a backend", () => {
  test("LANG-1 a backend's folder is read with its Java code, and its OpenAPI file adds only what the code doesn't show", async () => {
    const dir = put("read", {
      ...SPRING_FILES,
      "openapi.json": JSON.stringify({ openapi: "3.0.0", paths: { "/api/orders/{orderId}": { get: {} }, "/api/refunds": { post: {} } } }),
    });
    const r = await backendsRequest("read", "POST", new URLSearchParams(), "application/json", { dir, openapi: "openapi.json" }, { read: (d) => scan(d, { cache: false, types: false, mergeSingleExport: false }), roots: () => [] });
    const names = Object.values((r.body as { snapshot: Snapshot }).snapshot.nodes).filter((n) => n.kind === "route").map((n) => `${n.name} (${n.route!.router})`);
    expect(names).toContain("GET /api/orders/:id (spring)");
    expect(names).toContain("POST /api/refunds (openapi)");
    expect(names.filter((n) => n.startsWith("GET /api/orders/"))).toHaveLength(1);
  });
  test("LANG-5 each language's grammar is in the scanner with its licence, and the desktop app hands the folder to its server", () => {
    for (const lang of new Set(Object.values(LANG_OF))) {
      expect(existsSync(join(grammarsDir(), `tree-sitter-${lang}.wasm`))).toBe(true);
      expect(readFileSync(join(grammarsDir(), `LICENSE-${lang}`), "utf8")).toContain("MIT");
    }
    const desktop = join(import.meta.dir, "../../desktop");
    expect(readFileSync(join(import.meta.dir, "../../server/build.ts"), "utf8")).toContain('join(outDir, "grammars")');
    expect(readFileSync(join(desktop, "main.cjs"), "utf8")).toContain("PERVIDERE_GRAMMARS_DIR: grammars");
    expect(readFileSync(join(desktop, "package.ts"), "utf8")).toContain('join(stage, "grammars")');
  });
  test("LANG-5 without the grammars the folder is still read: its other endpoints are there, nothing fails", () => {
    const dir = put("bare", { ...SPRING_FILES, "openapi.json": JSON.stringify({ openapi: "3.0.0", paths: { "/api/refunds": { post: {} } } }) });
    const code = `import { scan } from ${JSON.stringify(join(import.meta.dir, "../src/scan.ts"))}; import { withLanguages } from ${JSON.stringify(join(import.meta.dir, "../src/languages/index.ts"))}; import { withOpenApi } from ${JSON.stringify(join(import.meta.dir, "../src/openapi.ts"))}; const dir = ${JSON.stringify(dir)}; const s = withOpenApi(await withLanguages(await scan(dir, { cache: false, types: false }), dir), dir); console.log(JSON.stringify(Object.values(s.nodes).filter((n) => n.kind === "route").map((n) => n.name)));`;
    const out = execFileSync("bun", ["-e", code], { env: { ...process.env, PERVIDERE_GRAMMARS_DIR: join(tmp, "none") }, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    expect(JSON.parse(out.trim().split("\n").at(-1)!)).toEqual(["POST /api/refunds"]);
  });
});
