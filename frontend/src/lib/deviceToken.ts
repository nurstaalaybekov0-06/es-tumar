/**
 * Токен телефона пожилого (ТЗ 4.3, 5.2): основная копия — localStorage, запасная — IndexedDB
 * (iOS может очистить localStorage у сайта, а копия в IndexedDB часто переживает это). При открытии
 * приложения токен восстанавливается из запасной копии.
 */
import { DEVICE_TOKEN_KEY } from "./session";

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
      const request = run(db.transaction(STORE, mode).objectStore(STORE));
      request.onsuccess = () => {
        resolve(request.result);
        db.close();
      };
      request.onerror = () => {
        reject(request.error);
        db.close();
      };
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

const isToken = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;

export function createTokenStore(backup: KeyValueStore = indexedDbStore, storage: () => Storage | null = local) {
  return {
    /** Синхронно — для заголовка запроса и проверок до рендера. */
    read(): string | null {
      try {
        const value = storage()?.getItem(DEVICE_TOKEN_KEY);
        return isToken(value) ? value : null;
      } catch {
        return null;
      }
    },
    async save(token: string): Promise<void> {
      try {
        storage()?.setItem(DEVICE_TOKEN_KEY, token);
      } catch {
        // приватный режим — останется копия в IndexedDB
      }
      await backup.set(DEVICE_TOKEN_KEY, token).catch(() => undefined);
    },
    /** Токен из localStorage, иначе из запасной копии (и вернуть его в localStorage). */
    async restore(): Promise<string | null> {
      const current = this.read();
      if (current) return current;
      const copy = await backup.get(DEVICE_TOKEN_KEY).catch(() => null);
      if (!isToken(copy)) return null;
      try {
        storage()?.setItem(DEVICE_TOKEN_KEY, copy);
      } catch {
        // без localStorage работаем с копией
      }
      return copy;
    },
    async clear(): Promise<void> {
      try {
        storage()?.removeItem(DEVICE_TOKEN_KEY);
      } catch {
        // нечего удалять
      }
      await backup.delete(DEVICE_TOKEN_KEY).catch(() => undefined);
    },
  };
}

export const deviceToken = createTokenStore();
