import { DEFAULT_SETTINGS, type Settings } from "../shared/settings.ts";
import { forgetAll, pruneObserved } from "./client.ts";
import { findDiffTables, processDiff, pruneTracked, resetDiffs } from "./diff.ts";
import { processRendered, pruneRendered, resetRendered } from "./rendered.ts";

let settings: Settings = DEFAULT_SETTINGS;
let timer: ReturnType<typeof setTimeout> | null = null;
// A full scan looks at everything; otherwise only bodies and tables that changed.
let full = true;
const dirtyBodies = new Set<Element>();
const dirtyTables = new Set<Element>();

function ours(node: Node): boolean {
  if (node.nodeType !== Node.ELEMENT_NODE) return false;
  const el = node as Element;
  return el.tagName === "MDT-TR" || el.classList.contains("mdt-row") || el.classList.contains("mdt-toggle");
}

function scan(): void {
  timer = null;
  if (settings.enabled) {
    const opts = { targetLanguage: settings.targetLanguage, docs: settings.translateDocs, comments: settings.translateComments };
    if (settings.translateDocs || settings.translateComments) processRendered(document, opts, full ? undefined : new Set(dirtyBodies));
    if (settings.translateDiffs) {
      for (const t of findDiffTables(document)) if (full || dirtyTables.has(t.table)) processDiff(t, opts);
    }
  }
  pruneTracked();
  pruneRendered();
  pruneObserved();
  dirtyBodies.clear();
  dirtyTables.clear();
  full = false;
}

function schedule(): void {
  timer ??= setTimeout(scan, 150);
}

function collect(root: Element, selector: string, into: Set<Element>): void {
  if (root.matches(selector)) into.add(root);
  root.querySelectorAll(selector).forEach((el) => into.add(el));
}

const observer = new MutationObserver((records) => {
  let relevant = false;
  for (const rec of records) {
    const changed = [...Array.from(rec.addedNodes), ...Array.from(rec.removedNodes)];
    if (rec.type === "childList" && changed.length && changed.every(ours)) continue;
    const target = rec.target.nodeType === Node.ELEMENT_NODE ? (rec.target as Element) : rec.target.parentElement;
    if (!target || target.closest("mdt-tr")) continue;
    const body = target.closest(".markdown-body");
    const table = target.closest("table");
    if (body) dirtyBodies.add(body);
    if (table) dirtyTables.add(table);
    for (const n of Array.from(rec.addedNodes)) {
      if (n.nodeType !== Node.ELEMENT_NODE || ours(n)) continue;
      collect(n as Element, ".markdown-body", dirtyBodies);
      collect(n as Element, "table", dirtyTables);
    }
    relevant ||= dirtyBodies.size > 0 || dirtyTables.size > 0;
  }
  if (relevant) schedule();
});

function reset(): void {
  resetRendered();
  resetDiffs();
  forgetAll();
}

async function start(): Promise<void> {
  const { settings: stored } = await chrome.storage.sync.get("settings");
  settings = { ...DEFAULT_SETTINGS, ...(stored ?? {}) };
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "sync" || !changes.settings) return;
    settings = { ...DEFAULT_SETTINGS, ...(changes.settings.newValue ?? {}) };
    reset();
    full = true;
    schedule();
  });
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.t === "toggle") document.documentElement.toggleAttribute("data-mdt-hidden");
  });
  observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  scan();
}

// Enabling a new host injects this script into tabs that may already run it.
const flag = "__mdtLoaded";
if (!(window as unknown as Record<string, unknown>)[flag]) {
  (window as unknown as Record<string, unknown>)[flag] = true;
  void start();
}
