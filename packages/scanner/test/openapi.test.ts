import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Snapshot } from "@pervidere/schema";
import { findOpenApi, openApiNodes, withOpenApi } from "../src/openapi.ts";

const YAML = `openapi: 3.1.0
servers:
  - url: https://api.shop.pl/v1
paths:
  /articles/{slug}:
    parameters:
      - { name: lang, in: query, schema: { type: string } }
    get:
      summary: One article
      responses:
        "200":
          content:
            application/json:
              schema: { $ref: "#/components/schemas/Article" }
    put:
      requestBody:
        content:
          application/json:
            schema:
              allOf:
                - { $ref: "#/components/schemas/Named" }
                - { type: object, properties: { title: { type: string } } }
      responses: { "204": { description: done } }
components:
  schemas:
    Named: { type: object, required: [name], properties: { name: { type: string } } }
    Article:
      type: object
      required: [id, comments]
      properties:
        id: { type: integer, format: int64 }
        title: { anyOf: [{ type: string }, { type: "null" }] }
        state: { enum: [draft, live] }
        comments: { type: array, items: { $ref: "#/components/schemas/Comment" } }
        other: { $ref: "https://evil.example.com/x.json#/A" }
    Comment:
      type: object
      properties:
        text: { type: string }
        replies: { type: array, items: { $ref: "#/components/schemas/Comment" } }
`;
const SWAGGER = JSON.stringify({ swagger: "2.0", basePath: "/api", paths: { "/users": { post: { parameters: [{ in: "body", name: "user", schema: { type: "object", properties: { email: { type: "string" } } } }], responses: { 201: { schema: { type: "array", items: { $ref: "#/definitions/User" } } } } } } }, definitions: { User: { type: "object", properties: { id: { type: "integer" } } } } }, null, 2);
let dir: string;
const put = (file: string, text: string) => (mkdirSync(join(dir, file, ".."), { recursive: true }), writeFileSync(join(dir, file), text));
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "pv-openapi-"));
  put("docs/openapi.yaml", YAML);
  put("two/swagger.json", SWAGGER);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const empty = { nodes: {}, edges: [] } as unknown as Snapshot;

describe("a server's OpenAPI file", () => {
  test("BFILE-6 its endpoints, each at its line, with the fields it answers and takes", () => {
    expect(findOpenApi(dir)).toBe("docs/openapi.yaml");
    const [get, put_] = openApiNodes(dir, "docs/openapi.yaml");
    expect(get).toMatchObject({ kind: "route", filePath: "docs/openapi.yaml", loc: { line: 8 }, route: { url: "/v1/articles/:slug", methods: ["GET"], params: ["slug"], kind: "api" } });
    expect(get!.route!.openapi).toEqual({
      summary: "One article",
      query: [{ name: "lang", type: "string", optional: true }],
      answers: {
        status: "200",
        type: "Article",
        fields: [
          { name: "id", type: "integer (int64)" },
          { name: "title", type: "string | null", optional: true },
          { name: "state", type: `"draft" | "live"`, optional: true },
          { name: "comments", type: "Comment[]", fields: [{ name: "text", type: "string", optional: true }, { name: "replies", type: "Comment[]", optional: true }] },
          // another file, another server: named, never fetched
          { name: "other", type: "A", optional: true },
        ],
      },
    });
    expect(put_!.route!.openapi!.takes!.fields).toEqual([{ name: "name", type: "string" }, { name: "title", type: "string", optional: true }]);
  });
  test("version 2, in JSON", () => {
    const [post] = openApiNodes(dir, "two/swagger.json");
    expect(post).toMatchObject({ route: { url: "/api/users", openapi: { takes: { fields: [{ name: "email" }] }, answers: { status: "201", type: "User[]", fields: [{ name: "id", type: "integer" }] } } } });
  });
  test("code that shows its endpoints comes first; a file named adds only the rest", () => {
    const code = { nodes: { a: { id: "a", kind: "route", route: { kind: "api", url: "/v1/articles/[slug]", methods: ["GET"] } } }, edges: [] } as unknown as Snapshot;
    expect(Object.keys(withOpenApi(code, dir).nodes)).toEqual(["a"]);
    expect(Object.keys(withOpenApi(code, dir, "docs/openapi.yaml").nodes)).toEqual(["a", "openapi:PUT /v1/articles/:slug"]);
    expect(Object.keys(withOpenApi(empty, dir).nodes)).toHaveLength(2);
  });
  test("a file that isn't one, isn't there, or is a link out of the repository is said", () => {
    put("bad.yaml", "a: [");
    put("other.json", "{}");
    const out = mkdtempSync(join(tmpdir(), "pv-out-"));
    writeFileSync(join(out, "o.json"), SWAGGER);
    symlinkSync(join(out, "o.json"), join(dir, "link.json"));
    for (const f of ["bad.yaml", "other.json", "nope.json", "link.json"]) expect(() => openApiNodes(dir, f)).toThrow(f);
    rmSync(out, { recursive: true });
  });
});
