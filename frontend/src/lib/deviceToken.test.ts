import { beforeEach, describe, expect, it } from "vitest";

import { createTokenStore, type KeyValueStore } from "./deviceToken";
import { DEVICE_TOKEN_KEY } from "./session";

function memory(): KeyValueStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    get: async (k) => data.get(k) ?? null,
    set: async (k, v) => void data.set(k, v),
    delete: async (k) => void data.delete(k),
  };
}

beforeEach(() => localStorage.clear());

describe("токен телефона пожилого: localStorage + копия в IndexedDB (задача 2.7)", () => {
  it("сохраняет в оба хранилища", async () => {
    const backup = memory();
    const store = createTokenStore(backup);
    await store.save("tok-1");
    expect(localStorage.getItem(DEVICE_TOKEN_KEY)).toBe("tok-1");
    expect(backup.data.get(DEVICE_TOKEN_KEY)).toBe("tok-1");
    expect(store.read()).toBe("tok-1");
  });

  it("восстанавливает из копии, если localStorage очищен", async () => {
    const backup = memory();
    const store = createTokenStore(backup);
    await store.save("tok-2");
    localStorage.clear();
    expect(store.read()).toBeNull();
    expect(await store.restore()).toBe("tok-2");
    expect(localStorage.getItem(DEVICE_TOKEN_KEY)).toBe("tok-2");
  });

  it("стирает обе копии", async () => {
    const backup = memory();
    const store = createTokenStore(backup);
    await store.save("tok-3");
    await store.clear();
    expect(store.read()).toBeNull();
    expect(await store.restore()).toBeNull();
  });

  it("сбой IndexedDB не ломает работу с localStorage", async () => {
    const broken: KeyValueStore = {
      get: async () => {
        throw new Error("idb");
      },
      set: async () => {
        throw new Error("idb");
      },
      delete: async () => {
        throw new Error("idb");
      },
    };
    const store = createTokenStore(broken);
    await store.save("tok-4");
    expect(await store.restore()).toBe("tok-4");
    await store.clear();
    expect(await store.restore()).toBeNull();
  });

  it("пустая строка — не токен", async () => {
    const backup = memory();
    backup.data.set(DEVICE_TOKEN_KEY, "  ");
    localStorage.setItem(DEVICE_TOKEN_KEY, "");
    expect(await createTokenStore(backup).restore()).toBeNull();
  });
});
