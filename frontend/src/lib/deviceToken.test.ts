import { beforeEach, describe, expect, it, vi } from "vitest";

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

  it("использует восстановленный токен для запросов, когда localStorage недоступен", async () => {
    const backup = memory();
    backup.data.set(DEVICE_TOKEN_KEY, "backup-token");
    const store = createTokenStore(backup, () => null);
    expect(await store.restore()).toBe("backup-token");
    expect(store.read()).toBe("backup-token");
    await store.clear("backup-token");
    expect(store.read()).toBeNull();
    expect(await store.restore()).toBeNull();
  });

  it("запоздалый 401 в другой вкладке не удаляет токен повторной привязки", async () => {
    const backup = memory();
    const firstTab = createTokenStore(backup);
    const secondTab = createTokenStore(backup);
    await firstTab.save("old");
    await Promise.all([secondTab.save("new"), firstTab.clear("old")]);
    expect(firstTab.read()).toBe("new");
    expect(backup.data.get(DEVICE_TOKEN_KEY)).toBe("new");
  });

  it("восстановление во второй вкладке ждёт завершения удаления резервной копии", async () => {
    const backup = memory();
    const firstTab = createTokenStore(backup);
    const secondTab = createTokenStore(backup);
    await firstTab.save("revoked");
    let completeDelete!: () => void;
    vi.spyOn(backup, "delete").mockImplementation(() => new Promise((resolve) => {
      completeDelete = () => {
        backup.data.delete(DEVICE_TOKEN_KEY);
        resolve();
      };
    }));
    const clearing = firstTab.clear("revoked");
    await vi.waitFor(() => expect(backup.delete).toHaveBeenCalled());
    const restoring = secondTab.restore();
    completeDelete();
    await clearing;
    expect(await restoring).toBeNull();
    expect(localStorage.getItem(DEVICE_TOKEN_KEY)).toBeNull();
  });

  it("не восстанавливает отозванный токен после сбоя записи в IndexedDB", async () => {
    const backup = memory();
    await createTokenStore(backup).save("old");
    vi.spyOn(backup, "delete").mockRejectedValueOnce(new Error("idb"));
    await createTokenStore(backup).clear("old");
    expect(backup.data.get(DEVICE_TOKEN_KEY)).toBe("old");
    expect(await createTokenStore(backup).restore()).toBeNull();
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
