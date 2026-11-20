/** Messages on the "translate" port between content scripts and the service worker. */

export type TranslateItem =
  | { id: string; kind: "html" | "md"; text: string }
  | { id: string; kind: "pair"; old: string; new: string };

export interface TranslateRequest {
  t: "translate";
  items: TranslateItem[];
  /** Short description of where the text comes from, for example a file path. */
  context: string;
  /** Skip the cache and translate again. */
  fresh?: boolean;
}

export type ErrorCode = "auth" | "rate_limit" | "network" | "api";

export type TranslateEvent =
  | { t: "result"; id: string; text?: string; old?: string; new?: string }
  | { t: "error"; ids: string[]; code: ErrorCode; message: string };

/** One-shot runtime messages from extension pages. */
export type RuntimeRequest =
  | { t: "auth.status" }
  | { t: "auth.logout" }
  | { t: "models.list" }
  | { t: "cache.stats" }
  | { t: "cache.clear" }
  | { t: "hosts.list" }
  | { t: "hosts.add"; origin: string }
  | { t: "hosts.remove"; origin: string };

export interface AuthStatus {
  loggedIn: boolean;
  source?: "device" | "dev";
  email?: string;
  plan?: string;
  /** Access token expiry, epoch milliseconds. */
  expiresAt?: number;
}

export interface ModelInfo {
  slug: string;
  defaultEffort?: string;
  efforts: string[];
}
