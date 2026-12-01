/**
 * Токен телефона пожилого (ТЗ 4.3, 5.2): основная копия — localStorage, запасная — IndexedDB
 * (iOS может очистить localStorage у сайта, а копия в IndexedDB часто переживает это). При открытии
 * приложения токен восстанавливается из запасной копии.
 */
import { CLEARED_DEVICE_TOKEN as CLEARED, DEVICE_TOKEN_KEY } from "./session";

export interface KeyValueStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}

const DB_NAME = "es";
const STORE = "kv";

function idbRequest<T>(run: (store: IDBObjectStore) => IDBRequest<T>, mode: IDBTransactionMode): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(DB_NAME, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      try {
        const transaction = db.transaction(STORE, mode);
        const request = run(transaction.objectStore(STORE));
        transaction.oncomplete = () => {
          db.close();
          resolve(request.result);
        };
        transaction.onabort = () => {
          db.close();
          reject(transaction.error ?? request.error);
        };
      } catch (error) {
        db.close();
        reject(error);
      }
    };
  });
}

export const indexedDbStore: KeyValueStore = {
  async get(key) {
    if (typeof indexedDB === "undefined") return null;
    const value = await idbRequest((s) => s.get(key), "readonly");
    return typeof value === "string" ? value : null;
  },
  async set(key, value) {
    if (typeof indexedDB === "undefined") return;
    await idbRequest((s) => s.put(value, key), "readwrite");
  },
  async delete(key) {
    if (typeof indexedDB === "undefined") return;
    await idbRequest((s) => s.delete(key), "readwrite");
  },
};

function local(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

const isToken = (value: unknown): value is string =>
  typeof value === "string" && value !== CLEARED && value.trim().length > 0;

let pendingWrite = Promise.resolve();

async function withTokenLock<T>(operation: () => Promise<T>): Promise<T> {
  // Web Locks защищает обе копии при одновременной работе вкладок одного сайта.
  if (navigator.locks) return await navigator.locks.request(DEVICE_TOKEN_KEY, operation);
  const result = pendingWrite.then(operation);
  pendingWrite = result.then(() => undefined, () => undefined);
  return result;
}

export function createTokenStore(backup: KeyValueStore = indexedDbStore, storage: () => Storage | null = local) {
  const listeners = new Set<() => void>();
  let fallback: string | null | undefined;
  let session: Readonly<{ token: string | null; version: number }> = { token: null, version: 0 };

  function readLocal(): string | null {
    if (fallback !== undefined) return fallback;
    try {
      return storage()?.getItem(DEVICE_TOKEN_KEY) ?? null;
    } catch {
      return null;
    }
  }

  function writeLocal(value: string | null) {
    fallback = value;
    try {
      const target = storage();
      if (!target) return;
      if (value === null) target.removeItem(DEVICE_TOKEN_KEY);
      else target.setItem(DEVICE_TOKEN_KEY, value);
      fallback = undefined;
    } catch {
      // При недоступном localStorage запросы используют копию в памяти.
    }
  }

  function read() {
    const value = readLocal();
    return isToken(value) ? value : null;
  }

  function publish() {
    for (const listener of listeners) listener();
  }

  function storageChanged(event: StorageEvent) {
    if ((event.key === DEVICE_TOKEN_KEY || event.key === null) && event.storageArea === storage()) {
      fallback = undefined;
      publish();
    }
  }

  const readBackup = () => backup.get(DEVICE_TOKEN_KEY).catch(() => null);
  return {
    read,
    session() {
      const token = read();
      if (token !== session.token) session = { token, version: session.version + 1 };
      return session;
    },
    subscribe(listener: () => void) {
      if (listeners.size === 0) window.addEventListener("storage", storageChanged);
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) window.removeEventListener("storage", storageChanged);
      };
    },
    save(token: string): Promise<void> {
      return withTokenLock(async () => {
        await backup.set(DEVICE_TOKEN_KEY, token).catch(() => undefined);
        writeLocal(token);
        publish();
      });
    },
    restore(): Promise<string | null> {
      return withTokenLock(async () => {
        const current = readLocal();
        if (isToken(current)) return current;
        if (current === CLEARED) return null;
        const copy = await readBackup();
        const latest = readLocal();
        if (isToken(latest)) return latest;
        if (latest === CLEARED || !isToken(copy)) return null;
        writeLocal(copy);
        publish();
        return copy;
      });
    },
    clear(expected?: string): Promise<void> {
      return withTokenLock(async () => {
        const current = readLocal();
        if (expected !== undefined) {
          if (current === CLEARED || (isToken(current) && current !== expected)) return;
          if (!isToken(current) || fallback !== undefined) {
            const copy = await readBackup();
            if (copy && copy !== expected) return;
          }
        }
        writeLocal(CLEARED);
        publish();
        try {
          await backup.delete(DEVICE_TOKEN_KEY);
          writeLocal(null);
        } catch {
          // Метка не даст восстановить отозванную копию, если IndexedDB временно недоступна.
        }
      });
    },
  };
}

export const deviceToken = createTokenStore();
