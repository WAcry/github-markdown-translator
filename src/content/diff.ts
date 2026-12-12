/**
 * Markdown source diffs. Reads the rows of GitHub's classic diff table or the newer
 * React diff grid, builds translation units per contiguous region, and inserts one
 * translation row after the last line of each logical block. Code and other content
 * that is not translated is repeated as it is in a row of its own, so the rows read as
 * the whole document.
 */
import { type Block, needsTranslation } from "./mdsegment.ts";
import { buildUnits, type DiffRow, type Unit } from "./pairing.ts";
import { createHost, renderMarkdown, showError, showLoading } from "./render.ts";
import { requestTranslation, type RequestError, type Result, whenVisible } from "./client.ts";
import { cloneInline, diffWords, insertAt, markRanges, sameRatio } from "./textdiff.ts";

export const MARKDOWN_PATH = /\.(md|mdx|markdown|mdown|mkdn?|mkd)$/i;

type Flavor = "classic" | "react";
export interface DiffTable { table: HTMLTableElement; path: string; flavor: Flavor }
interface Parsed { layout: "split" | "unified"; cols: number; segments: { trs: HTMLTableRowElement[]; rows: DiffRow[] }[]; sig: string }
interface TableState { sig: string; rows: HTMLTableRowElement[]; toggle?: HTMLElement }

const states = new WeakMap<HTMLTableElement, TableState>();
const tracked = new Set<HTMLTableElement>();
const offPaths = new Set<string>();

export function findDiffTables(root: ParentNode): DiffTable[] {
  const out: DiffTable[] = [];
  for (const table of Array.from(root.querySelectorAll<HTMLTableElement>("table.diff-table, table[role='grid'][aria-label^='Diff for: ']"))) {
    if (table.closest(".markdown-body, .js-suggested-changes-blob, .comment-body")) continue;
    const react = table.matches("[role='grid']");
    let path = "";
    if (react) path = table.getAttribute("aria-label")!.slice("Diff for: ".length).trim();
    else {
      const file = table.closest(".file, .js-file, [data-tagsearch-path]");
      path = file?.getAttribute("data-tagsearch-path") ?? file?.querySelector(".file-header")?.getAttribute("data-path")
        ?? file?.querySelector<HTMLElement>(".file-info a[title]")?.title ?? "";
    }
    if (MARKDOWN_PATH.test(path)) out.push({ table, path, flavor: react ? "react" : "classic" });
  }
  return out;
}

type CellType = "add" | "del" | "ctx" | "empty";
type RowParse = { row: DiffRow; split: boolean } | "break" | null;

function sideRow(l: { type: CellType; num: number | null; text: string }, r: { type: CellType; num: number | null; text: string }): DiffRow {
  return {
    old: l.type === "del" || l.type === "ctx" ? { num: l.num, text: l.text } : undefined,
    new: r.type === "add" || r.type === "ctx" ? { num: r.num, text: r.text } : undefined,
    ctx: l.type === "ctx" && r.type === "ctx",
  };
}

function classicRow(tr: HTMLTableRowElement): RowParse {
  if (tr.querySelector(".blob-code-hunk") || tr.classList.contains("js-expandable-line")) return "break";
  const code = Array.from(tr.cells).filter((c) => c.classList.contains("blob-code"));
  if (!code.length) return null;
  const type = (c: Element): CellType => c.classList.contains("empty-cell") ? "empty"
    : c.classList.contains("blob-code-addition") ? "add" : c.classList.contains("blob-code-deletion") ? "del" : "ctx";
  const text = (c: Element) => (c.querySelector(".blob-code-inner") ?? c).textContent ?? "";
  const num = (el: Element | null | undefined) => { const n = el?.getAttribute("data-line-number"); return n && /^\d+$/.test(n) ? Number(n) : null; };
  if (code.length >= 2) {
    const [l, r] = code;
    return { split: true, row: sideRow({ type: type(l), num: num(l.previousElementSibling), text: text(l) }, { type: type(r), num: num(r.previousElementSibling), text: text(r) }) };
  }
  const c = code[0], t = type(c), nums = tr.querySelectorAll("td.blob-num");
  const old = { num: num(nums[0]), text: text(c) }, neu = { num: num(nums[1]), text: text(c) };
  return { split: false, row: t === "del" ? { old, ctx: false } : t === "add" ? { new: neu, ctx: false } : { old, new: neu, ctx: true } };
}

// The React diff comes in two markups: data attributes (pull request files) and class
// names (commits and comparisons).
const HUNK = "td[data-diff-cell='hunk'], td.diff-hunk-cell";
const isText = (c: Element | null | undefined) => !!c?.matches("[data-diff-cell='text'], td.diff-text-cell");
const isNum = (c: Element | null | undefined) => !!c?.matches("[data-diff-cell='line-number'], td.diff-line-number");
const isEmpty = (c: Element | null | undefined) => !!c?.matches("[data-diff-cell='empty'], td.empty-diff-line");

function lineNo(c: Element | null | undefined): number | null {
  if (!c) return null;
  const v = (c as HTMLElement).dataset.lineNumber ?? (isNum(c) ? c.textContent?.trim() : undefined);
  return v && /^\d+$/.test(v) ? Number(v) : null;
}

function reactCell(text: Element, num?: Element | null): { type: CellType; num: number | null; text: string } {
  if (!isText(text)) return { type: "empty", num: null, text: "" };
  const code = text.querySelector("code");
  const t = code?.getAttribute("data-diff-type")
    ?? (code?.classList.contains("addition") ? "addition" : code?.classList.contains("deletion") ? "deletion" : "");
  return {
    type: t === "addition" ? "add" : t === "deletion" ? "del" : "ctx",
    num: lineNo(text) ?? lineNo(num ?? (isNum(text.previousElementSibling) ? text.previousElementSibling : null)),
    text: text.querySelector("[data-diff-text-inner], .diff-text-inner")?.textContent ?? "",
  };
}

function reactRow(tr: HTMLTableRowElement): RowParse {
  if (tr.querySelector(HUNK)) return "break";
  const cells = Array.from(tr.cells);
  if (!cells.some((c) => isText(c) || isNum(c) || isEmpty(c))) return null;
  if (cells.length >= 4) return { split: true, row: sideRow(reactCell(cells[1], cells[0]), reactCell(cells[3], cells[2])) };
  const text = cells.find(isText);
  if (!text) return "break";
  const c = reactCell(text);
  if (c.type === "del") return { split: false, row: { old: { num: c.num ?? lineNo(cells[0]), text: c.text }, ctx: false } };
  if (c.type === "add") return { split: false, row: { new: { num: c.num ?? lineNo(cells[1]), text: c.text }, ctx: false } };
  const nums = cells.filter(isNum);
  return { split: false, row: { old: { num: lineNo(nums[0]), text: c.text }, new: { num: lineNo(nums[1]), text: c.text }, ctx: true } };
}


function hash(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(36) + ":" + s.length;
}

function parseTable(table: HTMLTableElement, flavor: Flavor): Parsed {
  const segments: Parsed["segments"] = [];
  let cur: Parsed["segments"][number] | null = null;
  let layout: Parsed["layout"] = "unified", cols = 0;
  const sig: string[] = [];
  for (const tr of Array.from(table.rows)) {
    if (tr.classList.contains("mdt-row") || tr.parentElement?.tagName === "THEAD") continue;
    const parsed = flavor === "classic" ? classicRow(tr) : reactRow(tr);
    if (parsed === "break") { if (cur) segments.push(cur); cur = null; sig.push("|"); continue; }
    if (!parsed) continue;
    if (parsed.split) layout = "split";
    cols = Math.max(cols, Array.from(tr.cells).reduce((n, c) => n + (c.colSpan || 1), 0));
    cur ??= { trs: [], rows: [] };
    cur.trs.push(tr);
    cur.rows.push(parsed.row);
    const r = parsed.row;
    sig.push(`${r.old?.num}:${r.old?.text}\u0001${r.new?.num}:${r.new?.text}`);
  }
  if (cur) segments.push(cur);
  return { layout, cols, segments, sig: hash(layout + sig.join("\n")) };
}

export interface DiffOptions { targetLanguage: string }

export function processDiff({ table, path, flavor }: DiffTable, opts: DiffOptions): void {
  const parsed = parseTable(table, flavor);
  const prev = states.get(table);
  if (prev && prev.sig === parsed.sig && prev.rows.every((r) => r.isConnected)) { ensureToggle(table, path, flavor, prev); return; }
  prev?.rows.forEach((r) => r.remove());
  const state: TableState = { sig: parsed.sig, rows: [], toggle: prev?.toggle };
  states.set(table, state);
  tracked.add(table);
  table.dataset.mdtPath = path;
  table.toggleAttribute("data-mdt-off", offPaths.has(path));
  const keep = (b: { text: string }) => needsTranslation(b.text, opts.targetLanguage);
  const built = parsed.segments.map((seg) => buildUnits(seg.rows, keep));
  // Verbatim rows complete the translation. A file with nothing to translate gets no rows.
  const translating = built.some((units) => units.some((u) => !u.verbatim));
  parsed.segments.forEach((seg, i) => {
    if (!translating) return;
    const lastAt = new Map<number, HTMLTableRowElement>();
    for (const units of packRows(built[i], parsed.layout === "split")) {
      const anchor = units[0].anchor;
      const row = makeRow(units, parsed, path);
      (lastAt.get(anchor) ?? seg.trs[anchor]).after(row);
      lastAt.set(anchor, row);
      state.rows.push(row);
    }
  });
  ensureToggle(table, path, flavor, state);
}

function cell(className: string, span = 1): HTMLTableCellElement {
  const td = document.createElement("td");
  td.className = className;
  if (span > 1) td.colSpan = span;
  return td;
}

/** Split view puts a deleted block and the added block at the same place on one row. */
function packRows(units: Unit[], split: boolean): Unit[][] {
  const rows: Unit[][] = [];
  for (const u of units) {
    const prev = rows[rows.length - 1];
    if (split && u.kind === "add" && prev?.length === 1 && prev[0].kind === "del" && prev[0].anchor === u.anchor) prev.push(u);
    else rows.push([u]);
  }
  return rows;
}

function makeRow(units: Unit[], parsed: Parsed, path: string): HTMLTableRowElement {
  const tr = document.createElement("tr");
  tr.className = "mdt-row";
  tr.dataset.kind = units.map((u) => u.kind).join(" ");
  tr.toggleAttribute("data-verbatim", units.every((u) => u.verbatim));
  let left: HTMLTableCellElement | undefined, right: HTMLTableCellElement | undefined, main: HTMLTableCellElement | undefined;
  if (parsed.layout === "split") {
    left = cell("mdt-text mdt-left"); right = cell("mdt-text mdt-right");
    tr.append(cell("mdt-num"), left, cell("mdt-num"), right);
    if (parsed.cols > 4) right.colSpan = parsed.cols - 3;
  } else {
    main = cell("mdt-text");
    tr.append(cell("mdt-num", Math.max(1, parsed.cols - 1)), main);
  }
  for (const unit of units) {
    const changed = unit.kind !== "ctx";
    const slots: Slots = main
      ? { main: host(main, unit.kind === "add" ? "new" : unit.kind === "del" ? "old" : "") }
      : { left: unit.kind !== "add" ? host(left!, changed ? "old" : "") : undefined, right: unit.kind !== "del" ? host(right!, changed ? "new" : "") : undefined };
    request(tr, unit, slots, `Markdown file ${path}`);
  }
  return tr;
}

type Slots = { left?: HTMLElement; right?: HTMLElement; main?: HTMLElement };

function request(tr: HTMLElement, unit: Unit, slots: Slots, context: string): void {
  const all = [slots.left, slots.right, slots.main].filter((s): s is HTMLElement => !!s);
  if (unit.verbatim) {
    // Nothing to translate: the source itself is rendered, without a request.
    whenVisible(tr, () => {
      if (unit.kind === "mod") fillPair(slots, renderSource(unit.old!), renderSource(unit.new!));
      else fillOne(slots, renderSource((unit.kind === "del" ? unit.old! : (unit.new ?? unit.old)!)));
    });
    return;
  }
  const body = unit.kind === "mod"
    ? { kind: "pair" as const, old: unit.old!.text, new: unit.new!.text }
    : { kind: "md" as const, text: (unit.kind === "del" ? unit.old! : (unit.new ?? unit.old)!).text };
  const run = (fresh = false) => {
    all.forEach(showLoading);
    requestTranslation(body, context, fresh).then(
      (r) => fill(unit, slots, r),
      (e: RequestError) => all.forEach((s) => showError(s, e.code, e.message, () => run(true))),
    );
  };
  whenVisible(tr, () => run());
}


function host(td: HTMLElement, side: "old" | "new" | ""): HTMLElement {
  const { host, body } = createHost("diff");
  if (side) body.classList.add(side);
  td.append(host);
  return body;
}

const make = (tag: string) => () => document.createElement(tag);
const visible = (t: string) => t.trim().length > 0;

function fill(unit: Unit, slots: Slots, r: Result): void {
  if (unit.kind === "mod") fillPair(slots, renderMarkdown(r.old ?? ""), renderMarkdown(r.new ?? ""));
  else fillOne(slots, renderMarkdown(r.text ?? ""));
}

/** A block shown as it is: code as preformatted text, anything else as rendered Markdown. */
function renderSource(block: Block): HTMLElement {
  if (!block.code) return renderMarkdown(block.text);
  const out = document.createElement("div");
  const pre = document.createElement("pre"), code = document.createElement("code");
  code.textContent = block.code.content;
  pre.append(code);
  out.append(pre);
  return out;
}

function fillOne(slots: Slots, el: HTMLElement): void {
  [slots.left, slots.right, slots.main].filter((s): s is HTMLElement => !!s)
    .forEach((s, i) => s.replaceChildren(i ? el.cloneNode(true) : el));
}

/** Shows the old and new version of one passage and marks what changed between them. */
function fillPair(slots: Slots, oldEl: HTMLElement, newEl: HTMLElement): void {
  const changes = diffWords(oldEl.textContent ?? "", newEl.textContent ?? "");
  const usable = changes && sameRatio(changes) >= 0.35;
  const dels = usable ? changes.filter((c) => c.op === "del" && visible(c.text)) : [];
  const inss = usable ? changes.filter((c) => c.op === "ins" && visible(c.text)) : [];
  if (slots.main) {
    if (!usable) {
      oldEl.className = "version old"; newEl.className = "version new";
      slots.main.replaceChildren(oldEl, newEl);
      return;
    }
    const removed = dels.map((c) => {
      const del = document.createElement("del");
      del.append(cloneInline(oldEl, c.a, c.a + c.text.length));
      return { at: c.b, el: del };
    });
    markRanges(newEl, inss.map((c) => [c.b, c.b + c.text.length]), make("ins"));
    insertAt(newEl, removed);
    newEl.className = "merged";
    slots.main.replaceChildren(newEl);
    return;
  }
  markRanges(oldEl, dels.map((c) => [c.a, c.a + c.text.length]), make("del"));
  markRanges(newEl, inss.map((c) => [c.b, c.b + c.text.length]), make("ins"));
  slots.left?.replaceChildren(oldEl);
  slots.right?.replaceChildren(newEl);
}

function syncToggle(button: HTMLElement): void {
  const off = offPaths.has(button.dataset.mdtPath ?? "");
  button.textContent = off ? "Translation off" : "Translation on";
  button.setAttribute("aria-pressed", String(!off));
}

function ensureToggle(table: HTMLTableElement, path: string, flavor: Flavor, state: TableState): void {
  if (state.toggle?.isConnected) return;
  let anchor: Element | null = null;
  if (flavor === "classic") anchor = table.closest(".file, .js-file")?.querySelector(".file-header .file-actions, .file-header .file-info") ?? null;
  else {
    const header = table.closest("[id^='diff-']")?.querySelector("[class*='diff-file-header']");
    anchor = header?.querySelector(".flex-justify-end") ?? header ?? null;
  }
  if (!anchor) return;
  // GitHub can replace the table and keep the header; reuse the button that is there.
  const existing = anchor.querySelector<HTMLElement>(":scope > .mdt-toggle");
  if (existing) { state.toggle = existing; return; }
  const button = document.createElement("button");
  button.type = "button";
  button.className = "mdt-toggle";
  button.title = "Show or hide translations for this file";
  button.dataset.mdtPath = path;
  button.onclick = (e) => {
    e.preventDefault(); e.stopPropagation();
    if (offPaths.has(path)) offPaths.delete(path); else offPaths.add(path);
    for (const t of Array.from(document.querySelectorAll<HTMLElement>("table[data-mdt-path]"))) t.toggleAttribute("data-mdt-off", offPaths.has(t.dataset.mdtPath ?? ""));
    document.querySelectorAll<HTMLElement>(".mdt-toggle").forEach(syncToggle);
  };
  syncToggle(button);
  anchor.prepend(button);
  state.toggle = button;
}

export function resetDiffs(): void {
  for (const table of tracked) {
    states.get(table)?.rows.forEach((r) => r.remove());
    states.delete(table);
  }
  tracked.clear();
  document.querySelectorAll(".mdt-toggle").forEach((b) => b.remove());
  document.querySelectorAll("table[data-mdt-path]").forEach((t) => { t.removeAttribute("data-mdt-path"); t.removeAttribute("data-mdt-off"); });
}

export function pruneTracked(): void {
  for (const t of tracked) if (!t.isConnected) tracked.delete(t);
}
