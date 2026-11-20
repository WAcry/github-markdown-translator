// ChatGPT sign-in for the Codex subscription backend.
//
// Ported from Codex: codex-rs/login/src/device_code_auth.rs (device code login),
// codex-rs/login/src/server.rs (code exchange) and codex-rs/login/src/auth/manager.rs (refresh).
// Works in the service worker and in extension pages. The device code polling must run in a
// page (the options page), because an idle MV3 service worker can be stopped.

import type { AuthStatus } from "./messages.ts";

export const ISSUER = "https://auth.openai.com";
export const CLIENT_ID = "app_EMoamEEZ73f0CkXaXp7hrann";
export const VERIFICATION_URL = `${ISSUER}/codex/device`;

const STORAGE_KEY = "auth";
const REFRESH_WINDOW_MS = 5 * 60_000;
const DEVICE_LOGIN_TIMEOUT_MS = 15 * 60_000;

export interface StoredAuth {
  access_token: string;
  refresh_token?: string;
  id_token?: string;
  account_id: string;
  source: "device" | "dev";
  /** ISO timestamp of the last sign-in or refresh. */
  last_refresh?: string;
}

export interface Credentials {
  accessToken: string;
  accountId: string;
}

export class AuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AuthError";
  }
}

// ---------------------------------------------------------------------------------------------
// JWT helpers. Claims are only used for display and refresh timing.

type Claims = Record<string, any>;

export function jwtClaims(token: string | undefined): Claims | undefined {
  const part = token?.split(".")[1];
  if (!part) return undefined;
  try {
    const base64 = part.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(part.length / 4) * 4, "=");
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    const claims = JSON.parse(new TextDecoder().decode(bytes));
    return claims && typeof claims === "object" ? claims : undefined;
  } catch {
    return undefined;
  }
}

/** Expiry of a JWT in epoch milliseconds, if it has one. */
function expiresAt(token: string | undefined): number | undefined {
  const exp = jwtClaims(token)?.exp;
  return typeof exp === "number" && Number.isFinite(exp) ? exp * 1000 : undefined;
}

function authClaims(token: string | undefined): Claims {
  return jwtClaims(token)?.["https://api.openai.com/auth"] ?? {};
}

function emailOf(token: string | undefined): string | undefined {
  const claims = jwtClaims(token);
  const email = claims?.email ?? claims?.["https://api.openai.com/profile"]?.email;
  return typeof email === "string" ? email : undefined;
}

// ---------------------------------------------------------------------------------------------
// Storage

async function readStored(): Promise<StoredAuth | undefined> {
  const { [STORAGE_KEY]: auth } = (await chrome.storage.local.get(STORAGE_KEY)) as { [STORAGE_KEY]?: StoredAuth };
  return auth && typeof auth.access_token === "string" && typeof auth.account_id === "string" ? auth : undefined;
}

async function writeStored(auth: StoredAuth): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_KEY]: auth });
}

let devAuth: Promise<StoredAuth | undefined> | undefined;

/** A local test token from a gitignored dev-auth.json in the extension directory. Never refreshed. */
function readDevAuth(): Promise<StoredAuth | undefined> {
  devAuth ??= (async () => {
    try {
      const response = await fetch(chrome.runtime.getURL("dev-auth.json"));
      if (!response.ok) return undefined;
      const value = await response.json();
      if (typeof value?.access_token !== "string" || typeof value?.account_id !== "string") return undefined;
      return { access_token: value.access_token, account_id: value.account_id, source: "dev" as const };
    } catch {
      return undefined;
    }
  })();
  return devAuth;
}

async function currentAuth(): Promise<StoredAuth | undefined> {
  return (await readStored()) ?? (await readDevAuth());
}

// ---------------------------------------------------------------------------------------------
// Refresh

let lock: Promise<unknown> = Promise.resolve();

/** Runs refreshes one at a time inside this JavaScript context. */
function serialized<T>(action: () => Promise<T>): Promise<T> {
  const run = lock.then(action, action);
  lock = run.catch(() => undefined);
  return run;
}

async function postRefresh(auth: StoredAuth): Promise<StoredAuth> {
  let response: Response;
  try {
    response = await fetch(`${ISSUER}/oauth/token`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      credentials: "omit",
      body: JSON.stringify({ client_id: CLIENT_ID, grant_type: "refresh_token", refresh_token: auth.refresh_token }),
    });
  } catch {
    throw new Error("Could not reach the ChatGPT sign-in service to refresh the session.");
  }
  if (!response.ok) {
    // OAuth error bodies can contain credentials. Do not read or forward them.
    await response.body?.cancel().catch(() => {});
    if (response.status === 400 || response.status === 401 || response.status === 403) {
      // The refresh token expired, was revoked, or was already used. A new sign-in is required.
      const current = await readStored();
      if (current?.refresh_token === auth.refresh_token) await chrome.storage.local.remove(STORAGE_KEY);
      throw new AuthError("Your ChatGPT session ended. Sign in again in the extension settings.");
    }
    throw new Error(`ChatGPT session refresh failed (HTTP ${response.status}).`);
  }
  const result = await response.json().catch(() => undefined);
  if (typeof result?.access_token !== "string") throw new Error("ChatGPT session refresh returned an invalid response.");
  const next: StoredAuth = {
    ...auth,
    access_token: result.access_token,
    refresh_token: typeof result.refresh_token === "string" ? result.refresh_token : auth.refresh_token,
    id_token: typeof result.id_token === "string" ? result.id_token : auth.id_token,
    last_refresh: new Date().toISOString(),
  };
  // Do not overwrite a sign-in or sign-out that happened while the request was in flight.
  const current = await readStored();
  if (current?.refresh_token !== auth.refresh_token) {
    if (current) return current;
    throw new AuthError("You signed out while the session was refreshing.");
  }
  await writeStored(next);
  return next;
}

/** Refreshes the stored session unless another caller already replaced the given access token. */
function refreshStored(rejectedAccessToken: string): Promise<StoredAuth> {
  return serialized(async () => {
    const current = await readStored();
    if (!current) throw new AuthError("Not signed in. Sign in with ChatGPT in the extension settings.");
    if (current.access_token !== rejectedAccessToken) return current;
    if (!current.refresh_token) throw new AuthError("The ChatGPT session cannot be refreshed. Sign in again.");
    return postRefresh(current);
  });
}

function needsRefresh(auth: StoredAuth): boolean {
  const exp = expiresAt(auth.access_token);
  return exp !== undefined && exp <= Date.now() + REFRESH_WINDOW_MS;
}

export async function getCredentials(): Promise<Credentials> {
  let auth = await currentAuth();
  if (!auth) throw new AuthError("Not signed in. Sign in with ChatGPT in the extension settings.");
  if (needsRefresh(auth)) {
    if (auth.source === "dev" || !auth.refresh_token) {
      const exp = expiresAt(auth.access_token);
      if (exp !== undefined && exp <= Date.now()) {
        throw new AuthError(auth.source === "dev"
          ? "The local test token expired. Sign in with ChatGPT in the extension settings."
          : "The ChatGPT session expired. Sign in again.");
      }
    } else {
      auth = await refreshStored(auth.access_token);
    }
  }
  return { accessToken: auth.access_token, accountId: auth.account_id };
}

/**
 * Call after an HTTP 401 from the model API. Refreshes once if the stored session still holds
 * the rejected token. Returns true when retrying the request makes sense.
 */
export async function recoverUnauthorized(rejectedAccessToken: string): Promise<boolean> {
  const stored = await readStored();
  if (!stored) return false; // A local test token cannot be refreshed.
  if (stored.access_token !== rejectedAccessToken) return true;
  if (!stored.refresh_token) return false;
  try {
    await refreshStored(rejectedAccessToken);
    return true;
  } catch (error) {
    if (error instanceof AuthError) return false;
    throw error;
  }
}

export async function authStatus(): Promise<AuthStatus> {
  const auth = await currentAuth();
  if (!auth) return { loggedIn: false };
  const exp = expiresAt(auth.access_token);
  const usable = auth.source === "device" ? Boolean(auth.refresh_token) || exp === undefined || exp > Date.now() : exp === undefined || exp > Date.now();
  const plan = authClaims(auth.id_token).chatgpt_plan_type ?? authClaims(auth.access_token).chatgpt_plan_type;
  return {
    loggedIn: usable,
    source: auth.source,
    email: emailOf(auth.id_token) ?? emailOf(auth.access_token),
    plan: typeof plan === "string" ? plan : undefined,
    expiresAt: exp,
  };
}

export async function logout(): Promise<void> {
  await serialized(() => chrome.storage.local.remove(STORAGE_KEY));
}

// ---------------------------------------------------------------------------------------------
// Device code sign-in

export interface DeviceCode {
  deviceAuthId: string;
  userCode: string;
  /** Polling interval in seconds. */
  interval: number;
  verificationUrl: string;
  /** Epoch milliseconds after which polling stops. */
  expiresAt: number;
}

async function postJson(url: string, body: unknown): Promise<Response> {
  try {
    return await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      credentials: "omit",
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error("Could not reach the ChatGPT sign-in service.");
  }
}

/** Step 1: ask for a one-time code that the user enters on the verification page. */
export async function requestDeviceCode(): Promise<DeviceCode> {
  const response = await postJson(`${ISSUER}/api/accounts/deviceauth/usercode`, { client_id: CLIENT_ID });
  if (response.status === 404) throw new Error("Device code sign-in is not available for this account service.");
  if (!response.ok) throw new Error(`Could not start sign-in (HTTP ${response.status}).`);
  const value = await response.json();
  const userCode = value?.user_code ?? value?.usercode;
  if (typeof value?.device_auth_id !== "string" || typeof userCode !== "string") {
    throw new Error("The sign-in service returned an invalid response.");
  }
  const interval = Number.parseInt(String(value.interval ?? ""), 10);
  return {
    deviceAuthId: value.device_auth_id,
    userCode,
    interval: Number.isFinite(interval) && interval > 0 ? interval : 5,
    verificationUrl: VERIFICATION_URL,
    expiresAt: Date.now() + DEVICE_LOGIN_TIMEOUT_MS,
  };
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal!.reason);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Step 2: wait until the user enters the code, then exchange it for tokens and save them. */
export async function pollDeviceCode(code: DeviceCode, signal?: AbortSignal): Promise<AuthStatus> {
  let issued: { authorization_code: string; code_verifier: string };
  for (;;) {
    signal?.throwIfAborted();
    const response = await postJson(`${ISSUER}/api/accounts/deviceauth/token`, {
      device_auth_id: code.deviceAuthId,
      user_code: code.userCode,
    });
    if (response.ok) {
      const value = await response.json();
      if (typeof value?.authorization_code !== "string" || typeof value?.code_verifier !== "string") {
        throw new Error("The sign-in service returned an invalid response.");
      }
      issued = value;
      break;
    }
    await response.body?.cancel().catch(() => {});
    if (response.status !== 403 && response.status !== 404) throw new Error(`Sign-in failed (HTTP ${response.status}).`);
    if (Date.now() >= code.expiresAt) throw new Error("The sign-in code expired after 15 minutes. Start again.");
    await sleep(Math.min(code.interval * 1000, Math.max(0, code.expiresAt - Date.now())), signal);
  }

  const form = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: CLIENT_ID,
    code: issued.authorization_code,
    redirect_uri: `${ISSUER}/deviceauth/callback`,
    code_verifier: issued.code_verifier,
  });
  let response: Response;
  try {
    response = await fetch(`${ISSUER}/oauth/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      credentials: "omit",
      body: form.toString(),
    });
  } catch {
    throw new Error("Could not reach the ChatGPT sign-in service.");
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`Sign-in failed while exchanging the code (HTTP ${response.status}).`);
  }
  const tokens = await response.json();
  if (typeof tokens?.access_token !== "string" || typeof tokens?.id_token !== "string") {
    throw new Error("The sign-in service returned invalid tokens.");
  }
  const accountId = authClaims(tokens.id_token).chatgpt_account_id;
  if (typeof accountId !== "string" || !accountId) {
    throw new Error("The ChatGPT account has no workspace ID. Codex sign-in is not available for it.");
  }
  await serialized(() => writeStored({
    access_token: tokens.access_token,
    refresh_token: typeof tokens.refresh_token === "string" ? tokens.refresh_token : undefined,
    id_token: tokens.id_token,
    account_id: accountId,
    source: "device",
    last_refresh: new Date().toISOString(),
  }));
  return authStatus();
}
