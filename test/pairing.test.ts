import { test } from "node:test";
import assert from "node:assert/strict";
import { buildUnits, cleanAnchors, type DiffRow } from "../src/content/pairing.ts";

const ctx = (t: string): DiffRow => ({ old: { num: 1, text: t }, new: { num: 1, text: t }, ctx: true });
const del = (t: string): DiffRow => ({ old: { num: 1, text: t }, ctx: false });
const add = (t: string): DiffRow => ({ new: { num: 1, text: t }, ctx: false });
const summary = (rows: DiffRow[]) => buildUnits(rows).map((u) => [u.kind, u.anchor, u.old?.text ?? null, u.new?.text ?? null]);

test("a paragraph with a changed line becomes one mod unit after the last row", () => {
  const rows = [ctx("The first time we call the"), del("old middle line"), add("new middle line"), ctx("end of paragraph."), ctx(""), ctx("Next one.")];
  assert.deepEqual(summary(rows), [
    ["mod", 3, "The first time we call the\nold middle line\nend of paragraph.", "The first time we call the\nnew middle line\nend of paragraph."],
    ["ctx", 5, "Next one.", "Next one."],
  ]);
});

test("a rewritten paragraph without shared lines pairs by similarity", () => {
  const rows = [ctx(""), del("The function call uses an absolute path"), del("starting from crate."), add("The function call uses an absolute path that"), add("starts from the crate root."), ctx("")];
  assert.deepEqual(summary(rows).map((u) => u.slice(0, 2)), [["mod", 4]]);
});

test("unrelated paragraphs stay a deletion and an addition", () => {
  const rows = [del("Completely different words here"), add("Nothing in common at all, really")];
  assert.deepEqual(summary(rows).map((u) => u[0]), ["del", "add"]);
});

test("added paragraphs and rewrap-only changes", () => {
  const rows = [add("A new paragraph."), add(""), add("Another new one."), ctx(""), del("Same words wrapped"), del("differently."), add("Same words"), add("wrapped differently.")];
  assert.deepEqual(summary(rows).map((u) => u.slice(0, 2)), [["add", 0], ["add", 2], ["ctx", 7]]);
});

test("split view rows carry both sides on one row", () => {
  const row = (o: string, n: string): DiffRow => ({ old: { num: 1, text: o }, new: { num: 1, text: n }, ctx: false });
  const rows = [ctx("Intro line that stays"), row("and an old ending.", "and a new ending.")];
  assert.deepEqual(summary(rows).map((u) => u.slice(0, 2)), [["mod", 1]]);
});

test("translation rows move below passages that are still open on the other side", () => {
  const row = (o: string, n: string): DiffRow => ({ old: { num: 1, text: o }, new: { num: 1, text: n }, ctx: false });
  // The old paragraph spans rows 0-3; the new side has two short paragraphs inside it.
  const rows = [row("Old words one", "Fresh text alpha"), row("old words two", ""), row("old words three", "Other text beta"), row("old words four.", "")];
  const units = cleanAnchors(buildUnits(rows));
  assert.deepEqual(units.map((u) => [u.kind, u.anchor]), [["del", 3], ["add", 3], ["add", 3]]);
});

test("a translation row never lands inside code on the other side", () => {
  const row = (o: string | null, n: string | null): DiffRow => ({ old: o === null ? undefined : { num: 1, text: o }, new: n === null ? undefined : { num: 1, text: n }, ctx: false });
  const fence = "\x60\x60\x60";
  const rows = [row(fence + "bash", "Install it with:"), row("pip install old-package", ""), row(fence, fence + "bash"), row(null, "pip install new-package"), row(null, fence)];
  // The changed code follows the new paragraph, in the order of the new side.
  assert.deepEqual(buildUnits(rows).map((u) => [u.kind, u.anchor, !!u.verbatim]), [["add", 4, false], ["mod", 4, true]]);
});

const fence = "\x60\x60\x60";
const verbatim = (rows: DiffRow[], keep?: Parameters<typeof buildUnits>[1]) => buildUnits(rows, keep).filter((u) => u.verbatim)
  .map((u) => [u.kind, u.anchor, (u.old ?? u.new)!.code?.content ?? (u.old ?? u.new)!.text, u.new?.code?.content ?? u.new?.text ?? null]);

test("unchanged code is repeated once, after its last line", () => {
  const rows = [ctx("Run this:"), ctx(""), ctx(fence + "sh"), ctx("npm test"), ctx(fence), ctx(""), ctx("Then read the output.")];
  assert.deepEqual(buildUnits(rows).map((u) => [u.kind, u.anchor, !!u.verbatim]), [["ctx", 0, false], ["ctx", 4, true], ["ctx", 6, false]]);
  assert.deepEqual(verbatim(rows), [["ctx", 4, "npm test", "npm test"]]);
});

test("changed code is one verbatim unit with both versions", () => {
  const rows = [ctx(fence + "sh"), del("npm install old"), add("npm install new"), ctx("npm test"), ctx(fence)];
  assert.deepEqual(verbatim(rows), [["mod", 4, "npm install old\nnpm test", "npm install new\nnpm test"]]);
});

test("added and deleted code, front matter, and indented code are verbatim units", () => {
  assert.deepEqual(verbatim([add("Intro text"), add(""), add(fence), add("x = 1"), add(fence)]), [["add", 4, "x = 1", "x = 1"]]);
  assert.deepEqual(verbatim([del(fence), del("y = 2"), del(fence)]), [["del", 2, "y = 2", null]]);
  assert.deepEqual(verbatim([ctx("Text before."), ctx(""), ctx("    indented code")]), [["ctx", 2, "indented code", "indented code"]]);
  const front: DiffRow[] = ["---", "title: Hello", "---"].map((t, i) => ({ old: { num: i + 1, text: t }, new: { num: i + 1, text: t }, ctx: true }));
  assert.deepEqual(verbatim(front), [["ctx", 2, "---\ntitle: Hello\n---", "---\ntitle: Hello\n---"]]);
});

test("blocks that need no translation are verbatim, and invisible ones are left out", () => {
  const keep = (b: { text: string }) => /[a-z]{4}/.test(b.text.replace(/\x60[^\x60]*\x60/g, ""));
  const rows = [ctx("Some words to translate."), ctx(""), ctx("- \x60npm test\x60"), ctx(""), ctx("已经是中文的段落。"), ctx(""),
    ctx("<!-- a hidden note -->"), ctx("![](shot.png)"), ctx(""), ctx("[ref]: https://example.com"), ctx(fence), ctx(fence)];
  assert.deepEqual(verbatim(rows, keep), [["ctx", 2, "- \x60npm test\x60", "- \x60npm test\x60"], ["ctx", 4, "已经是中文的段落。", "已经是中文的段落。"]]);
});

test("verbatim and translated blocks never pair with each other", () => {
  const rows = [del("Install the package with pip"), add(fence), add("pip install the package"), add(fence)];
  assert.deepEqual(buildUnits(rows).map((u) => [u.kind, !!u.verbatim]), [["del", false], ["add", true]]);
});
