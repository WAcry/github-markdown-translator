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
  assert.deepEqual(buildUnits(rows).map((u) => [u.kind, u.anchor]), [["add", 4]]);
});
