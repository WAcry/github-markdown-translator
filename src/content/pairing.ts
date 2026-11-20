/**
 * Turns the rows of one contiguous diff region into translation units. Each side of the
 * diff is segmented on its own; old and new blocks are then paired so that a changed
 * paragraph becomes one "mod" unit with both versions.
 */
import { segmentMarkdown, type Block } from "./mdsegment.ts";

export interface DiffLine { num: number | null; text: string }

export interface DiffRow {
  old?: DiffLine;
  new?: DiffLine;
  /** Unchanged line shown on both sides. */
  ctx: boolean;
}

export type UnitKind = "ctx" | "add" | "del" | "mod";

export interface Unit {
  kind: UnitKind;
  old?: Block;
  new?: Block;
  /** Row index after which the translation is shown. */
  anchor: number;
}

const words = (text: string) => new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);

export function similarity(a: string, b: string): number {
  const wa = words(a), wb = words(b);
  if (!wa.size || !wb.size) return 0;
  let shared = 0;
  for (const w of wa) if (wb.has(w)) shared++;
  return shared / (wa.size + wb.size - shared);
}

const normalize = (text: string) => text.replace(/\s+/g, " ").trim();

export function buildUnits(rows: DiffRow[], keep: (block: Block) => boolean = () => true): Unit[] {
  const side = (pick: (r: DiffRow) => DiffLine | undefined) =>
    segmentMarkdown(rows.flatMap((r, ref) => { const l = pick(r); return l ? [{ ref, num: l.num, text: l.text }] : []; })).filter(keep);
  const oldBlocks = side((r) => r.old);
  const newBlocks = side((r) => r.new);
  const ctxRef = (ref: number) => rows[ref].ctx;
  const units: Unit[] = [];
  const usedOld = new Set<Block>(), usedNew = new Set<Block>();

  // Blocks that share an unchanged line are the same passage.
  for (const ob of oldBlocks) {
    const shared = new Set(ob.refs.filter(ctxRef));
    if (!shared.size) continue;
    const nb = newBlocks.find((b) => !usedNew.has(b) && b.refs.some((r) => shared.has(r)));
    if (!nb) continue;
    usedOld.add(ob); usedNew.add(nb);
    units.push(pairUnit(ob, nb));
  }

  // Remaining blocks: pair in order within the same gap between anchored passages.
  const anchors = units.map((u) => Math.max(...u.old!.refs, ...u.new!.refs)).sort((a, b) => a - b);
  const gapOf = (b: Block) => anchors.filter((a) => a < b.refs[0]).length;
  const freeOld = oldBlocks.filter((b) => !usedOld.has(b));
  const freeNew = newBlocks.filter((b) => !usedNew.has(b));
  let from = 0;
  for (const ob of freeOld) {
    const at = freeNew.findIndex((nb, i) => i >= from && !usedNew.has(nb) && gapOf(nb) === gapOf(ob) && similarity(ob.text, nb.text) >= 0.3);
    if (at < 0) { units.push({ kind: "del", old: ob, anchor: last(ob) }); continue; }
    const nb = freeNew[at];
    usedNew.add(nb);
    from = at + 1;
    units.push(pairUnit(ob, nb));
  }
  for (const nb of freeNew) {
    if (usedNew.has(nb)) continue;
    // A block made only of unchanged lines is context, even without a partner.
    units.push({ kind: nb.refs.every(ctxRef) ? "ctx" : "add", new: nb, anchor: last(nb) });
  }
  return units.sort((a, b) => a.anchor - b.anchor || (a.old ? 0 : 1) - (b.old ? 0 : 1));
}

function last(b: Block): number { return b.refs[b.refs.length - 1]; }

/**
 * Moves each anchor down to the first row where no block on either side continues past
 * it, so a translation row never splits the source lines of a passage.
 */
export function cleanAnchors(units: Unit[]): Unit[] {
  const spans = units.flatMap((u) => [u.old, u.new].filter((b): b is Block => !!b).map((b) => [b.refs[0], last(b)] as const));
  const open = (row: number) => spans.some(([a, b]) => a <= row && row < b);
  const start = (u: Unit) => Math.min(...[u.old, u.new].filter((b): b is Block => !!b).map((b) => b.refs[0]));
  return units.map((u) => {
    let anchor = u.anchor;
    while (open(anchor)) anchor++;
    return { ...u, anchor };
  }).sort((a, b) => a.anchor - b.anchor || start(a) - start(b) || (a.old ? 0 : 1) - (b.old ? 0 : 1));
}

function pairUnit(ob: Block, nb: Block): Unit {
  const anchor = Math.max(last(ob), last(nb));
  // Only line wrapping changed: show it as one unchanged passage.
  if (normalize(ob.text) === normalize(nb.text)) return { kind: "ctx", old: ob, new: nb, anchor };
  return { kind: "mod", old: ob, new: nb, anchor };
}
