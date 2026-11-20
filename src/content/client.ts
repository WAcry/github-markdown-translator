/** Talks to the service worker. Requests are grouped briefly and answered per item. */
import type { ErrorCode, TranslateEvent, TranslateItem } from "../shared/messages.ts";

export interface Result { text?: string; old?: string; new?: string }
export class RequestError extends Error { constructor(readonly code: ErrorCode | "closed", message: string) { super(message); } }

type ItemBody = { kind: "html" | "md"; text: string } | { kind: "pair"; old: string; new: string };
interface Waiter { resolve(r: Result): void; reject(e: RequestError): void }

let port: chrome.runtime.Port | null = null;
let seq = 0;
const waiters = new Map<string, Waiter>();
const memo = new Map<string, Promise<Result>>();
let queue: { item: TranslateItem; context: string; fresh: boolean }[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;

function connect(): chrome.runtime.Port {
  if (port) return port;
  const p = chrome.runtime.connect({ name: "translate" });
  p.onMessage.addListener((event: TranslateEvent) => {
    if (event.t === "result") {
      const w = waiters.get(event.id);
      waiters.delete(event.id);
      w?.resolve({ text: event.text, old: event.old, new: event.new });
    } else {
      for (const id of event.ids) { const w = waiters.get(id); waiters.delete(id); w?.reject(new RequestError(event.code, event.message)); }
    }
  });
  p.onDisconnect.addListener(() => {
    port = null;
    for (const w of waiters.values()) w.reject(new RequestError("closed", "The extension restarted. Retry."));
    waiters.clear();
  });
  port = p;
  return p;
}

function flush(): void {
  timer = null;
  const groups = new Map<string, typeof queue>();
  for (const q of queue) {
    const k = q.context + (q.fresh ? "\u0000fresh" : "");
    groups.set(k, [...(groups.get(k) ?? []), q]);
  }
  queue = [];
  for (const group of groups.values()) {
    try {
      connect().postMessage({ t: "translate", items: group.map((g) => g.item), context: group[0].context, fresh: group[0].fresh });
    } catch (e) {
      for (const g of group) { const w = waiters.get(g.item.id); waiters.delete(g.item.id); w?.reject(new RequestError("closed", String(e))); }
    }
  }
}

export function requestTranslation(body: ItemBody, context: string, fresh = false): Promise<Result> {
  const key = JSON.stringify(body);
  if (!fresh && memo.has(key)) return memo.get(key)!;
  const id = String(++seq);
  const promise = new Promise<Result>((resolve, reject) => { waiters.set(id, { resolve, reject }); });
  memo.set(key, promise);
  // Keep the memo bounded; the oldest entries go first.
  if (memo.size > 3000) memo.delete(memo.keys().next().value!);
  promise.catch(() => { if (memo.get(key) === promise) memo.delete(key); });
  queue.push({ item: { id, ...body } as TranslateItem, context, fresh });
  timer ??= setTimeout(flush, 40);
  return promise;
}

export function forget(body: ItemBody): void { memo.delete(JSON.stringify(body)); }

/** Drops remembered results, for example after a settings change. */
export function forgetAll(): void { memo.clear(); }

const callbacks = new WeakMap<Element, (() => void)[]>();
const observed = new Set<Element>();
const observer = new IntersectionObserver((entries) => {
  for (const e of entries) {
    if (!e.isIntersecting) continue;
    observer.unobserve(e.target);
    observed.delete(e.target);
    const cbs = callbacks.get(e.target) ?? [];
    callbacks.delete(e.target);
    for (const cb of cbs) cb();
  }
}, { rootMargin: "1200px 0px" });

/** Runs cb once el is near the viewport. */
export function whenVisible(el: Element, cb: () => void): void {
  const cbs = callbacks.get(el);
  if (cbs) { cbs.push(cb); return; }
  callbacks.set(el, [cb]);
  observed.add(el);
  observer.observe(el);
}

/** Stops watching elements that left the page before they became visible. */
export function pruneObserved(): void {
  for (const el of observed) if (!el.isConnected) { observer.unobserve(el); observed.delete(el); callbacks.delete(el); }
}
