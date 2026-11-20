import { authStatus } from "../shared/auth.ts";
import { addHost, isBuiltInOrigin, listHosts } from "../background/hosts.ts";
import type { RuntimeRequest } from "../shared/messages.ts";
import { loadSettings, saveSettings } from "../shared/settings.ts";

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

function showError(message: string | undefined): void {
  const error = el("site-error");
  error.textContent = message ?? "";
  error.hidden = !message;
}

async function activeTab(): Promise<chrome.tabs.Tab | undefined> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

function originOf(url: string | undefined): string | undefined {
  try {
    const parsed = new URL(url ?? "");
    return parsed.protocol === "https:" ? parsed.origin : undefined;
  } catch {
    return undefined;
  }
}

async function renderSite(tab: chrome.tabs.Tab | undefined): Promise<void> {
  const site = el("site");
  const enable = el<HTMLButtonElement>("enable-site");
  const toggle = el<HTMLButtonElement>("toggle");
  const origin = originOf(tab?.url);
  enable.hidden = true;
  toggle.hidden = true;
  if (!origin) {
    site.textContent = "Open a GitHub page to translate it.";
    return;
  }
  const host = new URL(origin).host;
  const hosts = await listHosts();
  if (origin === "https://github.com" || hosts.includes(origin)) {
    site.textContent = `Active on ${host}.`;
    toggle.hidden = false;
    return;
  }
  if (isBuiltInOrigin(origin)) {
    site.textContent = "Open a GitHub page to translate it.";
    return;
  }
  site.textContent = `Not active on ${host}. Turn it on if this is a GitHub Enterprise site.`;
  enable.textContent = `Enable on ${host}`;
  enable.hidden = false;
  enable.onclick = () => {
    showError(undefined);
    // Ask first, while the click still counts as a user gesture. The service worker also adds the
    // host when the permission is granted, in case this popup closes during the prompt.
    chrome.permissions.request({ origins: [`${origin}/*`] }).then(async (granted) => {
      if (!granted) return showError(`Permission for ${host} was not granted.`);
      const result = await ask<string[]>({ t: "hosts.add", origin });
      if (result === undefined) await addHost(origin);
      await renderSite(tab);
    }).catch((error) => showError(error instanceof Error ? error.message : String(error)));
  };
}

async function main(): Promise<void> {
  const settings = await loadSettings();
  const enabled = el<HTMLInputElement>("enabled");
  enabled.checked = settings.enabled;
  enabled.addEventListener("change", () => void saveSettings({ enabled: enabled.checked }));

  el("model").textContent = `${settings.model} · ${settings.effort} effort · ${settings.targetLanguage}`;

  const status = await authStatus();
  el("account").textContent = status.loggedIn
    ? status.source === "dev"
      ? `Local test token${status.email ? ` (${status.email})` : ""}`
      : `Signed in${status.email ? ` as ${status.email}` : ""}`
    : "Not signed in. Open settings to sign in with ChatGPT.";

  const tab = await activeTab();
  await renderSite(tab);
  el("toggle").addEventListener("click", async () => {
    if (tab?.id === undefined) return;
    try {
      await chrome.tabs.sendMessage(tab.id, { t: "toggle" });
    } catch {
      showError("Reload the page to start the translator on it.");
    }
  });
  el("settings").addEventListener("click", () => void chrome.runtime.openOptionsPage());
}

void main();
