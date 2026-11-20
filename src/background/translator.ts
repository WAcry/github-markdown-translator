/**
 * Batches translation items into streaming Responses requests to the ChatGPT Codex
 * backend, and reports each item as soon as its translation is complete.
 */
import { getCredentials, recoverUnauthorized } from "../shared/auth.ts";
import type { ErrorCode, ModelInfo, TranslateItem } from "../shared/messages.ts";
import { loadSettings, type Settings } from "../shared/settings.ts";
import { cacheGet, cachePut, type CachedValue } from "./cache.ts";

const BASE = "https://chatgpt.com/backend-api/codex";
const CLIENT_VERSION = "0.170.0";
const MAX_PARALLEL = 4;
const MAX_ITEMS = 12;
const MAX_CHARS = 6000;

export class TranslateError extends Error {
  constructor(readonly code: ErrorCode, message: string) { super(message); }
}

export interface Listener {
  result(value: CachedValue): void;
  error(err: TranslateError): void;
  /** Set when the page that asked is gone. */
  closed?: boolean;
}

interface Job {
  key: string;
  item: TranslateItem;
  context: string;
  /** Settings the key was made with; the request uses the same ones. */
  settings: Settings;
  listeners: Set<Listener>;
  attempts: number;
}

const pending: Job[] = [];
const jobs = new Map<string, Job>();
let running = 0;

export function instructions(s: Settings): string {
  const glossary = s.glossary.split("\n").map((l) => l.trim()).filter(Boolean);
  return [
    `Translate GitHub content into ${s.targetLanguage}.`,
    "The input has items. Each item starts with a marker line such as ⟦1⟧. Reply with every marker in the same order, each followed by its translation, and nothing else.",
    "Translate only the human language. Keep code, identifiers, commands, paths, URLs, HTML tags, and Markdown syntax as they are.",
    "Markdown source can have hard line breaks inside a paragraph; join them.",
    "⟦Na⟧ and ⟦Nb⟧ are the old and new versions of one passage. Use identical wording for the parts they share.",
    "If an item needs no translation, repeat it unchanged.",
    ...(glossary.length ? ["Glossary (\"term = translation\"; a term alone stays as is):", ...glossary] : []),
  ].join("\n");
}

async function sha256(text: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** The prompt, model, and effort are part of the key, so any change to them translates again. */
export async function cacheKey(item: TranslateItem, s: Settings): Promise<string> {
  const source = item.kind === "pair" ? [item.old, item.new] : [item.text];
  return sha256(JSON.stringify([instructions(s), s.model, s.effort, item.kind, ...source]));
}

/**
 * Translates items. Cached items are answered first. Returns a function that detaches
 * the listener, which cancels work nobody waits for anymore.
 */
export async function translate(items: { item: TranslateItem; listener: Listener }[], context: string, fresh: boolean): Promise<void> {
  const settings = await loadSettings();
  for (const { item, listener } of items) {
    const key = await cacheKey(item, settings);
    if (!fresh) {
      const hit = await cacheGet(key);
      if (hit) { listener.result(hit); continue; }
    }
    if (listener.closed) continue;
    let job = jobs.get(key);
    if (!job) {
      job = { key, item, context, settings, listeners: new Set(), attempts: 0 };
      jobs.set(key, job);
      pending.push(job);
    }
    job.listeners.add(listener);
  }
  pump();
}

export function detach(listener: Listener): void {
  for (const job of jobs.values()) job.listeners.delete(listener);
  for (let i = pending.length - 1; i >= 0; i--) {
    if (!pending[i].listeners.size) { jobs.delete(pending[i].key); pending.splice(i, 1); }
  }
}

function size(item: TranslateItem): number {
  return item.kind === "pair" ? item.old.length + item.new.length : item.text.length;
}

// A long reasoning phase sends no events; extension API calls keep the service worker alive.
let keepAlive: ReturnType<typeof setInterval> | undefined;

function pump(): void {
  while (running < MAX_PARALLEL && pending.length) {
    const first = pending.shift()!;
    const batch = [first];
    let chars = size(first.item);
    for (let i = 0; i < pending.length && batch.length < MAX_ITEMS; ) {
      const job = pending[i];
      if (job.context === first.context && job.settings === first.settings && chars + size(job.item) <= MAX_CHARS) {
        batch.push(job); chars += size(job.item); pending.splice(i, 1);
      } else i++;
    }
    running++;
    keepAlive ??= setInterval(() => void chrome.runtime.getPlatformInfo(), 20_000);
    void runBatch(batch).finally(() => {
      running--;
      pump();
      if (!running && keepAlive) { clearInterval(keepAlive); keepAlive = undefined; }
    });
  }
}

function fail(job: Job, err: TranslateError): void {
  jobs.delete(job.key);
  for (const l of job.listeners) l.error(err);
}

function succeed(job: Job, value: CachedValue): void {
  jobs.delete(job.key);
  void cachePut(job.key, value);
  for (const l of job.listeners) l.result(value);
}

export function buildInput(batch: { item: TranslateItem }[], context: string): string {
  const parts = [`Context: ${context}`, ""];
  batch.forEach(({ item }, i) => {
    if (item.kind === "pair") parts.push(`⟦${i + 1}a⟧`, item.old, `⟦${i + 1}b⟧`, item.new);
    else parts.push(`⟦${i + 1}⟧`, item.text);
  });
  return parts.join("\n");
}

/** Splits streamed output into marker sections. Returns completed sections in order. */
export function parseSections(output: string, complete: boolean): { id: string; text: string }[] {
  const marker = /^[ \t]*⟦(\d+[ab]?)⟧[ \t]*$/gm;
  const found: { id: string; start: number; end: number }[] = [];
  for (let m = marker.exec(output); m; m = marker.exec(output)) found.push({ id: m[1], start: m.index, end: m.index + m[0].length });
  const out: { id: string; text: string }[] = [];
  found.forEach((f, i) => {
    const next = found[i + 1];
    if (!next && !complete) return;
    out.push({ id: f.id, text: output.slice(f.end, next ? next.start : output.length).replace(/^\n+|\s+$/g, "") });
  });
  return out;
}

async function runBatch(batch: Job[]): Promise<void> {
  for (const j of batch) if (!j.listeners.size) jobs.delete(j.key);
  const live = batch.filter((j) => j.listeners.size);
  if (!live.length) return;
  const settings = live[0].settings;
  const controller = new AbortController();
  const watchdog = setInterval(() => { if (live.every((j) => !j.listeners.size)) controller.abort(); }, 1000);
  const delivered = new Set<Job>();
  const pairs = new Map<number, { a?: string; b?: string }>();
  const deliver = (sections: { id: string; text: string }[]) => {
    for (const { id, text } of sections) {
      const index = parseInt(id, 10) - 1;
      const job = live[index];
      if (!job || delivered.has(job)) continue;
      if (job.item.kind === "pair") {
        const p = pairs.get(index) ?? {};
        if (id.endsWith("a")) p.a = text; else if (id.endsWith("b")) p.b = text; else continue;
        pairs.set(index, p);
        if (p.a === undefined || p.b === undefined) continue;
        delivered.add(job); succeed(job, { old: p.a, new: p.b });
      } else {
        delivered.add(job); succeed(job, { text });
      }
    }
  };
  try {
    await stream(settings, buildInput(live.map((j) => ({ item: j.item })), live[0].context), controller.signal, (output, complete) => deliver(parseSections(output, complete)));
    const missing = live.filter((j) => !delivered.has(j));
    for (const job of missing) {
      if (!job.listeners.size) jobs.delete(job.key);
      else if (++job.attempts < 2) { jobs.set(job.key, job); pending.unshift(job); }
      else fail(job, new TranslateError("api", "The model skipped this passage."));
    }
  } catch (e) {
    const err = e instanceof TranslateError ? e : new TranslateError("network", (e as Error).message || String(e));
    for (const job of live) if (!delivered.has(job)) fail(job, err);
  } finally {
    clearInterval(watchdog);
  }
}

async function authorizedFetch(url: string, init: RequestInit, signal: AbortSignal): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    let creds;
    try { creds = await getCredentials(); }
    catch (e) { throw new TranslateError("auth", (e as Error).message || "Sign in to translate."); }
    const res = await fetch(url, {
      ...init, signal, credentials: "omit",
      headers: { ...(init.headers as Record<string, string>), authorization: `Bearer ${creds.accessToken}`, "chatgpt-account-id": creds.accountId },
    });
    if (res.status === 401 && attempt === 0 && await recoverUnauthorized(creds.accessToken)) continue;
    if (res.status >= 500 && attempt === 0) { await new Promise((r) => setTimeout(r, 1000)); continue; }
    if (res.ok) return res;
    const body = (await res.text().catch(() => "")).slice(0, 300);
    if (res.status === 401 || res.status === 403) throw new TranslateError("auth", `Sign in again (HTTP ${res.status}).`);
    if (res.status === 429) throw new TranslateError("rate_limit", `Rate limited. ${body}`);
    throw new TranslateError("api", `HTTP ${res.status}: ${body}`);
  }
}

async function stream(s: Settings, input: string, signal: AbortSignal, onText: (output: string, complete: boolean) => void): Promise<void> {
  const res = await authorizedFetch(`${BASE}/responses`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "text/event-stream" },
    body: JSON.stringify({
      model: s.model,
      instructions: instructions(s),
      input: [{ type: "message", role: "user", content: [{ type: "input_text", text: input }] }],
      reasoning: { effort: s.effort },
      store: false,
      stream: true,
    }),
  }, signal);
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "", output = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    let cut;
    while ((cut = buffer.indexOf("\n\n")) >= 0) {
      const chunk = buffer.slice(0, cut);
      buffer = buffer.slice(cut + 2);
      const data = chunk.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("");
      if (!data || data === "[DONE]") continue;
      const event = JSON.parse(data);
      if (event.type === "response.output_text.delta") { output += event.delta; onText(output, false); }
      else if (event.type === "response.completed") { onText(output, true); return; }
      else if (event.type === "response.failed" || event.type === "error") {
        const message = event.response?.error?.message ?? event.error?.message ?? event.message ?? "The model request failed.";
        throw new TranslateError("api", message);
      } else if (event.type === "response.incomplete") {
        // The last section may be cut off; only sections closed by a later marker count.
        onText(output, false);
        return;
      }
    }
  }
  onText(output, false);
}

export async function listModels(): Promise<ModelInfo[]> {
  const res = await authorizedFetch(`${BASE}/models?client_version=${CLIENT_VERSION}`, { method: "GET" }, AbortSignal.timeout(20_000));
  const body = await res.json();
  return (body.models ?? [])
    .filter((m: any) => m.visibility !== "hide")
    .map((m: any) => ({ slug: m.slug, defaultEffort: m.default_reasoning_level, efforts: (m.supported_reasoning_levels ?? []).map((e: any) => e.effort) }));
}
