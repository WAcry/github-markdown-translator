import { authStatus, logout, pollDeviceCode, requestDeviceCode, type DeviceCode } from "../shared/auth.ts";
import { addHost, listHosts, normalizeOrigin, isBuiltInOrigin } from "../background/hosts.ts";
import type { AuthStatus, ModelInfo, RuntimeRequest } from "../shared/messages.ts";
import { DEFAULT_SETTINGS, EFFORTS, loadSettings, saveSettings, type Settings } from "../shared/settings.ts";

const CUSTOM = "__custom__";

function el<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Missing #${id}`);
  return element as T;
}

type Reply<T> = { ok: true; value: T } | { ok: false; error: string };

/**
 * Sends a request to the service worker. Returns undefined when nothing answered,
 * and throws when the service worker reported an error.
 */
async function ask<T>(request: RuntimeRequest): Promise<T | undefined> {
  let reply: Reply<T> | undefined;
  try {
    reply = await chrome.runtime.sendMessage(request);
  } catch {
    return undefined;
  }
  if (!reply || typeof reply !== "object" || !("ok" in reply)) return undefined;
  if (reply.ok) return reply.value;
  throw new Error(reply.error);
}

let savedTimer: ReturnType<typeof setTimeout> | undefined;
function flashSaved(message = "Saved"): void {
  const saved = el("saved");
  saved.textContent = message;
  saved.style.opacity = "1";
  clearTimeout(savedTimer);
  savedTimer = setTimeout(() => { saved.style.opacity = "0"; }, 1500);
}

async function save(patch: Partial<Settings>): Promise<void> {
  settings = await saveSettings(patch);
  flashSaved();
}

function debounce<A extends unknown[]>(fn: (...args: A) => void, ms: number): (...args: A) => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return (...args: A) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

let settings: Settings = DEFAULT_SETTINGS;
let models: ModelInfo[] = [];

// ---------------------------------------------------------------------------------------------
// Account

function formatTime(ms: number): string {
  return new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

function describe(status: AuthStatus): string {
  const who = status.email ? ` as ${status.email}` : "";
  const plan = status.plan ? ` (${status.plan})` : "";
  if (status.source === "dev") {
    const expiry = status.expiresAt ? ` It expires ${formatTime(status.expiresAt)}.` : "";
    return status.loggedIn
      ? `Using a local test token${who}${plan}.${expiry}`
      : `The local test token${who} expired. Sign in with ChatGPT.`;
  }
  if (status.loggedIn) return `Signed in with ChatGPT${who}${plan}.`;
  return "Not signed in. Sign in with your ChatGPT account to translate with your Codex plan.";
}

async function renderAuth(): Promise<void> {
  const status = await authStatus();
  el("auth-status").textContent = describe(status);
  el("sign-in").hidden = deviceLogin !== undefined || (status.loggedIn && status.source === "device");
  el("sign-out").hidden = status.source !== "device";
}

let deviceLogin: AbortController | undefined;
let deviceCode: DeviceCode | undefined;

function showAuthError(message: string | undefined): void {
  const error = el("auth-error");
  error.textContent = message ?? "";
  error.hidden = !message;
}

async function startSignIn(): Promise<void> {
  showAuthError(undefined);
  const button = el<HTMLButtonElement>("sign-in");
  button.disabled = true;
  const controller = new AbortController();
  try {
    deviceCode = await requestDeviceCode();
    deviceLogin = controller;
    el("device-code").textContent = deviceCode.userCode;
    el("device").hidden = false;
    await renderAuth();
    await pollDeviceCode(deviceCode, controller.signal);
    flashSaved("Signed in");
  } catch (error) {
    if (!controller.signal.aborted) showAuthError(error instanceof Error ? error.message : String(error));
  } finally {
    if (deviceLogin === controller) deviceLogin = undefined;
    deviceCode = undefined;
    el("device").hidden = true;
    button.disabled = false;
    await renderAuth();
  }
}

function setupAccount(): void {
  el("sign-in").addEventListener("click", () => void startSignIn());
  el("cancel-sign-in").addEventListener("click", () => deviceLogin?.abort());
  el("open-verification").addEventListener("click", () => {
    if (deviceCode) void chrome.tabs.create({ url: deviceCode.verificationUrl });
  });
  el("copy-code").addEventListener("click", async () => {
    if (!deviceCode) return;
    await navigator.clipboard.writeText(deviceCode.userCode);
    flashSaved("Code copied");
  });
  el("sign-out").addEventListener("click", async () => {
    await logout();
    await renderAuth();
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.auth) void renderAuth();
  });
}

// ---------------------------------------------------------------------------------------------
// Translation

function option(value: string, label = value): HTMLOptionElement {
  const o = document.createElement("option");
  o.value = value;
  o.textContent = label;
  return o;
}

function renderModels(): void {
  const select = el<HTMLSelectElement>("model-select");
  select.replaceChildren();
  const slugs = models.map((m) => m.slug);
  const known = slugs.includes(settings.model);
  for (const slug of slugs) select.append(option(slug));
  if (!known && !slugs.length) select.append(option(settings.model));
  select.append(option(CUSTOM, "Other model…"));
  const custom = !known && slugs.length > 0;
  select.value = custom ? CUSTOM : settings.model;
  el("model-custom-field").hidden = !custom;
  el<HTMLInputElement>("model-custom").value = settings.model;
  renderEfforts();
}

function renderEfforts(): void {
  const select = el<HTMLSelectElement>("effort");
  const info = models.find((m) => m.slug === settings.model);
  const efforts = info?.efforts.length ? [...info.efforts] : [...EFFORTS];
  if (!efforts.includes(settings.effort)) efforts.push(settings.effort);
  select.replaceChildren(...efforts.map((e) => option(e, e === info?.defaultEffort ? `${e} (model default)` : e)));
  select.value = settings.effort;
}

function setupTranslation(): void {
  const language = el<HTMLInputElement>("target-language");
  language.value = settings.targetLanguage;
  const saveLanguage = debounce(() => {
    const value = language.value.trim();
    if (value && value !== settings.targetLanguage) void save({ targetLanguage: value });
  }, 600);
  language.addEventListener("input", saveLanguage);
  language.addEventListener("change", saveLanguage);

  el<HTMLSelectElement>("model-select").addEventListener("change", (event) => {
    const value = (event.target as HTMLSelectElement).value;
    if (value === CUSTOM) {
      el("model-custom-field").hidden = false;
      el<HTMLInputElement>("model-custom").focus();
      return;
    }
    el("model-custom-field").hidden = true;
    void save({ model: value }).then(renderEfforts);
  });
  const custom = el<HTMLInputElement>("model-custom");
  custom.addEventListener("change", () => {
    const value = custom.value.trim();
    if (value && value !== settings.model) void save({ model: value }).then(renderEfforts);
  });

  el<HTMLSelectElement>("effort").addEventListener("change", (event) => {
    void save({ effort: (event.target as HTMLSelectElement).value as Settings["effort"] });
  });

  const glossary = el<HTMLTextAreaElement>("glossary");
  glossary.value = settings.glossary;
  glossary.addEventListener("input", debounce(() => {
    if (glossary.value !== settings.glossary) void save({ glossary: glossary.value });
  }, 600));

  renderModels();
  ask<ModelInfo[]>({ t: "models.list" }).then((list) => {
    if (Array.isArray(list) && list.length) {
      models = list;
      renderModels();
    }
  }).catch(() => { /* Not signed in yet; keep the current model. */ });
}

// ---------------------------------------------------------------------------------------------
// Switches

function setupSwitches(): void {
  const bind = (id: string, key: "enabled" | "translateDocs" | "translateComments" | "translateDiffs") => {
    const input = el<HTMLInputElement>(id);
    input.checked = settings[key];
    input.addEventListener("change", () => void save({ [key]: input.checked }));
  };
  bind("enabled", "enabled");
  bind("translate-docs", "translateDocs");
  bind("translate-comments", "translateComments");
  bind("translate-diffs", "translateDiffs");
}

// ---------------------------------------------------------------------------------------------
// Sites

async function renderHosts(): Promise<void> {
  const list = el("host-list");
  const hosts = (await ask<string[]>({ t: "hosts.list" }).catch(() => undefined)) ?? (await listHosts());
  const items = [hostItem("https://github.com")];
  for (const origin of hosts) items.push(hostItem(origin, true));
  list.replaceChildren(...items);
}

function hostItem(origin: string, removable = false): HTMLLIElement {
  const li = document.createElement("li");
  const name = document.createElement("span");
  name.textContent = origin;
  li.append(name);
  if (!removable) {
    const note = document.createElement("span");
    note.className = "muted";
    note.textContent = "Always on";
    li.append(note);
    return li;
  }
  const remove = document.createElement("button");
  remove.textContent = "Remove";
  remove.addEventListener("click", async () => {
    showHostError(undefined);
    try {
      await ask({ t: "hosts.remove", origin });
    } catch (error) {
      showHostError(error instanceof Error ? error.message : String(error));
    }
    await renderHosts();
  });
  li.append(remove);
  return li;
}

function showHostError(message: string | undefined): void {
  const error = el("host-error");
  error.textContent = message ?? "";
  error.hidden = !message;
}

function setupSites(): void {
  el<HTMLFormElement>("add-host").addEventListener("submit", (event) => {
    event.preventDefault();
    showHostError(undefined);
    const input = el<HTMLInputElement>("host-input");
    const origin = normalizeOrigin(input.value);
    if (!origin) return showHostError("Enter an https site, for example github.example.com.");
    if (isBuiltInOrigin(origin)) return showHostError(`${origin} is already supported.`);
    // Request the permission first, while the click still counts as a user gesture.
    chrome.permissions.request({ origins: [`${origin}/*`] }).then(async (granted) => {
      if (!granted) return showHostError(`Permission for ${origin} was not granted.`);
      const hosts = await ask<string[]>({ t: "hosts.add", origin });
      if (hosts === undefined) await addHost(origin);
      input.value = "";
      await renderHosts();
      flashSaved(`Added ${origin}`);
    }).catch((error) => showHostError(error instanceof Error ? error.message : String(error)));
  });
  void renderHosts();
}

// ---------------------------------------------------------------------------------------------
// Cache

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

async function renderCache(): Promise<void> {
  const stats = await ask<{ entries: number; bytes: number }>({ t: "cache.stats" }).catch(() => undefined);
  el("cache-stats").textContent = stats && typeof stats.entries === "number"
    ? `${stats.entries} ${stats.entries === 1 ? "translation" : "translations"}, ${formatBytes(stats.bytes ?? 0)}`
    : "Not available";
}

function setupCache(): void {
  el("clear-cache").addEventListener("click", async () => {
    try {
      await ask({ t: "cache.clear" });
      flashSaved("Cache cleared");
    } finally {
      await renderCache();
    }
  });
  void renderCache();
}

// ---------------------------------------------------------------------------------------------

async function main(): Promise<void> {
  settings = await loadSettings();
  setupAccount();
  setupTranslation();
  setupSwitches();
  setupSites();
  setupCache();
  await renderAuth();
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "sync" && changes.settings) settings = { ...DEFAULT_SETTINGS, ...(changes.settings.newValue as Partial<Settings>) };
  });
}

void main();
