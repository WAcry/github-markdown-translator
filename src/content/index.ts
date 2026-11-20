import { DEFAULT_SETTINGS, type Settings } from "../shared/settings.ts";
import { findDiffTables, processDiff, pruneTracked, resetDiffs } from "./diff.ts";
import { processRendered, resetRendered } from "./rendered.ts";

let settings: Settings = DEFAULT_SETTINGS;
let timer: ReturnType<typeof setTimeout> | null = null;
let full = true;
const dirtyBodies = new Set<Element>();

function ours(node: Node): boolean {
  if (node.nodeType !== Node.ELEMENT_NODE) return false;
  const el = node as Element;
  return el.tagName === "MDT-TR" || el.classList.contains("mdt-row") || el.classList.contains("mdt-toggle");
}

function scan(): void {
  timer = null;
  if (!settings.enabled) return;
  const opts = { targetLanguage: settings.targetLanguage, docs: settings.translateDocs, comments: settings.translateComments };
  if (settings.translateDocs || settings.translateComments) processRendered(document, opts, full ? undefined : new Set(dirtyBodies));
  if (settings.translateDiffs) for (const t of findDiffTables(document)) processDiff(t, opts);
  pruneTracked();
  dirtyBodies.clear();
  full = false;
}

function schedule(isFull: boolean): void {
  full ||= isFull;
  timer ??= setTimeout(scan, 150);
}

const observer = new MutationObserver((records) => {
  let relevant = false, added = false;
  for (const rec of records) {
    const changed = [...Array.from(rec.addedNodes), ...Array.from(rec.removedNodes)];
    if (rec.type === "childList" && changed.length && changed.every(ours)) continue;
    const target = rec.target.nodeType === Node.ELEMENT_NODE ? (rec.target as Element) : rec.target.parentElement;
    if (!target || target.closest("mdt-tr")) continue;
    relevant = true;
    const body = target.closest(".markdown-body");
    if (body) dirtyBodies.add(body);
    for (const n of Array.from(rec.addedNodes)) {
      if (n.nodeType !== Node.ELEMENT_NODE) continue;
      const el = n as Element;
      if (el.matches(".markdown-body") || el.querySelector(".markdown-body")) added = true;
    }
  }
  if (relevant) schedule(added);
});

function reset(): void {
  resetRendered();
  resetDiffs();
}

async function start(): Promise<void> {
  const { settings: stored } = await chrome.storage.sync.get("settings");
  settings = { ...DEFAULT_SETTINGS, ...(stored ?? {}) };
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "sync" || !changes.settings) return;
    settings = { ...DEFAULT_SETTINGS, ...(changes.settings.newValue ?? {}) };
    reset();
    schedule(true);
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
