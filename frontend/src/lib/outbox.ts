/**
 * Outbox телефона пожилого (ТЗ 5.4, 10.6): POST без сети кладётся в IndexedDB и отправляется при появлении сети.
 * Время события (`client_ts`) задаётся в момент действия и хранится в теле — сервер видит, когда нажали, а не когда дошло.
 * Heartbeat не копится: в очереди остаётся только последний.
 */
import { api, type Schemas } from "@/api/client";

export type OutboxRequest =
  | { kind: "confirm"; eventId: string; body: Schemas["ConfirmIn"] }
  | { kind: "game"; body: Parameters<typeof postGame>[0] }
  | { kind: "heartbeat"; body: Schemas["HeartbeatIn"] };

export interface OutboxEntry {
  id?: number;
  request: OutboxRequest;
  queuedAt: number;
}

export interface OutboxStore {
  add(entry: OutboxEntry): Promise<void>;
  list(): Promise<Required<OutboxEntry>[]>;
  remove(id: number): Promise<void>;
}

/** sent — принят; retry — нет сети или сервер временно недоступен; drop — сервер отказал навсегда (4xx). */
export type SendResult = "sent" | "retry" | "drop";
export type Sender = (request: OutboxRequest) => Promise<SendResult>;

const RETRY_STATUSES = new Set([408, 425, 429]);
const FLUSH_INTERVAL_MS = 60_000;

export function resultFor(status: number): SendResult {
  if (status >= 200 && status < 300) return "sent";
  return status >= 500 || RETRY_STATUSES.has(status) ? "retry" : "drop";
}

function postGame(body: Schemas["SequenceAttempt"] | Schemas["PairsAttempt"] | Schemas["TrailAttempt"] | Schemas["RecallAttempt"] | Schemas["OrientationAttempt"]) {
  return api.POST("/api/device/games", { body });
}

/** Отправка через общий клиент API: токен устройства подставляет его middleware. */
export const apiSender: Sender = async (request) => {
  try {
    const { response } =
      request.kind === "confirm"
        ? await api.POST("/api/device/reminder-events/{event_id}/confirm", {
          params: { path: { event_id: request.eventId } },
          body: request.body,
        })
        : request.kind === "game"
          ? await postGame(request.body)
          : await api.POST("/api/device/heartbeat", { body: request.body });
    return resultFor(response.status);
  } catch {
    return "retry"; // нет сети: fetch бросает TypeError
  }
};

export class Outbox {
  private flushing: Promise<number> | null = null;

  constructor(private readonly store: OutboxStore, private readonly send: Sender = apiSender) {}

  /** Отправить сразу; без сети — в очередь. Возвращает результат или `queued`. */
  async post(request: OutboxRequest): Promise<SendResult | "queued"> {
    const result = await this.send(request).catch((): SendResult => "retry");
    if (result !== "retry") return result;
    await this.enqueue(request);
    return "queued";
  }

  async enqueue(request: OutboxRequest): Promise<void> {
    if (request.kind === "heartbeat") {
      for (const entry of await this.store.list()) {
        if (entry.request.kind === "heartbeat") await this.store.remove(entry.id);
      }
    }
    await this.store.add({ request, queuedAt: Date.now() });
  }

  /** Отправить очередь по порядку; при первой ошибке сети — остановиться до следующей попытки. */
  flush(): Promise<number> {
    this.flushing ??= this.drain().finally(() => {
      this.flushing = null;
    });
    return this.flushing;
  }

  private async drain(): Promise<number> {
    let sent = 0;
    const entries = (await this.store.list()).sort((a, b) => a.id - b.id);
    for (const entry of entries) {
      const result = await this.send(entry.request).catch((): SendResult => "retry");
      if (result === "retry") break;
      await this.store.remove(entry.id);
      if (result === "sent") sent += 1;
    }
    return sent;
  }

  /** Повтор при событии `online` и раз в минуту, пока приложение открыто. */
  start(target: Window = window): () => void {
    const run = () => void this.flush().catch(() => undefined);
    target.addEventListener("online", run);
    const timer = target.setInterval(run, FLUSH_INTERVAL_MS);
    run();
    return () => {
      target.removeEventListener("online", run);
      target.clearInterval(timer);
    };
  }
}

const DB_NAME = "es-outbox";
const STORE = "requests";

function promised<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("indexeddb"));
  });
}

/** Хранилище очереди в IndexedDB (переживает перезапуск браузера). */
export function indexedDbStore(factory?: IDBFactory): OutboxStore {
  let db: Promise<IDBDatabase> | undefined;
  const open = () => {
    db ??= new Promise((resolve, reject) => {
      // Фабрика берётся при первом обращении: без IndexedDB (старый браузер) отправка без сети просто не удастся.
      const request = (factory ?? indexedDB).open(DB_NAME, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: "id", autoIncrement: true });
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error("indexeddb"));
    });
    return db;
  };
  const store = async (mode: IDBTransactionMode) => (await open()).transaction(STORE, mode).objectStore(STORE);
  return {
    async add(entry) {
      await promised((await store("readwrite")).add(entry));
    },
    async list() {
      return promised((await store("readonly")).getAll() as IDBRequest<Required<OutboxEntry>[]>);
    },
    async remove(id) {
      await promised((await store("readwrite")).delete(id));
    },
  };
}

let shared: Outbox | undefined;

/** Общий outbox приложения пожилого. */
export function outbox(): Outbox {
  shared ??= new Outbox(indexedDbStore());
  return shared;
}
