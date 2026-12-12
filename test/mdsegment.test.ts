import { test } from "node:test";
import assert from "node:assert/strict";
import { hasVisibleText, segmentMarkdown, needsTranslation, type SourceLine } from "../src/content/mdsegment.ts";

const lines = (text: string, first = 10): SourceLine[] => text.split("\n").map((t, i) => ({ ref: i, num: first + i, text: t }));
const all = (src: string, first?: number) => segmentMarkdown(lines(src, first)).map((b) => [b.kind, b.text]);
const texts = (src: string, first?: number) => all(src, first).filter(([kind]) => kind !== "code");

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

test("skips the rest of front matter when a hunk starts inside it", () => {
  const src = "  - stage: beta\n    defaultValue: true\n    fromVersion: \"1.31\"\n\nremoved: true\n---\nEnable detection of the driver.";
  assert.deepEqual(texts(src, 13), [["para", "Enable detection of the driver."]]);
  assert.deepEqual(texts("Some intro text here\n---\nMore.", 40), [["heading", "Some intro text here\n---"], ["para", "More."]]);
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

test("code regions come back as code blocks", () => {
  assert.deepEqual(all("Intro:\n\n```sh\nnpm test\n```\nAfter."), [["para", "Intro:"], ["code", "```sh\nnpm test\n```"], ["para", "After."]]);
});

test("code blocks carry the text to show, without fences, quote markers, and indentation", () => {
  const code = (src: string, first?: number) => segmentMarkdown(lines(src, first)).filter((b) => b.code).map((b) => [b.code!.type, b.code!.content]);
  assert.deepEqual(code("Intro:\n\n```sh\nnpm test\n\n  indented\n```\nAfter."), [["fence", "npm test\n\n  indented"]]);
  assert.deepEqual(code("1. Configure:\n\n    ```yaml\n    steps:\n      - name: Build\n    ```"), [["fence", "steps:\n  - name: Build"]]);
  assert.deepEqual(code("> Note:\n> ```\n> code here\n>   more\n> ```"), [["fence", "code here\n  more"]]);
  assert.deepEqual(code("let x = 1;\nlet y = 2;\n```\nAfter the code."), [["fence", "let x = 1;\nlet y = 2;"]]);
  assert.deepEqual(code("Text.\n\n    a = 1\n    \tb = 2\n\n<!-- note -->"), [["indent", "a = 1\n\tb = 2"], ["comment", "<!-- note -->"]]);
  assert.deepEqual(code("---\ntitle: Hello\n---\nBody text here.", 1), [["front", "---\ntitle: Hello\n---"]]);
});

test("hasVisibleText tells what an untranslated block still shows", () => {
  const visible = (src: string) => segmentMarkdown(lines(src)).map((b) => hasVisibleText(b));
  assert.deepEqual(visible("```\nx\n```\n\n```\n```\n\n<!-- note -->"), [true, false, false]);
  assert.deepEqual(visible("- `npm test`\n\n| 1 | 2 |\n\n![shot](a.png)\n\n[![badge](b.svg)](https://ci.example.com)\n\n|---|---|"), [true, true, false, false, false]);
});

test("a plain fence after a blank line opens a block even when it does not close in the hunk", () => {
  assert.deepEqual(texts("## Install\nRun this:\n\n```\nnpm install --global my-tool", 20), [["heading", "## Install"], ["para", "Run this:"]]);
  assert.deepEqual(texts("let x = 1;\n```\n\nProse after.\n\n```yaml\na: 1\n```", 20), [["para", "Prose after."]]);
});

test("fences inside list items and quotes", () => {
  assert.deepEqual(texts("1. Configure:\n\n    ```yaml\n    steps:\n      - name: Build\n    ```\n2. Run it."), [["list", "1. Configure:"], ["list", "2. Run it."]]);
  assert.deepEqual(texts("> Note:\n> ```\n> code here\n> ```\n> End."), [["quote", "> Note:"], ["quote", "> End."]]);
});

test("Markdown near the top of a file is not front matter", () => {
  assert.deepEqual(texts("## v1.2.0\n- Fixed: crash in the parser\n---\nMore text.", 3).map(([k]) => k), ["heading", "list", "para"]);
});
