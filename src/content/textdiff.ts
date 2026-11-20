/**
 * Word-level diff between two translations, and helpers that mark the result in
 * rendered DOM. Chinese and Japanese text is split into words with Intl.Segmenter.
 */

export interface Change { op: "eq" | "ins" | "del"; text: string; /** Offset in the old (del, eq) or new (ins, eq) text. */ a: number; b: number }

const segmenter = new Intl.Segmenter("zh", { granularity: "word" });

export function tokenize(text: string): string[] {
  return Array.from(segmenter.segment(text), (s) => s.segment);
}

/** LCS diff over word tokens. Returns null for inputs too large to compare cheaply. */
export function diffWords(oldText: string, newText: string): Change[] | null {
  const a = tokenize(oldText), b = tokenize(newText);
  const n = a.length, m = b.length;
  if (n * m > 4_000_000) return null;
  const w = m + 1;
  const lcs = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i * w + j] = a[i] === b[j] ? lcs[(i + 1) * w + j + 1] + 1 : Math.max(lcs[(i + 1) * w + j], lcs[i * w + j + 1]);
    }
  }
  const out: Change[] = [];
  let i = 0, j = 0, ao = 0, bo = 0;
  const push = (op: Change["op"], text: string) => {
    const prev = out[out.length - 1];
    if (prev && prev.op === op) prev.text += text;
    else out.push({ op, text, a: ao, b: bo });
    if (op !== "ins") ao += text.length;
    if (op !== "del") bo += text.length;
  };
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) { push("eq", a[i]); i++; j++; }
    else if (j < m && (i === n || lcs[i * w + j + 1] >= lcs[(i + 1) * w + j])) { push("ins", b[j]); j++; }
    else { push("del", a[i]); i++; }
  }
  return absorbShortEqual(out);
}

/** Folds tiny unchanged runs between two changes into the changes, so marks read as phrases. */
function absorbShortEqual(changes: Change[]): Change[] {
  const out: Change[] = [];
  for (let k = 0; k < changes.length; k++) {
    const c = changes[k];
    const isShort = c.op === "eq" && c.text.trim().length <= 1 && k > 0 && k < changes.length - 1;
    if (isShort && changes[k - 1].op !== "eq" && changes[k + 1].op !== "eq") {
      out.push({ op: "del", text: c.text, a: c.a, b: c.b }, { op: "ins", text: c.text, a: c.a, b: c.b });
    } else out.push({ ...c });
  }
  // Re-merge neighbours and regroup each change run as deletions first, then insertions.
  const merged: Change[] = [];
  let run: Change[] = [];
  const flushRun = () => {
    if (!run.length) return;
    // Within a run, deletions are contiguous in the old text and insertions in the new text.
    const a0 = run[0].a, b0 = run[0].b;
    for (const op of ["del", "ins"] as const) {
      const parts = run.filter((c) => c.op === op);
      if (parts.length) merged.push({ op, text: parts.map((p) => p.text).join(""), a: a0, b: b0 });
    }
    run = [];
  };
  for (const c of out) {
    if (c.op === "eq") { flushRun(); merged.push(c); } else run.push(c);
  }
  flushRun();
  return merged;
}

/** Share of characters, over both texts, that are unchanged. */
export function sameRatio(changes: Change[]): number {
  let same = 0, total = 0;
  for (const c of changes) {
    const len = c.text.replace(/\s/g, "").length;
    total += c.op === "eq" ? 2 * len : len;
    if (c.op === "eq") same += 2 * len;
  }
  return total ? same / total : 1;
}

function textNodes(root: Node): Text[] {
  const out: Text[] = [];
  const walker = (root.ownerDocument ?? (root as Document)).createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) out.push(n as Text);
  return out;
}

const MARK = "data-mdt-mark";

const BLOCK_LEVEL = "p, li, ul, ol, h1, h2, h3, h4, h5, h6, blockquote, table, thead, tbody, tr, td, th, pre, div, hr";

/** Copies the [start, end) text range of root with its inline formatting, without block elements. */
export function cloneInline(root: Node, start: number, end: number): DocumentFragment {
  const doc = root.ownerDocument ?? (root as Document);
  const range = doc.createRange();
  let pos = 0, started = false;
  for (const node of textNodes(root)) {
    const len = node.data.length;
    if (!started && start < pos + len) { range.setStart(node, start - pos); started = true; }
    if (started && end <= pos + len) { range.setEnd(node, end - pos); break; }
    pos += len;
  }
  const frag = range.cloneContents();
  for (const el of Array.from(frag.querySelectorAll(BLOCK_LEVEL))) el.replaceWith(...Array.from(el.childNodes));
  return frag;
}

/** Wraps each [start, end) range of root's text in an element made by make(). */
export function markRanges(root: Node, ranges: [number, number][], make: () => HTMLElement): void {
  // Work backwards so earlier offsets stay valid.
  for (const [start, end] of [...ranges].sort((x, y) => y[0] - x[0])) {
    const nodes = textNodes(root);
    let pos = 0;
    for (const node of nodes) {
      const len = node.data.length;
      const s = Math.max(start, pos), e = Math.min(end, pos + len);
      if (s < e) {
        const range = node.ownerDocument.createRange();
        range.setStart(node, s - pos);
        range.setEnd(node, e - pos);
        const wrap = make();
        wrap.setAttribute(MARK, "");
        range.surroundContents(wrap);
      }
      pos += len;
    }
  }
}

/**
 * Inserts elements at character offsets of root's text. Offsets refer to the text before
 * any insertion. An insertion at the edge of a marked range goes outside the mark.
 */
export function insertAt(root: Node, inserts: { at: number; el: HTMLElement }[]): void {
  for (const { at, el } of [...inserts].sort((x, y) => y.at - x.at)) {
    const nodes = textNodes(root);
    let pos = 0, target: Node | null = null, before = true;
    for (const node of nodes) {
      const len = node.data.length;
      if (at < pos + len || (at === pos + len && node === nodes[nodes.length - 1])) {
        const off = at - pos;
        if (off === 0) target = node;
        else if (off === len) { target = node; before = false; }
        else target = node.splitText(off);
        break;
      }
      pos += len;
    }
    if (!target) { (root as ParentNode).append(el); continue; }
    // Step out of marks so a deletion never lands inside an insertion mark.
    let ref: Node = target;
    while (ref.parentNode && ref.parentNode !== root && (ref.parentNode as Element).hasAttribute?.(MARK)
      && (before ? ref.parentNode.firstChild === ref : ref.parentNode.lastChild === ref)) ref = ref.parentNode;
    if (before) ref.parentNode!.insertBefore(el, ref);
    else ref.parentNode!.insertBefore(el, ref.nextSibling);
  }
}
