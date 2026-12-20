import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { add } from "../src/add.mjs";

describe("suite A", () => {
  it("ok one", () => {
    assert.equal(add(1, 1), 2);
  });
  it("bad two [fail]", () => {
    assert.equal(add(1, 1), 3);
  });
  it.skip("skipped three", () => {});
});
