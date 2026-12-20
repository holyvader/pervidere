import { test } from "node:test";
import assert from "node:assert/strict";
import { add } from "../src/add.mjs";

test("adds (zero)", () => {
  assert.equal(add(0, 0), 0);
});
