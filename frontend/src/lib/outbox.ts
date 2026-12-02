/** Очередь телефона (ТЗ 5.4, 10.6). Запросы привязаны к токену, действовавшему в момент действия. */
import { api, type Schemas } from "@/api/client";

import { deviceToken } from "./deviceToken";

type GameBody = Schemas["SequenceAttempt"] | Schemas["PairsAttempt"] | Schemas["TrailAttempt"] | Schemas["RecallAttempt"] | Schemas["OrientationAttempt"];

export type OutboxRequest =
  | { kind: "confirm"; eventId: string; body: Schemas["ConfirmIn"] }
  | { kind: "game"; body: GameBody }
  | { kind: "finishSession"; sessionId: string; body: Schemas["SessionFinish"] }
  | { kind: "heartbeat"; body: Schemas["HeartbeatIn"] }
  | { kind: "sos"; body: Schemas["SosIn"] }
  | { kind: "fall"; body: Schemas["FallIn"] }
  | { kind: "checkin"; body: Schemas["CheckinIn"] };

interface OutboxEntry {
  id: number;
  scope: string;
  request: OutboxRequest;
}

export interface OutboxStore {
  add(scope: string, request: OutboxRequest): Promise<number>;
  list(scope: string): Promise<OutboxEntry[]>;
  remove(id: number): Promise<void>;
}

export type SendResult = "sent" | "retry" | "drop";
export type Sender = (request: OutboxRequest, token: string) => Promise<SendResult>;

const RETRY_STATUSES = new Set([408, 425, 429]);
const FLUSH_INTERVAL_MS = 60_000;
const REQUEST_TIMEOUT_MS = 15_000;
const DB_NAME = "es-outbox";
const STORE = "requests";

export function resultFor(status: number): SendResult {
  if (status >= 200 && status < 300) return "sent";
  return status === 0 || status >= 500 || RETRY_STATUSES.has(status) ? "retry" : "drop";
}

const apiSender: Sender = async (request, token) => {
  const options = {
    headers: { "X-Device-Token": token },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  };
  switch (request.kind) {
    case "confirm":
      return resultFor((await api.POST("/api/device/reminder-events/{event_id}/confirm", {
        ...options,
        params: { path: { event_id: request.eventId } },
        body: request.body,
      })).response.status);
    case "game":
      return resultFor((await api.POST("/api/device/games", { ...options, body: request.body })).response.status);
    case "finishSession":
      return resultFor((await api.POST("/api/device/sessions/{session_id}/finish", {
        ...options,
        params: { path: { session_id: request.sessionId } },
        body: request.body,
      })).response.status);
    case "heartbeat":
      return resultFor((await api.POST("/api/device/heartbeat", { ...options, body: request.body })).response.status);
    case "sos":
      return resultFor((await api.POST("/api/device/sos", { ...options, body: request.body })).response.status);
    case "fall":
      return resultFor((await api.POST("/api/device/fall", { ...options, body: request.body })).response.status);
    case "checkin":
      return resultFor((await api.POST("/api/device/checkin", { ...options, body: request.body })).response.status);
  }
};

async function digestToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export class Outbox {
  private writing = Promise.resolve();
  private readonly draining = new Map<string, Promise<Map<number, SendResult>>>();
  private readonly memory = memoryStore();
  private identity: { token: string; scope: Promise<{ scope: string; store: OutboxStore }> } | undefined;

  constructor(
    private readonly store: OutboxStore,
    private readonly send: Sender = apiSender,
    private readonly readToken: () => string | null = deviceToken.read,
    private readonly scopeFor: (token: string) => Promise<string> = digestToken,
  ) {}

  private storage(token: string) {
    if (this.identity?.token !== token) {
      this.identity = {
        token,
        scope: this.scopeFor(token).then(
          (scope) => ({ scope, store: this.store }),
          () => ({ scope: token, store: this.memory }), // Без Web Crypto токен остаётся только в памяти.
        ),
      };
    }
    return this.identity.scope;
  }

  private write<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.writing.then(operation);
    this.writing = result.then(() => undefined, () => undefined);
    return result;
  }

  async post(request: OutboxRequest, token = this.readToken()): Promise<"sent" | "drop" | "queued"> {
    if (!token || token !== this.readToken()) return "drop";
    const id = await this.enqueueFor(token, request);
    if (id === undefined) return "drop";
    const result = (await this.flushFor(token)).get(id);
    return result === "sent" || result === "drop" ? result : "queued";
  }

  async enqueue(request: OutboxRequest): Promise<void> {
    const token = this.readToken();
    if (token) await this.enqueueFor(token, request);
  }

  private enqueueFor(token: string, request: OutboxRequest): Promise<number | undefined> {
    return this.write(async () => {
      const { scope, store } = await this.storage(token);
      if (this.readToken() === token) return store.add(scope, request);
    });
  }

  async confirmations(token: string): Promise<OutboxRequest[]> {
    const { store, scope } = await this.storage(token);
    return (await store.list(scope)).flatMap(({ request }) => request.kind === "confirm" ? [request] : []);
  }

  /** Старые запросы не переносятся на новое устройство, даже если старый flush уже выполняется. */
  discard(token: string): Promise<void> {
    return this.write(async () => {
      const { store, scope } = await this.storage(token);
      for (const { id } of await store.list(scope)) await store.remove(id);
    });
  }

  async flush(): Promise<number> {
    const token = this.readToken();
    if (!token) return 0;
    return [...(await this.flushFor(token)).values()].filter((result) => result === "sent").length;
  }

  private flushFor(token: string): Promise<Map<number, SendResult>> {
    const running = this.draining.get(token);
    if (running) return running;
    const run = this.drain(token).finally(() => this.draining.delete(token));
    this.draining.set(token, run);
    return run;
  }

  private async drain(token: string): Promise<Map<number, SendResult>> {
    const { scope, store } = await this.storage(token);
    const run = async () => {
      const results = new Map<number, SendResult>();
      while (this.readToken() === token) {
        await this.writing;
        const [entry] = await store.list(scope);
        if (!entry || this.readToken() !== token) break;
        const result = await this.send(entry.request, token).catch((): SendResult => "retry");
        if (result === "retry") break;
        await store.remove(entry.id);
        results.set(entry.id, result);
      }
      return results;
    };
    // IndexedDB общая для вкладок. Один отправитель на устройство; API повторно принимает уже сохранённые записи.
    return store !== this.memory && navigator.locks
      ? navigator.locks.request(`${DB_NAME}:${scope}`, run)
      : run();
  }

  /** Повтор при событии online и раз в минуту. */
  start(target: Window = window, onSent: () => void = () => undefined): () => void {
    const run = () => void this.flush().then((sent) => { if (sent) onSent(); }).catch(() => undefined);
    target.addEventListener("online", run);
    const timer = target.setInterval(run, FLUSH_INTERVAL_MS);
    run();
    return () => {
      target.removeEventListener("online", run);
      target.clearInterval(timer);
    };
  }
}

function memoryStore(): OutboxStore {
  let next = 0;
  const entries = new Map<number, OutboxEntry>();
  return {
    async add(scope, request) {
      if (request.kind === "heartbeat") {
        for (const entry of entries.values()) {
          if (entry.scope === scope && entry.request.kind === "heartbeat") entries.delete(entry.id);
        }
      }
      const id = ++next;
      entries.set(id, { id, scope, request });
      return id;
    },
    async list(scope) {
      return [...entries.values()].filter((entry) => entry.scope === scope);
    },
    async remove(id) {
      entries.delete(id);
    },
  };
}

/** При недоступной IndexedDB запросы продолжают отправляться, офлайн-очередь остаётся в памяти. */
export function indexedDbStore(factory?: IDBFactory): OutboxStore {
  const memory = memoryStore();
  let db: Promise<IDBDatabase> | undefined;
  let unavailable = false;
  const open = () => {
    db ??= new Promise((resolve, reject) => {
      const request = (factory ?? indexedDB).open(DB_NAME, 2);
      request.onupgradeneeded = () => {
        const database = request.result;
        // У запросов версии 1 нет владельца, поэтому их нельзя безопасно повторить.
        if (database.objectStoreNames.contains(STORE)) database.deleteObjectStore(STORE);
        database.createObjectStore(STORE, { keyPath: "id", autoIncrement: true }).createIndex("scope", "scope");
      };
      request.onsuccess = () => {
        request.result.onversionchange = () => request.result.close();
        if (unavailable) request.result.close();
        resolve(request.result);
      };
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error("indexeddb-blocked"));
    });
    return db;
  };
  async function transact<T>(
    mode: IDBTransactionMode,
    operation: (store: IDBObjectStore) => IDBRequest<T>,
    fallback: () => Promise<T>,
  ): Promise<T> {
    if (!unavailable) {
      try {
        const database = await open();
        return await new Promise<T>((resolve, reject) => {
          const transaction = database.transaction(STORE, mode);
          const request = operation(transaction.objectStore(STORE));
          transaction.oncomplete = () => resolve(request.result);
          transaction.onabort = () => reject(transaction.error ?? request.error);
        });
      } catch {
        unavailable = true;
      }
    }
    return fallback();
  }
  return {
    add(scope, request) {
      return transact("readwrite", (store) => {
        const added = store.add({ scope, request }) as IDBRequest<number>;
        if (request.kind === "heartbeat") {
          const previous = store.index("scope").openCursor(scope);
          previous.onsuccess = () => {
            const cursor = previous.result;
            if (!cursor) return;
            const entry = cursor.value as OutboxEntry;
            if (entry.request.kind === "heartbeat" && entry.id !== added.result) cursor.delete();
            cursor.continue();
          };
        }
        return added;
      }, () => memory.add(scope, request));
    },
    list(scope) {
      return transact("readonly", (store) => store.index("scope").getAll(scope) as IDBRequest<OutboxEntry[]>,
        () => memory.list(scope));
    },
    async remove(id) {
      await transact("readwrite", (store) => store.delete(id), async () => { await memory.remove(id); return undefined; });
    },
  };
}

let shared: Outbox | undefined;

export function outbox(): Outbox {
  shared ??= new Outbox(indexedDbStore());
  return shared;
}
