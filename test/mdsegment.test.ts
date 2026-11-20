import { test } from "node:test";
import assert from "node:assert/strict";
import { segmentMarkdown, needsTranslation, type SourceLine } from "../src/content/mdsegment.ts";

const lines = (text: string, first = 10): SourceLine[] => text.split("\n").map((t, i) => ({ ref: i, num: first + i, text: t }));
const texts = (src: string, first?: number) => segmentMarkdown(lines(src, first)).map((b) => [b.kind, b.text]);

test("joins hard-wrapped lines of one paragraph", () => {
  assert.deepEqual(texts("The first time we call the\nfunction, we use a path.\n\nNext paragraph."), [
    ["para", "The first time we call the\nfunction, we use a path."],
    ["para", "Next paragraph."],
  ]);
});

test("skips fenced code and keeps headings and list items apart", () => {
  const src = "## Paths\nSome text\n\n```rust\nfn main() {}\n```\n- item one\n  continued\n- item two";
  assert.deepEqual(texts(src), [
    ["heading", "## Paths"],
    ["para", "Some text"],
    ["list", "- item one\n  continued"],
    ["list", "- item two"],
  ]);
});

test("groups a tight run of one-line list items", () => {
  assert.deepEqual(texts("- Feature Name: x\n- Start Date: y\n  - nested: z\n\n- Loose item"), [
    ["list", "- Feature Name: x\n- Start Date: y\n  - nested: z"],
    ["list", "- Loose item"],
  ]);
});

test("skips front matter at the top of the file", () => {
  assert.deepEqual(texts("---\ntitle: Hello\n---\nBody text here.", 1), [["para", "Body text here."]]);
});

test("detects a run that starts inside a fence", () => {
  assert.deepEqual(texts("let x = 1;\n```\nAfter the code."), [["para", "After the code."]]);
});

test("groups tables, quotes, and setext headings", () => {
  const src = "| a | b |\n|---|---|\n| c | d |\n\n> quoted\n> more\n\nTitle\n=====";
  assert.deepEqual(texts(src), [
    ["table", "| a | b |\n|---|---|\n| c | d |"],
    ["quote", "> quoted\n> more"],
    ["heading", "Title\n====="],
  ]);
});

test("skips HTML-only lines, comments, and link definitions", () => {
  assert.deepEqual(texts("<details>\n<!-- note\nhidden -->\n[1]: https://example.com\nReal text."), [["para", "Real text."]]);
});

test("needsTranslation ignores code-only and target-language text", () => {
  assert.equal(needsTranslation("`npm test`", "简体中文"), false);
  assert.equal(needsTranslation("这是一个已经翻译好的段落，包含 `code`。", "简体中文"), false);
  assert.equal(needsTranslation("Run the tests first.", "简体中文"), true);
  assert.equal(needsTranslation("Use 中文 here please, it is fine.", "简体中文"), true);
});
