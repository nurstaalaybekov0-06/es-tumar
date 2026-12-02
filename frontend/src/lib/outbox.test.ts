import { IDBFactory } from "fake-indexeddb";
import { afterEach, expect, it, vi } from "vitest";

import { indexedDbStore, Outbox, type OutboxRequest, type OutboxStore, resultFor, type Sender, type SendResult } from "./outbox";

const confirm = (eventId: string, clientTs: string): OutboxRequest => ({
  kind: "confirm",
  eventId,
  body: { client_ts: clientTs },
});
const heartbeat = (clientTs: string): OutboxRequest => ({ kind: "heartbeat", body: { client_ts: clientTs } });

const DEVICE = "device";
const scopeFor = async (token: string) => `hash:${token}`;
const boxFor = (store: OutboxStore, send: Sender, readToken = () => DEVICE) =>
  new Outbox(store, send, readToken, scopeFor);

function fakeSender(results: SendResult[]) {
  const sent: OutboxRequest[] = [];
  const send = vi.fn(async (request: OutboxRequest) => {
    const result = results.shift() ?? "sent";
    if (result !== "retry") sent.push(request);
    return result;
  });
  return { send, sent };
}

afterEach(() => {
  vi.useRealTimers();
});

it("классифицирует ответы сервера", () => {
  expect([200, 204, 401, 404, 409, 422].map(resultFor)).toEqual(["sent", "sent", "drop", "drop", "drop", "drop"]);
  expect([408, 429, 500, 503].map(resultFor)).toEqual(["retry", "retry", "retry", "retry"]);
});

it("без сети сохраняет запрос с исходным временем и отправляет его позже", async () => {
  const store = indexedDbStore(new IDBFactory());
  const { send, sent } = fakeSender(["retry", "retry", "sent"]);
  const box = boxFor(store, send);
  const pressed = "2026-12-02T08:05:00.000Z";
  expect(await box.post(confirm("e1", pressed))).toBe("queued");
  expect((await store.list(await scopeFor(DEVICE))).map((entry) => entry.request)).toEqual([confirm("e1", pressed)]);
  // Сеть ещё не вернулась — запрос остаётся в очереди.
  expect(await box.flush()).toBe(0);
  expect(await store.list(await scopeFor(DEVICE))).toHaveLength(1);
  expect(await box.flush()).toBe(1);
  expect(sent).toEqual([confirm("e1", pressed)]);
  expect(await store.list(await scopeFor(DEVICE))).toEqual([]);
});

it("отправляет по порядку, останавливается на ошибке сети и выбрасывает отказы сервера", async () => {
  const store = indexedDbStore(new IDBFactory());
  const box = boxFor(store, async () => "retry");
  for (const id of ["a", "b", "c"]) await box.enqueue(confirm(id, "2026-12-02T08:00:00.000Z"));
  const { send, sent } = fakeSender(["sent", "drop", "retry"]);
  const retrying = boxFor(store, send);
  expect(await retrying.flush()).toBe(1);
  expect(sent.map((r) => (r.kind === "confirm" ? r.eventId : r.kind))).toEqual(["a", "b"]);
  expect((await store.list(await scopeFor(DEVICE))).map((e) => (e.request.kind === "confirm" ? e.request.eventId : ""))).toEqual(["c"]);
});

it("heartbeat не копится: в очереди только последний", async () => {
  const store = indexedDbStore(new IDBFactory());
  const box = boxFor(store, async () => "retry");
  await box.post(heartbeat("2026-12-02T08:00:00.000Z"));
  await box.post(confirm("e1", "2026-12-02T08:01:00.000Z"));
  await Promise.all([
    box.post(heartbeat("2026-12-02T08:02:00.000Z")),
    box.post(heartbeat("2026-12-02T08:03:00.000Z")),
  ]);
  expect((await store.list(await scopeFor(DEVICE))).map((e) => e.request)).toEqual([
    confirm("e1", "2026-12-02T08:01:00.000Z"),
    heartbeat("2026-12-02T08:03:00.000Z"),
  ]);
});

it("параллельные flush не отправляют одно и то же дважды", async () => {
  const store = indexedDbStore(new IDBFactory());
  await boxFor(store, async () => "retry").enqueue(confirm("e1", "2026-12-02T08:00:00.000Z"));
  const { send } = fakeSender([]);
  const box = boxFor(store, send);
  await Promise.all([box.flush(), box.flush()]);
  expect(send).toHaveBeenCalledTimes(1);
});

it("повторяет при событии online", async () => {
  const store = indexedDbStore(new IDBFactory());
  const { send, sent } = fakeSender(["retry", "retry"]);
  const box = boxFor(store, send);
  await box.post(confirm("e1", "2026-12-02T08:00:00.000Z"));
  const stop = box.start(window);
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
  window.dispatchEvent(new Event("online"));
  await vi.waitFor(() => expect(sent).toHaveLength(1));
  stop();
  expect(await store.list(await scopeFor(DEVICE))).toEqual([]);
});


it("смена токена во время flush останавливает старую очередь и не переносит её на новое устройство", async () => {
  const factory = new IDBFactory();
  const store = indexedDbStore(factory);
  const press = "2026-12-02T08:00:00.000Z";
  let token = DEVICE;
  let complete!: (result: SendResult) => void;
  const send = vi.fn<Sender>().mockImplementationOnce(() => new Promise((resolve) => { complete = resolve; }))
    .mockResolvedValue("sent");
  const box = boxFor(store, send, () => token);
  await box.enqueue(confirm("old-1", press));
  await box.enqueue(confirm("old-2", press));
  const flushing = box.flush();
  await vi.waitFor(() => expect(send).toHaveBeenCalledWith(confirm("old-1", press), DEVICE));
  token = "new";
  await box.post(confirm("new-1", press));
  complete("sent");
  await flushing;
  expect(send.mock.calls).toEqual([[confirm("old-1", press), DEVICE], [confirm("new-1", press), "new"]]);
  const restarted = boxFor(indexedDbStore(factory), send, () => token);
  expect(await restarted.flush()).toBe(0);
  expect(await box.post(confirm("old-3", press), DEVICE)).toBe("drop");
  await box.discard(DEVICE);
  expect(await store.list(await scopeFor(DEVICE))).toEqual([]);
});

it("чтение очереди из нового экземпляра хранилища возвращает только отметки своего токена", async () => {
  const factory = new IDBFactory();
  const press = "2026-12-02T08:00:00.000Z";
  const box = boxFor(indexedDbStore(factory), async () => "retry");
  await box.post(confirm("e1", press));
  const reopened = boxFor(indexedDbStore(factory), async () => "retry");
  expect(await reopened.confirmations(DEVICE)).toEqual([confirm("e1", press)]);
  expect(await reopened.confirmations("other")).toEqual([]);
});

it("если IndexedDB недоступна, очередь живёт в памяти и отправка продолжается", async () => {
  const factory = new IDBFactory();
  vi.spyOn(factory, "open").mockImplementation(() => { throw new DOMException("blocked"); });
  const { send } = fakeSender(["retry", "sent"]);
  const box = boxFor(indexedDbStore(factory), send);
  const action = confirm("e1", "2026-12-02T08:00:00.000Z");
  expect(await box.post(action)).toBe("queued");
  expect(await box.confirmations(DEVICE)).toEqual([action]);
  expect(await box.flush()).toBe(1);
  expect(await box.confirmations(DEVICE)).toEqual([]);
});

it("finish не обгоняет отложенный результат игры", async () => {
  const store = indexedDbStore(new IDBFactory());
  const { send, sent } = fakeSender(["retry", "retry"]);
  const write = boxFor(store, send);
  const at = "2026-12-02T08:00:00.000Z";
  const game: OutboxRequest = {
    kind: "game",
    body: {
      game: "sequence", session_id: "s1", started_at: at, finished_at: at, client_ts: at,
      metrics: { span: 4, errors: 0, mean_inter_tap_ms: 100, duration_ms: 2000 },
    },
  };
  const finish: OutboxRequest = { kind: "finishSession", sessionId: "s1", body: { steps: { sequence: "done" } } };
  expect(await write.post(game)).toBe("queued");
  expect(await write.post(finish)).toBe("queued");
  expect(await write.flush()).toBe(2);
  expect(sent).toEqual([game, finish]);
});

it("две вкладки с общей IndexedDB не отправляют одно и то же под Web Lock", async () => {
  const original = Object.getOwnPropertyDescriptor(navigator, "locks");
  let queued = Promise.resolve();
  const request = <T>(_name: string, run: () => Promise<T>) => {
    const locked = queued.then(run);
    queued = locked.then(() => undefined, () => undefined);
    return locked;
  };
  Object.defineProperty(navigator, "locks", { configurable: true, value: { request } });
  try {
    const factory = new IDBFactory();
    const { send } = fakeSender([]);
    const first = boxFor(indexedDbStore(factory), send);
    const second = boxFor(indexedDbStore(factory), send);
    await first.enqueue(confirm("e1", "2026-12-02T08:00:00Z"));
    await Promise.all([first.flush(), second.flush()]);
    expect(send).toHaveBeenCalledTimes(1);
  } finally {
    if (original) Object.defineProperty(navigator, "locks", original);
    else Reflect.deleteProperty(navigator, "locks");
  }
});
