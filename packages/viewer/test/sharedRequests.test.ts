import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Snapshot } from "@pervidere/schema";
import { scan } from "../../scanner/src/scan.ts";
import { buildIndex } from "../src/graph/relations.ts";
import { routeEndpoints } from "../src/graph/routeEndpoints.ts";

/** Requests whose address and method are put together in a function the app's own code calls. */
const FILES: Record<string, string> = {
  "package.json": `{ "name": "shared-requests", "dependencies": { "axios": "1.0.0", "superagent": "1.0.0" } }`,
  "node_modules/axios/package.json": `{ "name": "axios", "main": "index.js" }`,
  "node_modules/axios/index.js": `module.exports = {};`,
  "node_modules/superagent/package.json": `{ "name": "superagent", "main": "index.js" }`,
  "node_modules/superagent/index.js": `module.exports = {};`,
  // an object of options, paths without a slash
  "src/send.js": [
    `const base = "https://api.shop.pl/v1";`,
    `async function send({ method, path, data }) {`,
    `  const opts = { method, headers: {} };`,
    `  return fetch(\`\${base}/\${path}\`, opts);`,
    `}`,
    `export function get(path) { return send({ method: "GET", path }); }`,
    `export function del(path) { return send({ method: "DELETE", path }); }`,
  ].join("\n"),
  "src/cart.js": [
    `import * as api from "./send.js";`,
    `export function loadCart(id) { api.get("user"); return api.get(\`carts/\${id}\`); }`,
    `export function dropCart(id) { return api.del(\`carts/\${id}\`); }`,
    `export function track(name) { return log("cart"); }`,
    `function log(text) { return text; }`,
  ].join("\n"),
  // a function inside the function that makes the client
  "src/agent.js": [
    `const ROOT = "https://api.shop.pl";`,
    `export function createAgent(token) {`,
    `  async function send(method, url, data) { const opts = { method }; return fetch(ROOT + url, opts); }`,
    `  const Orders = { all: () => send("get", "/orders"), make: (o) => send("post", "/orders", o) };`,
    `  return { Orders };`,
    `}`,
  ].join("\n"),
  // superagent, an object of verbs
  "src/super.js": [
    `import superagent from "superagent";`,
    `const ROOT = "https://api.shop.pl";`,
    `const requests = {`,
    `  get: (url) => superagent.get(\`\${ROOT}\${url}\`),`,
    `  del: (url) => superagent.del(\`\${ROOT}\${url}\`),`,
    `};`,
    `const Tags = { all: () => requests.get("/tags"), drop: (id) => requests.del(\`/tags/\${id}\`) };`,
    `export default { Tags };`,
  ].join("\n"),
  "src/tags.js": `import agent from "./super.js";\nexport function tags() { return agent.Tags.all(); }\nexport function dropTag(id) { return agent.Tags.drop(id); }`,
  // a client made from an OpenAPI file
  "src/generated.ts": [
    `export class HttpClient {`,
    `  public baseUrl: string = "https://api.shop.pl";`,
    `  private customFetch = (...p: Parameters<typeof fetch>) => fetch(...p);`,
    `  public request = async ({ path, query, baseUrl, ...params }: any) => {`,
    `    const q = query && String(query);`,
    `    return this.customFetch(\`\${baseUrl || this.baseUrl || ""}\${path}\${q ? \`?\${q}\` : ""}\`, { ...params });`,
    `  };`,
    `}`,
    `export class Api extends HttpClient {`,
    `  articles = {`,
    `    list: (params: any = {}) => this.request({ path: "/articles", method: "GET", ...params }),`,
    `    remove: (slug: string) => this.request({ path: \`/articles/\${slug}\`, method: "DELETE" }),`,
    `  };`,
    `}`,
  ].join("\n"),
  "src/api.ts": `import { Api } from "./generated";\nexport const api = new Api();`,
  "src/articles.ts": `import { api } from "./api";\nexport function articles() { return api.articles.list(); }\nexport function removeArticle(slug: string) { return api.articles.remove(slug); }`,
  // a client with a base address, in another file
  "src/client.ts": `import axios from "axios";\nimport { ROOT } from "./env";\nexport const client = axios.create({ baseURL: ROOT });`,
  "src/env.ts": `export const ROOT = "/api/v2";`,
  "src/users.ts": `import { client } from "./client";\nexport function users() { return client.get("/users"); }`,
  // a wrapper's own part of a path stays as it's written there
  "src/one.ts": `export function one(id: string) { return fetch(\`/users/\${id}\`); }\nexport function first() { return one("1"); }`,
};

let dir: string;
let s: Snapshot;
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "pv-shared-"));
  for (const [p, text] of Object.entries(FILES)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), text);
  }
  s = await scan(dir, { cache: false, types: false, mergeSingleExport: false });
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const sent = (id: string) => routeEndpoints(s, buildIndex(s), id).endpoints.map((e) => `${e.method} ${e.url}`).toSorted();

describe("requests through shared functions", () => {
  test("REQ-1 an address and a method given in an object, a path without a slash", () => {
    expect(sent("src/cart.js#loadCart")).toEqual(["GET https://api.shop.pl/v1/carts/{id}", "GET https://api.shop.pl/v1/user"]);
    expect(sent("src/cart.js#dropCart")).toEqual(["DELETE https://api.shop.pl/v1/carts/{id}"]);
  });
  test("REQ-1 a function inside the one that makes the client", () => {
    expect(sent("src/agent.js#createAgent")).toEqual(["GET https://api.shop.pl/orders", "POST https://api.shop.pl/orders"]);
  });
  test("REQ-1 an object of verbs behind an object of requests; del is DELETE", () => {
    expect(sent("src/tags.js#tags")).toEqual(["GET https://api.shop.pl/tags"]);
    expect(sent("src/tags.js#dropTag")).toEqual(["DELETE https://api.shop.pl/tags/{id}"]);
  });
  test("REQ-1 a generated client: the method among the rest, functions in an object of the class", () => {
    expect(sent("src/articles.ts#articles")).toEqual(["GET {baseUrl}/articles"]);
    expect(sent("src/articles.ts#removeArticle")).toEqual(["DELETE {baseUrl}/articles/{slug}"]);
  });
  test("REQ-2 a client's base address is kept beside the path", () => {
    expect(s.nodes["src/users.ts#users"]?.apiCalls).toMatchObject([{ method: "GET", path: "/users", base: "/api/v2" }]);
  });
  test("REQ-3 a part of a path keeps its name; a call that sends nothing keeps nothing", () => {
    expect(sent("src/one.ts#first")).toEqual(["GET /users/{id}"]);
    expect(s.edges.filter((e) => e.from === "src/cart.js#track").flatMap((e) => e.calls ?? [])).toEqual([]);
  });
});
