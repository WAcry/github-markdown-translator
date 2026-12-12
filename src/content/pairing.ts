/**
 * Turns the rows of one contiguous diff region into translation units. Each side of the
 * diff is segmented on its own; old and new blocks are then paired so that a changed
 * paragraph becomes one "mod" unit with both versions. Blocks that are not translated
 * but show something, such as code, become verbatim units, so the translation rows read
 * as the whole document.
 */
import { hasVisibleText, segmentMarkdown, type Block } from "./mdsegment.ts";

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
  /** Shown as it is instead of translated: code, front matter, and blocks keep() dropped. */
  verbatim?: boolean;
}

const words = (text: string) => new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);

function jaccard(wa: Set<string>, wb: Set<string>): number {
  if (!wa.size || !wb.size) return 0;
  let shared = 0;
  for (const w of wa) if (wb.has(w)) shared++;
  return shared / (wa.size + wb.size - shared);
}

export function similarity(a: string, b: string): number { return jaccard(words(a), words(b)); }

const normalize = (text: string) => text.replace(/\s+/g, " ").trim();
const last = (b: Block) => b.refs[b.refs.length - 1];

/**
 * keep() decides which blocks are worth translating. Code and the blocks keep() drops
 * become verbatim units when they show something. All blocks, also the ones without a
 * unit, count as passages that a translation row must not split.
 */
export function buildUnits(rows: DiffRow[], keep: (block: Block) => boolean = () => true): Unit[] {
  const side = (pick: (r: DiffRow) => DiffLine | undefined) =>
    segmentMarkdown(rows.flatMap((r, ref) => { const l = pick(r); return l ? [{ ref, num: l.num, text: l.text }] : []; }));
  const oldAll = side((r) => r.old), newAll = side((r) => r.new);
  const usable = (b: Block) => b.kind !== "code" && keep(b);
  const shown = (b: Block) => !usable(b) && hasVisibleText(b);
  const ctxRef = (ref: number) => rows[ref].ctx;
  // Translated and verbatim blocks pair apart, so a passage never pairs with code.
  const units = [
    ...pairBlocks(oldAll.filter(usable), newAll.filter(usable), ctxRef),
    ...pairBlocks(oldAll.filter(shown), newAll.filter(shown), ctxRef).map((u) => ({ ...u, verbatim: true })),
  ];
  return cleanAnchors(units, [...oldAll, ...newAll]);
}

function pairBlocks(oldBlocks: Block[], newBlocks: Block[], ctxRef: (ref: number) => boolean): Unit[] {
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
  const freeOld = oldBlocks.filter((b) => !usedOld.has(b)).map((b) => ({ b, gap: gapOf(b), words: words(b.text) }));
  const freeNew = newBlocks.filter((b) => !usedNew.has(b)).map((b) => ({ b, gap: gapOf(b), words: words(b.text) }));
  // Large rewrites compare each old block only with the next new blocks in order.
  const window = freeOld.length * freeNew.length > 250_000 ? 50 : Infinity;
  let from = 0;
  for (const o of freeOld) {
    let at = -1;
    for (let i = from; i < freeNew.length && i < from + window; i++) {
      const n = freeNew[i];
      if (!usedNew.has(n.b) && n.gap === o.gap && !o.b.code === !n.b.code && jaccard(o.words, n.words) >= 0.3) { at = i; break; }
    }
    if (at < 0) { units.push({ kind: "del", old: o.b, anchor: last(o.b) }); continue; }
    usedNew.add(freeNew[at].b);
    from = at + 1;
    units.push(pairUnit(o.b, freeNew[at].b));
  }
  for (const { b: nb } of freeNew) {
    if (usedNew.has(nb)) continue;
    // A block made only of unchanged lines is context, even without a partner.
    units.push({ kind: nb.refs.every(ctxRef) ? "ctx" : "add", new: nb, anchor: last(nb) });
  }
  return units;
}

function pairUnit(ob: Block, nb: Block): Unit {
  const anchor = Math.max(last(ob), last(nb));
  // Only line wrapping changed: show it as one unchanged passage. In code, whitespace counts.
  const same = ob.code || nb.code ? ob.text === nb.text : normalize(ob.text) === normalize(nb.text);
  return { kind: same ? "ctx" : "mod", old: ob, new: nb, anchor };
}

/**
 * Moves each anchor down to the first row where no passage on either side continues
 * past it, so a translation row never splits source lines or code.
 */
export function cleanAnchors(units: Unit[], blocks?: Block[]): Unit[] {
  const all = blocks ?? units.flatMap((u) => [u.old, u.new].filter((b): b is Block => !!b));
  const spans = all.map((b) => [b.refs[0], last(b)] as const).filter(([a, b]) => a < b);
  const open = (row: number) => spans.some(([a, b]) => a <= row && row < b);
  const start = (u: Unit) => Math.min(...[u.old, u.new].filter((b): b is Block => !!b).map((b) => b.refs[0]));
  // Units at one anchor keep the order of the side they share, so each side reads in source order.
  const order = (a: Unit, b: Unit) => {
    if (a.new && b.new) return a.new.refs[0] - b.new.refs[0];
    if (a.old && b.old) return a.old.refs[0] - b.old.refs[0];
    return start(a) - start(b) || (a.old ? 0 : 1) - (b.old ? 0 : 1);
  };
  return units.map((u) => {
    let anchor = u.anchor;
    while (open(anchor)) anchor++;
    return { ...u, anchor };
  }).sort((a, b) => a.anchor - b.anchor || order(a, b));
}
