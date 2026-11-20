/**
 * Splits a run of Markdown source lines into logical blocks: paragraphs (with hard
 * wraps joined), headings, list items, block quotes, and tables. Lines that are not
 * prose (fenced and indented code, front matter, and HTML comments) become "code"
 * blocks, which are never translated but keep translation rows out of them.
 */

export interface SourceLine {
  /** Caller's reference, for example a row index. */
  ref: number;
  /** 1-based line number in the file, when known. */
  num: number | null;
  text: string;
}

export type BlockKind = "para" | "heading" | "list" | "quote" | "table" | "code";

export interface Block {
  kind: BlockKind;
  refs: number[];
  text: string;
}

// Fences may be indented (inside list items) or quoted.
const FENCE = /^\s*(?:>\s?)*(\x60{3,}|~{3,})([^\x60]*)$/;
const HEADING = /^ {0,3}#{1,6}(\s|$)/;
const LIST = /^\s*([-*+]|\d{1,9}[.)])\s+\S/;
const QUOTE = /^ {0,3}>/;
const HR = /^ {0,3}([-*_])( *\1){2,} *$/;
const SETEXT = /^ {0,3}(=+|-+) *$/;
const TABLE = /^\s*\|/;
const LINK_DEF = /^ {0,3}\[[^\]]+\]:\s*\S/;
const HTML_ONLY = /^\s*(<\/?[A-Za-z][^>]*>\s*)+$/;
const COMMENT_START = /^\s*<!--/;
const INDENTED = /^( {4}|\t)/;
const FRONT_MATTER_END = /^(---|\.\.\.)\s*$/;

/** True when the run likely starts inside a fenced code block. */
function startsInsideFence(lines: SourceLine[]): boolean {
  if (lines[0]?.num === 1) return false;
  const first = lines.findIndex((l) => FENCE.test(l.text));
  if (first < 0) return false;
  // Opening fences usually carry a language; closing fences never do.
  if (FENCE.exec(lines[first].text)![2].trim()) return false;
  const before = lines[first - 1]?.text;
  if (before === undefined) return lines.filter((l) => FENCE.test(l.text)).length % 2 === 1;
  // A fence after a blank line or an introducing colon usually opens a block.
  return before.trim() !== "" && !/:\s*$/.test(before);
}

const YAML_KEY = /^\s*(- )?([\w.-]+|"[^"]*"|'[^']*'):(\s.*)?$/;
const YAML_OTHER = /^\s*(- \S.*|\s+\S.*)$/;

/** True when a hunk near the top of the file starts inside YAML front matter. */
function startsInsideFrontMatter(lines: SourceLine[]): boolean {
  const end = lines.findIndex((l) => FRONT_MATTER_END.test(l.text));
  if (end <= 0 || (lines[end].num ?? 0) > 120) return false;
  const head = lines.slice(0, end).map((l) => l.text).filter((t) => t.trim());
  const keys = head.filter((t) => YAML_KEY.test(t)).length;
  return keys > 0 && keys * 2 >= head.length && head.every((t) => YAML_KEY.test(t) || YAML_OTHER.test(t));
}

export function segmentMarkdown(lines: SourceLine[]): Block[] {
  const blocks: Block[] = [];
  let cur: { kind: BlockKind; lines: SourceLine[] } | null = null;
  let code: SourceLine[] | null = null;
  let lastKind: BlockKind | null = null;
  let fence: { char: string; len: number } | null = startsInsideFence(lines) ? { char: "", len: 0 } : null;
  let inComment = false;
  let inFrontMatter = (lines[0]?.num === 1 && lines[0].text.trim() === "---") || startsInsideFrontMatter(lines);

  const emit = (kind: BlockKind, ls: SourceLine[]) => blocks.push({ kind, refs: ls.map((l) => l.ref), text: ls.map((l) => l.text).join("\n") });
  const flush = () => {
    if (!cur) return;
    emit(cur.kind, cur.lines);
    lastKind = cur.kind;
    cur = null;
  };
  const endCode = () => { if (code) emit("code", code); code = null; };
  const codeLine = (line: SourceLine) => { flush(); (code ??= []).push(line); lastKind = "code"; };
  const start = (kind: BlockKind, line: SourceLine) => { flush(); cur = { kind, lines: [line] }; };

  lines.forEach((line, i) => {
    const t = line.text;
    if (inFrontMatter) {
      codeLine(line);
      if (i > 0 && FRONT_MATTER_END.test(t)) { inFrontMatter = false; endCode(); }
      return;
    }
    const f = FENCE.exec(t);
    if (fence) {
      codeLine(line);
      if (f && f[2].trim() === "" && (!fence.char || (f[1][0] === fence.char && f[1].length >= fence.len))) { fence = null; endCode(); }
      return;
    }
    if (inComment) {
      codeLine(line);
      if (t.includes("-->")) { inComment = false; endCode(); }
      return;
    }
    if (f) { endCode(); codeLine(line); fence = { char: f[1][0], len: f[1].length }; return; }
    if (COMMENT_START.test(t)) { endCode(); codeLine(line); if (t.includes("-->")) endCode(); else inComment = true; return; }
    if (!cur && INDENTED.test(t) && t.trim() && lastKind !== "list") { codeLine(line); return; }
    endCode();
    if (t.trim() === "") { flush(); return; }
    if (HTML_ONLY.test(t) || LINK_DEF.test(t)) { flush(); return; }
    if (HEADING.test(t)) { start("heading", line); flush(); return; }
    if (SETEXT.test(t) && cur?.kind === "para") { cur.lines.push(line); cur.kind = "heading"; flush(); return; }
    if (HR.test(t)) { flush(); return; }
    if (TABLE.test(t)) { if (cur?.kind !== "table") start("table", line); else cur.lines.push(line); return; }
    if (QUOTE.test(t)) { if (cur?.kind !== "quote") start("quote", line); else cur.lines.push(line); return; }
    if (LIST.test(t)) {
      // A tight run of one-line items, like a link list or a table of contents, reads as one block.
      if (cur?.kind === "list" && cur.lines.length < 12 && cur.lines.every((l) => LIST.test(l.text))) cur.lines.push(line);
      else start("list", line);
      return;
    }
    if (cur && cur.kind !== "table") { cur.lines.push(line); return; }
    start("para", line);
  });
  flush();
  endCode();
  return blocks;
}


const HAN = /\p{Script=Han}/gu;
const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/gu;
const HANGUL = /\p{Script=Hangul}/gu;
const LETTER = /\p{L}/gu;

/** Removes code spans, URLs, link targets, and HTML tags before counting words. */
export function proseOf(text: string): string {
  return text
    .replace(/`[^`]*`/g, " ")
    .replace(/\]\([^)]*\)/g, "]")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/<[^>]+>/g, " ");
}

/**
 * Decides whether a piece of text is worth sending: it must contain words, and it must
 * not already be mostly in the target language.
 */
export function needsTranslation(text: string, targetLanguage: string): boolean {
  const prose = proseOf(text);
  const letters = prose.match(LETTER)?.length ?? 0;
  if (letters < 2) return false;
  const target = targetLanguage.toLowerCase();
  const count = (re: RegExp) => prose.match(re)?.length ?? 0;
  let native = 0;
  if (/中文|chinese|汉语|漢語|zh/.test(target)) native = count(HAN);
  else if (/日本|japanese|ja\b/.test(target)) native = count(HAN) + count(KANA);
  else if (/한국|korean|ko\b/.test(target)) native = count(HANGUL);
  // Han characters carry about one word each; Latin words need several letters.
  return native * 3 < letters - native;
}
