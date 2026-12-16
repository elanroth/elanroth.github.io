// Remembers an unlocked device: a NON-extractable CryptoKey in IndexedDB, with the
// keyId of the vault it opens. Script on this origin can use the key but can never
// read its bytes. Every failure here is quiet: unlock still works, it just isn't kept.

import { PRIVATE_DEVICE_FLAG } from "./entry";

const DB_NAME = "elan-private";
const STORE = "keys";
const RECORD = "device";

export type StoredKey = { key: CryptoKey; keyId: string };

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") return reject(new Error("no IndexedDB"));
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error("IndexedDB blocked"));
  });
}

async function run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const req = fn(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(req.result as T);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

export async function loadDeviceKey(): Promise<StoredKey | null> {
  try {
    const rec = await run<unknown>("readonly", (s) => s.get(RECORD));
    if (rec && typeof rec === "object" && "key" in rec && "keyId" in rec) {
      const { key, keyId } = rec as StoredKey;
      if (key instanceof CryptoKey && typeof keyId === "string") return { key, keyId };
    }
  } catch {
    /* unavailable */
  }
  return null;
}

/** Returns true if the key was stored. */
export async function saveDeviceKey(rec: StoredKey): Promise<boolean> {
  let ok = false;
  try {
    await run("readwrite", (s) => s.put(rec, RECORD));
    ok = true;
  } catch {
    /* unavailable: unlocked for this page only */
  }
  if (ok) setFlag(true);
  return ok;
}

export async function forgetDevice(): Promise<void> {
  setFlag(false);
  try {
    await run("readwrite", (s) => s.delete(RECORD));
  } catch {
    /* nothing stored */
  }
}

function setFlag(on: boolean) {
  try {
    if (on) window.localStorage.setItem(PRIVATE_DEVICE_FLAG, "1");
    else window.localStorage.removeItem(PRIVATE_DEVICE_FLAG);
  } catch {
    /* storage blocked */
  }
}
