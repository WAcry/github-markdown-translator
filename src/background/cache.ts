/** Translation cache in IndexedDB, keyed by a hash of the source text and settings. */

const DB = "mdt", STORE = "translations", MAX_ENTRIES = 60_000;

export interface CachedValue { text?: string; old?: string; new?: string }
interface Row { key: string; value: CachedValue; size: number; at: number }

let dbPromise: Promise<IDBDatabase> | null = null;

function db(): Promise<IDBDatabase> {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: "key" }).createIndex("at", "at");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function done<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
}

export async function cacheGet(key: string): Promise<CachedValue | undefined> {
  const store = (await db()).transaction(STORE, "readwrite").objectStore(STORE);
  const row = (await done(store.get(key))) as Row | undefined;
  if (!row) return undefined;
  // Refresh the access time at most once a day to keep reads cheap.
  if (Date.now() - row.at > 86_400_000) store.put({ ...row, at: Date.now() });
  return row.value;
}

// Prune on the first write of each service worker lifetime, then every 500 writes.
let writes = 0;
export async function cachePut(key: string, value: CachedValue): Promise<void> {
  const size = JSON.stringify(value).length * 2 + key.length;
  await done((await db()).transaction(STORE, "readwrite").objectStore(STORE).put({ key, value, size, at: Date.now() } satisfies Row));
  if (writes++ % 500 === 0) void prune();
}

async function prune(): Promise<void> {
  const store = (await db()).transaction(STORE, "readwrite").objectStore(STORE);
  const count = await done(store.count());
  if (count <= MAX_ENTRIES) return;
  let remove = count - Math.floor(MAX_ENTRIES * 0.9);
  const cursorReq = store.index("at").openCursor();
  cursorReq.onsuccess = () => {
    const cursor = cursorReq.result;
    if (!cursor || remove-- <= 0) return;
    cursor.delete();
    cursor.continue();
  };
}

export async function cacheStats(): Promise<{ entries: number; bytes: number }> {
  const store = (await db()).transaction(STORE, "readonly").objectStore(STORE);
  let entries = 0, bytes = 0;
  await new Promise<void>((resolve, reject) => {
    const req = store.openCursor();
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) return resolve();
      entries++; bytes += (cursor.value as Row).size;
      cursor.continue();
    };
    req.onerror = () => reject(req.error);
  });
  return { entries, bytes };
}

export async function cacheClear(): Promise<void> {
  await done((await db()).transaction(STORE, "readwrite").objectStore(STORE).clear());
}
