/** Translates rendered Markdown: documents, descriptions, comments, and review threads. */
import { needsTranslation } from "./mdsegment.ts";
import { createHost, renderInline, serializeInline, showError, showLoading } from "./render.ts";
import { requestTranslation, type RequestError, whenVisible } from "./client.ts";

export interface RenderedOptions { targetLanguage: string; docs: boolean; comments: boolean }

const BLOCKS = "p, h1, h2, h3, h4, h5, h6, li, td, th, dt, dd, summary, figcaption";
/** Content that is code, a diff, or a rendering, wherever it appears inside a comment. */
const SKIP = [
  "pre", "code", ".highlight", ".snippet-clipboard-content",
  ".js-suggested-changes-blob",
  ".blob-wrapper", ".blob-wrapper-embedded", ".js-file-line-container", "table.diff-table", "[data-diff-cell]",
  "math-renderer", ".math", "section[data-type]", ".js-render-enrichment-target", ".markdown-alert-title",
  "mdt-tr", "[data-mdt-skip]",
].join(", ");
const BLOCK_CHILD = new Set(["P", "UL", "OL", "PRE", "TABLE", "BLOCKQUOTE", "DIV", "DETAILS", "H1", "H2", "H3", "H4", "H5", "H6",
  "HR", "DL", "SECTION", "FIGURE", "MDT-TR"]);
const EDITOR = ".js-preview-body, .preview-content, [class*='MarkdownEditor'], [class*='markdown-editor' i], [contenteditable='true'], .js-comment-edit-history";
const DOC = "article, #readme, [data-testid='readme'], #wiki-body, .prose-diff, .js-repo-wiki";

interface State { host: HTMLElement; sig: string }
const states = new WeakMap<Element, State>();
const hosts = new Set<HTMLElement>();

export function bodyKind(body: Element): "doc" | "comment" | null {
  if (body.closest(EDITOR)) return null;
  return body.matches(DOC) || body.closest(DOC) ? "doc" : "comment";
}

function inlineNodes(el: Element): Node[] {
  const out: Node[] = [];
  for (const child of Array.from(el.childNodes)) {
    if (child.nodeType === Node.ELEMENT_NODE && (BLOCK_CHILD.has((child as Element).tagName) || (child as Element).matches(SKIP))) {
      // Inline code stays part of the sentence; only block content ends it.
      if ((child as Element).tagName !== "CODE") break;
    }
    out.push(child);
  }
  return out;
}

const pageContext = () => `GitHub page: ${document.title.slice(0, 150)}`;

export function processBody(body: HTMLElement, opts: RenderedOptions): void {
  for (const el of Array.from(body.querySelectorAll<HTMLElement>(BLOCKS))) {
    if (el.closest(".markdown-body") !== body) continue;
    // Only skip areas inside this body; a review comment can itself sit inside a diff table.
    const skip = el.matches(SKIP) ? el : el.parentElement?.closest(SKIP);
    if (skip && body.contains(skip)) continue;
    const nodes = inlineNodes(el);
    const src = serializeInline(nodes);
    const prev = states.get(el);
    if (prev && prev.sig === src.html && prev.host.isConnected) continue;
    if (prev) { prev.host.remove(); hosts.delete(prev.host); states.delete(el); }
    if (!src.html || !needsTranslation(src.text, opts.targetLanguage)) continue;

    const { host, body: out } = createHost("doc");
    const last = nodes[nodes.length - 1];
    el.insertBefore(host, last ? last.nextSibling : el.firstChild);
    states.set(el, { host, sig: src.html });
    hosts.add(host);
    const run = (fresh = false) => {
      showLoading(out);
      requestTranslation({ kind: "html", text: src.html }, pageContext(), fresh).then(
        (r) => out.replaceChildren(...Array.from(renderInline(r.text ?? "", src.refs).childNodes)),
        (e: RequestError) => showError(out, e.code, e.message, () => run(true)),
      );
    };
    whenVisible(host, () => run());
  }
}

export function processRendered(root: ParentNode, opts: RenderedOptions, only?: Set<Element>): void {
  const bodies = only ? Array.from(only) : Array.from(root.querySelectorAll<HTMLElement>(".markdown-body"));
  for (const body of bodies) {
    if (!body.isConnected) continue;
    const kind = bodyKind(body);
    if (!kind || (kind === "doc" && !opts.docs) || (kind === "comment" && !opts.comments)) continue;
    processBody(body as HTMLElement, opts);
  }
}

export function pruneRendered(): void {
  for (const host of hosts) if (!host.isConnected) hosts.delete(host);
}

export function resetRendered(): void {
  for (const host of hosts) host.remove();
  hosts.clear();
}
