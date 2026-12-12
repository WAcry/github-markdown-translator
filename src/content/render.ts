/**
 * Translation hosts and rendering. Every translation lives in the shadow root of an
 * <mdt-tr> element, so selection, copy, and "Quote reply" on GitHub only see the
 * original text, and GitHub styles do not leak in.
 */
import { Marked } from "marked";

const marked = new Marked({ gfm: true, breaks: false, async: false });

const CSS = `
:host { display: block; white-space: normal; }
.body { font: inherit; color: inherit; overflow-wrap: anywhere; }
.doc { margin-top: 0.2em; }
.diff { font-family: var(--fontStack-sansSerif, -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans", Helvetica, Arial, sans-serif);
  font-size: 13px; line-height: 1.6; }
p, ul, ol, blockquote, table, pre, h1, h2, h3, h4, h5, h6 { margin: 0; }
* + p, * + ul, * + ol, * + blockquote, * + table, * + pre { margin-top: 0.4em; }
ul, ol { padding-left: 1.6em; }
h1, h2, h3, h4, h5, h6 { font-weight: 600; }
.diff h1 { font-size: 1.3em; } .diff h2 { font-size: 1.2em; } .diff h3 { font-size: 1.1em; } .diff h4, .diff h5, .diff h6 { font-size: 1em; }
code { font-family: var(--fontStack-monospace, ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace);
  font-size: 85%; padding: 0.1em 0.35em; border-radius: 6px; background: var(--bgColor-neutral-muted, rgba(175, 184, 193, 0.2)); }
pre { white-space: pre-wrap; }
pre code { display: block; padding: 0.5em; }
a, .link { color: var(--fgColor-accent, #0969da); text-decoration: none; }
a:hover { text-decoration: underline; }
blockquote { padding-left: 0.8em; border-left: 0.25em solid var(--borderColor-default, #d0d7de); color: var(--fgColor-muted, #59636e); }
table { border-collapse: collapse; }
td, th { border: 1px solid var(--borderColor-default, #d0d7de); padding: 2px 8px; }
img { max-width: 100%; }
ins { text-decoration: none; border-radius: 3px;
  background: var(--diffBlob-additionWord-bgColor, var(--diffBlob-addition-bgColor-word, rgba(46, 160, 67, 0.4))); }
del { text-decoration: none; border-radius: 3px;
  background: var(--diffBlob-deletionWord-bgColor, var(--diffBlob-deletion-bgColor-word, rgba(248, 81, 73, 0.4))); }
.merged del { text-decoration: line-through; }
.diff.old, .diff.new { padding-left: 8px; }
.diff.old { box-shadow: inset 2px 0 0 var(--fgColor-danger, #d1242f); }
.diff.new { box-shadow: inset 2px 0 0 var(--fgColor-success, #1a7f37); }
.version + .version { margin-top: 0.4em; }
.version.old { border-left: 3px solid var(--fgColor-danger, #d1242f); padding-left: 8px; }
.version.new { border-left: 3px solid var(--fgColor-success, #1a7f37); padding-left: 8px; }
.status { color: var(--fgColor-muted, #59636e); font-size: 12px; }
.status.error { color: var(--fgColor-danger, #d1242f); }
.status button { font: inherit; color: var(--fgColor-accent, #0969da); background: none; border: 0; padding: 0; margin-left: 6px; cursor: pointer; }
.loading::after { content: "…"; animation: dots 1.2s steps(3, end) infinite; display: inline-block; overflow: hidden; vertical-align: bottom; width: 0; }
@keyframes dots { to { width: 1.2em; } }
`;

export interface Host { host: HTMLElement; body: HTMLElement }

export function createHost(className: "doc" | "diff"): Host {
  const host = document.createElement("mdt-tr");
  const root = host.attachShadow({ mode: "open" });
  const style = document.createElement("style");
  style.textContent = CSS;
  const body = document.createElement("div");
  body.className = `body ${className}`;
  root.append(style, body);
  return { host, body };
}

export function showLoading(body: HTMLElement): void {
  body.replaceChildren(Object.assign(document.createElement("span"), { className: "status loading", textContent: "Translating" }));
}

export function showError(body: HTMLElement, code: string, message: string, retry: () => void): void {
  const line = Object.assign(document.createElement("span"), { className: "status error" });
  const button = document.createElement("button");
  if (code === "auth") {
    line.textContent = "Sign in to translate.";
    button.textContent = "Open settings";
    button.onclick = () => chrome.runtime.sendMessage({ t: "options.open" });
  } else {
    line.textContent = `Translation failed: ${message}`;
    button.textContent = "Retry";
    button.onclick = retry;
  }
  line.append(button);
  body.replaceChildren(line);
}

const BLOCK_TAGS = new Set(["p", "br", "strong", "em", "b", "i", "del", "s", "ins", "code", "pre", "ul", "ol", "li", "blockquote",
  "h1", "h2", "h3", "h4", "h5", "h6", "table", "thead", "tbody", "tr", "th", "td", "hr", "kbd", "sup", "sub", "mark", "span", "u",
  "details", "summary", "dl", "dt", "dd", "center", "div"]);

function sanitizeInto(target: Node, source: Node): void {
  for (const child of Array.from(source.childNodes)) {
    if (child.nodeType === Node.TEXT_NODE) { target.appendChild(document.createTextNode(child.textContent ?? "")); continue; }
    if (child.nodeType !== Node.ELEMENT_NODE) continue;
    const el = child as Element;
    const tag = el.tagName.toLowerCase();
    if (tag === "img" || tag === "input" || tag === "script" || tag === "style") continue;
    if (tag === "a") {
      // Links in Markdown source are relative to the repository; show them as text.
      const span = document.createElement("span");
      span.className = "link";
      sanitizeInto(span, el);
      target.appendChild(span);
      continue;
    }
    if (!BLOCK_TAGS.has(tag)) { sanitizeInto(target, el); continue; }
    const out = document.createElement(tag);
    for (const attr of ["align", "start"]) { const v = el.getAttribute(attr); if (v && /^[\w-]+$/.test(v)) out.setAttribute(attr, v); }
    sanitizeInto(out, el);
    target.appendChild(out);
  }
}

/**
 * Prepares translated Markdown for rendering. CommonMark ignores emphasis markers that
 * touch CJK text or punctuation, as in "看**注意：**这里", so paired markers become tags.
 * Reference links lose their definitions in a diff, so they become plain links.
 * Angle brackets that are not common inline HTML, as in "<experiment ID>", stay text.
 * Code spans stay as they are, and underscores inside words such as snake_case are kept.
 */
export function fixInlineMarkdown(md: string): string {
  const rules: [RegExp, string][] = [
    [/<(?!\/?(?:a|b|i|u|s|em|strong|code|kbd|br|sup|sub|del|ins|mark|img|p|span|div|details|summary|picture|source|h[1-6]|table|thead|tbody|tr|td|th|ul|ol|li|dl|dt|dd|blockquote|center|hr|pre)\b[^<>]*>)(?!https?:)/gi, "&lt;"],
    [/(?<!\\)\[([^\]\n]+)\]\[[^\]\n]*\]/g, "[$1](#)"],
    [/\*\*\*(?=\S)([^*\n]+?)(?<=\S)\*\*\*/g, "<strong><em>$1</em></strong>"],
    [/(?<!\\)\*\*(?=[^\s*])([^\n]+?)(?<=[^\s*\\])\*\*/g, "<strong>$1</strong>"],
    [/(?<![\\A-Za-z0-9_])__(?=[^\s_])([^\n]+?)(?<=[^\s_\\])__(?![A-Za-z0-9_])/g, "<strong>$1</strong>"],
    [/(?<![\\*])\*(?=[^\s*])([^*\n]+?)(?<=[^\s*\\])\*(?!\*)/g, "<em>$1</em>"],
    [/(?<![\\A-Za-z0-9_])_(?=[^\s_])([^_\n]+?)(?<=[^\s_\\])_(?![A-Za-z0-9_])/g, "<em>$1</em>"],
  ];
  return md.split(/(`+[^`]*?`+)/).map((part, i) => i % 2 ? part : rules.reduce((s, [re, to]) => s.replace(re, to), part)).join("");
}

/** Renders translated Markdown source into safe DOM. */
export function renderMarkdown(md: string): HTMLElement {
  const html = marked.parse(fixInlineMarkdown(md)) as string;
  const parsed = new DOMParser().parseFromString(html, "text/html");
  const out = document.createElement("div");
  sanitizeInto(out, parsed.body);
  return out;
}

/** Serialized inline HTML for the model, plus the original elements it refers to. */
export interface InlineSource { html: string; refs: Element[]; text: string }

const KEEP_INLINE: Record<string, string> = { code: "code", strong: "b", b: "b", em: "i", i: "i", del: "s", s: "s", ins: "ins",
  kbd: "kbd", sup: "sup", sub: "sub", mark: "mark", u: "u" };
const DROP = new Set(["svg", "input", "button", "script", "style", "template", "mdt-tr", "clipboard-copy", "tool-tip"]);

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function serializeInline(nodes: Node[]): InlineSource {
  const refs: Element[] = [];
  let text = "";
  const walk = (node: Node, inCode: boolean): string => {
    if (node.nodeType === Node.TEXT_NODE) {
      const raw = node.textContent ?? "";
      const t = inCode ? raw : raw.replace(/\s+/g, " ");
      text += t;
      return escapeHtml(t);
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return "";
    const el = node as Element;
    const tag = el.tagName.toLowerCase();
    if (DROP.has(tag) || el.hasAttribute("data-mdt-skip") || (tag === "a" && el.classList.contains("anchor"))) return "";
    const inner = () => Array.from(el.childNodes, (c) => walk(c, inCode || tag === "code")).join("");
    if (tag === "br") { text += "\n"; return "<br>"; }
    if (tag === "img") { refs.push(el); return `<img i="${refs.length - 1}">`; }
    if (tag === "g-emoji") { const t = el.textContent ?? ""; text += t; return escapeHtml(t); }
    if (tag === "a") { refs.push(el); const i = refs.length - 1; return `<a i="${i}">${inner()}</a>`; }
    const keep = KEEP_INLINE[tag];
    if (keep) return `<${keep}>${inner()}</${keep}>`;
    return inner();
  };
  const html = nodes.map((n) => walk(n, false)).join("").trim();
  return { html, refs, text: text.trim() };
}

const REBUILD_TAGS: Record<string, string> = { code: "code", b: "strong", i: "em", s: "del", ins: "ins", kbd: "kbd", sup: "sup",
  sub: "sub", mark: "mark", u: "u", br: "br", strong: "strong", em: "em", del: "del" };

/** Builds DOM from the model's inline HTML. Links and images are copies of the originals. */
export function renderInline(html: string, refs: Element[]): HTMLElement {
  const parsed = new DOMParser().parseFromString(`<body>${html}</body>`, "text/html");
  const out = document.createElement("div");
  const build = (target: Node, source: Node) => {
    for (const child of Array.from(source.childNodes)) {
      if (child.nodeType === Node.TEXT_NODE) { target.appendChild(document.createTextNode(child.textContent ?? "")); continue; }
      if (child.nodeType !== Node.ELEMENT_NODE) continue;
      const el = child as Element;
      const tag = el.tagName.toLowerCase();
      const ref = el.hasAttribute("i") ? refs[Number(el.getAttribute("i"))] : undefined;
      if (tag === "img") { if (ref?.tagName === "IMG") target.appendChild(ref.cloneNode(true)); continue; }
      if (tag === "a" && ref?.tagName === "A") {
        const a = ref.cloneNode(false) as Element;
        a.removeAttribute("id");
        build(a, el);
        target.appendChild(a);
        continue;
      }
      const mapped = REBUILD_TAGS[tag];
      if (!mapped) { build(target, el); continue; }
      const e = document.createElement(mapped);
      build(e, el);
      target.appendChild(e);
    }
  };
  build(out, parsed.body);
  return out;
}
