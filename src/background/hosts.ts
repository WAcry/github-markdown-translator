// GitHub Enterprise hosts. github.com is declared in the manifest; other hosts are added by the
// user, who grants the optional host permission in the popup or the options page.

const STORAGE_KEY = "hosts";
const SCRIPT_PREFIX = "host:";
const BUILT_IN = new Set(["https://github.com", "https://chatgpt.com", "https://auth.openai.com"]);

/** Turns "github.example.com", "https://github.example.com/org/repo" and similar into an origin. */
export function normalizeOrigin(input: string): string | undefined {
  const text = input.trim();
  if (!text) return undefined;
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`);
    if (url.protocol !== "https:" || !url.hostname.includes(".")) return undefined;
    return url.origin;
  } catch {
    return undefined;
  }
}

export function isBuiltInOrigin(origin: string): boolean {
  return BUILT_IN.has(origin);
}

function pattern(origin: string): string {
  return `${origin}/*`;
}

function scriptId(origin: string): string {
  return SCRIPT_PREFIX + origin;
}

export async function listHosts(): Promise<string[]> {
  const { [STORAGE_KEY]: hosts } = await chrome.storage.local.get(STORAGE_KEY);
  return Array.isArray(hosts) ? hosts.filter((h): h is string => typeof h === "string") : [];
}

async function writeHosts(hosts: string[]): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_KEY]: [...new Set(hosts)].sort() });
}

async function register(origin: string): Promise<void> {
  const id = scriptId(origin);
  const existing = await chrome.scripting.getRegisteredContentScripts({ ids: [id] });
  if (existing.length) return;
  try {
    await chrome.scripting.registerContentScripts([{
      id,
      matches: [pattern(origin)],
      js: ["content.js"],
      css: ["content.css"],
      runAt: "document_idle",
      persistAcrossSessions: true,
    }]);
  } catch (error) {
    // Another extension context registered the same host at the same time.
    if (!/duplicate/i.test(String(error))) throw error;
  }
}

/** Runs the content script in tabs that were already open before the host was added. */
async function injectIntoOpenTabs(origin: string): Promise<void> {
  const tabs = await chrome.tabs.query({ url: pattern(origin) });
  await Promise.allSettled(tabs.map(async (tab) => {
    if (tab.id === undefined) return;
    await chrome.scripting.insertCSS({ target: { tabId: tab.id }, files: ["content.css"] });
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["content.js"] });
  }));
}

/** Adds a host whose permission was already granted. Returns the updated list. */
export async function addHost(input: string): Promise<string[]> {
  const origin = normalizeOrigin(input);
  if (!origin) throw new Error(`Not a valid https site: ${input}`);
  if (isBuiltInOrigin(origin)) return listHosts();
  if (!(await chrome.permissions.contains({ origins: [pattern(origin)] }))) {
    throw new Error(`Permission for ${origin} was not granted.`);
  }
  const hosts = await listHosts();
  const isNew = !hosts.includes(origin);
  if (isNew) await writeHosts([...hosts, origin]);
  await register(origin);
  if (isNew) await injectIntoOpenTabs(origin);
  return listHosts();
}

export async function removeHost(input: string): Promise<string[]> {
  const origin = normalizeOrigin(input) ?? input;
  await writeHosts((await listHosts()).filter((h) => h !== origin));
  await chrome.scripting.unregisterContentScripts({ ids: [scriptId(origin)] }).catch(() => {});
  await chrome.permissions.remove({ origins: [pattern(origin)] }).catch(() => false);
  return listHosts();
}

/** Makes the registrations match the stored list and the granted permissions. */
export async function ensureRegistered(): Promise<void> {
  const hosts = await listHosts();
  const kept: string[] = [];
  for (const origin of hosts) {
    if (await chrome.permissions.contains({ origins: [pattern(origin)] })) {
      kept.push(origin);
      await register(origin);
    }
  }
  const registered = await chrome.scripting.getRegisteredContentScripts();
  const stale = registered.map((s) => s.id).filter((id) => id.startsWith(SCRIPT_PREFIX) && !kept.includes(id.slice(SCRIPT_PREFIX.length)));
  if (stale.length) await chrome.scripting.unregisterContentScripts({ ids: stale });
  if (kept.length !== hosts.length) await writeHosts(kept);
}

function originsOf(permissions: chrome.permissions.Permissions): string[] {
  return (permissions.origins ?? [])
    .map((p) => normalizeOrigin(p.replace(/\/\*$/, "")))
    .filter((o): o is string => Boolean(o) && !isBuiltInOrigin(o!));
}

/**
 * Call once at the top level of the service worker. Adds a host as soon as its permission is
 * granted (the popup can close while the permission prompt is open), and drops hosts whose
 * permission the user removed in the browser settings.
 */
export function initHosts(): void {
  chrome.permissions.onAdded.addListener((permissions) => {
    for (const origin of originsOf(permissions)) addHost(origin).catch((error) => console.warn("addHost failed", origin, error));
  });
  chrome.permissions.onRemoved.addListener(() => {
    ensureRegistered().catch((error) => console.warn("ensureRegistered failed", error));
  });
  ensureRegistered().catch((error) => console.warn("ensureRegistered failed", error));
}
