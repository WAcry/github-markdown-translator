import { test } from "node:test";
import assert from "node:assert/strict";
import { diffWords, sameRatio } from "../src/content/textdiff.ts";

test("word diff on Chinese keeps shared wording and groups changes", () => {
  const changes = diffWords("第一次调用函数时，我们使用绝对路径。", "第一次调用函数时，我们使用相对路径。")!;
  const changed = changes.filter((c) => c.op !== "eq").map((c) => [c.op, c.text]);
  assert.deepEqual(changed, [["del", "绝对"], ["ins", "相对"]]);
  assert.ok(sameRatio(changes) > 0.8);
});

test("offsets point into the old and new texts", () => {
  const oldText = "使用 crate 根路径", newText = "使用当前 crate 根路径";
  for (const c of diffWords(oldText, newText)!) {
    if (c.op !== "ins") assert.equal(oldText.slice(c.a, c.a + c.text.length), c.text);
    if (c.op !== "del") assert.equal(newText.slice(c.b, c.b + c.text.length), c.text);
  }
});
