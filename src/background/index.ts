import { authStatus, logout } from "../shared/auth.ts";
import type { RuntimeRequest, TranslateEvent, TranslateRequest } from "../shared/messages.ts";
import { cacheClear, cacheStats } from "./cache.ts";
import { addHost, initHosts, listHosts, removeHost } from "./hosts.ts";
import { detach, listModels, translate, type Listener } from "./translator.ts";

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "translate") return;
  const listeners = new Set<Listener>();
  let open = true;
  const send = (event: TranslateEvent) => { if (open) port.postMessage(event); };
  port.onMessage.addListener((msg: TranslateRequest) => {
    if (msg.t !== "translate") return;
    const items = msg.items.map((item) => {
      const listener: Listener = {
        result: (v) => { listeners.delete(listener); send({ t: "result", id: item.id, ...v }); },
        error: (e) => { listeners.delete(listener); send({ t: "error", ids: [item.id], code: e.code, message: e.message }); },
      };
      listeners.add(listener);
      return { item, listener };
    });
    void translate(items, msg.context, !!msg.fresh).catch((e) => {
      for (const { item, listener } of items) { listeners.delete(listener); send({ t: "error", ids: [item.id], code: "api", message: String(e?.message ?? e) }); }
    });
  });
  port.onDisconnect.addListener(() => {
    open = false;
    for (const l of listeners) { l.closed = true; detach(l); }
    listeners.clear();
  });
});

async function handle(msg: RuntimeRequest | { t: "options.open" }): Promise<unknown> {
  switch (msg.t) {
    case "auth.status": return authStatus();
    case "auth.logout": return logout();
    case "models.list": return listModels();
    case "cache.stats": return cacheStats();
    case "cache.clear": return cacheClear();
    case "hosts.list": return listHosts();
    case "hosts.add": return addHost(msg.origin);
    case "hosts.remove": return removeHost(msg.origin);
    case "options.open": return chrome.runtime.openOptionsPage();
  }
}

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  handle(msg).then((value) => reply({ ok: true, value }), (e) => reply({ ok: false, error: String(e?.message ?? e) }));
  return true;
});

chrome.commands.onCommand.addListener(async (command) => {
  if (command !== "toggle-translations") return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id !== undefined) chrome.tabs.sendMessage(tab.id, { t: "toggle" }).catch(() => {});
});

void initHosts();
