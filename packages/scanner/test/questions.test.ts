import { expect, test } from "bun:test";
import { formContent, formQuestions, parseAnswers, webPage } from "../src/questions.ts";

const schema = {
  type: "object",
  properties: {
    team: { type: "string", title: "Team", description: "Who does it", enum: ["web", "api"], enumNames: ["Web", "API"], default: "api" },
    size: { type: "string", oneOf: [{ const: "s", title: "Small" }, { const: "l", title: "Large" }] },
    points: { type: "integer", minimum: 1, maximum: 8 },
    urgent: { type: "boolean", default: false },
    tags: { type: "array", items: { anyOf: [{ const: "a", title: "Tag A" }, { const: "b", title: "Tag B" }] }, default: ["b"] },
    mail: { type: "string", format: "email" },
  },
  required: ["team", "points"],
};

test("an MCP server's form as questions", () => {
  const q = formQuestions(schema);
  expect(q[0]).toMatchObject({ id: "team", header: "Team", question: "Who does it", initial: "API", options: [{ label: "Web" }, { label: "API" }] });
  expect(q[0]).not.toHaveProperty("optional");
  expect(q[1]).toMatchObject({ optional: true, options: [{ label: "Small" }, { label: "Large" }] });
  expect(q[2]).toMatchObject({ input: "integer", min: 1, max: 8 });
  expect(q[3]).toMatchObject({ initial: "No", options: [{ label: "Yes" }, { label: "No" }] });
  expect(q[4]).toMatchObject({ multiSelect: true, initial: ["Tag B"] });
  expect(q[5]).toMatchObject({ input: "email" });
  expect(formQuestions(undefined)).toEqual([]);
});

test("the answers in each field's own type, empty ones left out", () => {
  expect(formContent(schema, ["Web", "Large", "3", "Yes", ["Tag A", "Tag B"], ""])).toEqual({ team: "web", size: "l", points: 3, urgent: true, tags: ["a", "b"] });
  expect(formContent(schema, ["API", "", "5", "No", [], "a@b.c"])).toEqual({ team: "api", points: 5, urgent: false, mail: "a@b.c" });
});

test("answers are read only when they fit; only web pages open", () => {
  expect(parseAnswers('["a",["b"]]', 2)).toEqual({ values: ["a", ["b"]] });
  expect(parseAnswers('{"reply":" hi "}', 2)).toEqual({ reply: "hi" });
  for (const bad of [undefined, "", "nope", "[1]", '["a"]', '{"reply":""}']) expect(parseAnswers(bad, 2)).toBeUndefined();
  expect([webPage("https://a.b/c"), webPage("javascript:alert(1)"), webPage("file:///etc"), webPage(undefined)]).toEqual(["https://a.b/c", undefined, undefined, undefined]);
});
