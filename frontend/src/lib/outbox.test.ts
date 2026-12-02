import { IDBFactory } from "fake-indexeddb";
import { afterEach, expect, it, vi } from "vitest";

import { indexedDbStore, Outbox, type OutboxRequest, resultFor, type SendResult } from "./outbox";

const confirm = (eventId: string, clientTs: string): OutboxRequest => ({
  kind: "confirm",
  eventId,
  body: { client_ts: clientTs },
});
const heartbeat = (clientTs: string): OutboxRequest => ({ kind: "heartbeat", body: { client_ts: clientTs } });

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
  const box = new Outbox(store, send);
  const pressed = "2026-12-02T08:05:00.000Z";
  expect(await box.post(confirm("e1", pressed))).toBe("queued");
  expect((await store.list()).map((entry) => entry.request)).toEqual([confirm("e1", pressed)]);
  // Сеть ещё не вернулась — запрос остаётся в очереди.
  expect(await box.flush()).toBe(0);
  expect(await store.list()).toHaveLength(1);
  expect(await box.flush()).toBe(1);
  expect(sent).toEqual([confirm("e1", pressed)]);
  expect(await store.list()).toEqual([]);
});

it("отправляет по порядку, останавливается на ошибке сети и выбрасывает отказы сервера", async () => {
  const store = indexedDbStore(new IDBFactory());
  const box = new Outbox(store, async () => "retry");
  for (const id of ["a", "b", "c"]) await box.enqueue(confirm(id, "2026-12-02T08:00:00.000Z"));
  const { send, sent } = fakeSender(["sent", "drop", "retry"]);
  const retrying = new Outbox(store, send);
  expect(await retrying.flush()).toBe(1);
  expect(sent.map((r) => (r.kind === "confirm" ? r.eventId : r.kind))).toEqual(["a", "b"]);
  expect((await store.list()).map((e) => (e.request.kind === "confirm" ? e.request.eventId : ""))).toEqual(["c"]);
});

it("heartbeat не копится: в очереди только последний", async () => {
  const store = indexedDbStore(new IDBFactory());
  const box = new Outbox(store, async () => "retry");
  await box.post(heartbeat("2026-12-02T08:00:00.000Z"));
  await box.post(confirm("e1", "2026-12-02T08:01:00.000Z"));
  await box.post(heartbeat("2026-12-02T08:02:00.000Z"));
  await box.post(heartbeat("2026-12-02T08:03:00.000Z"));
  expect((await store.list()).map((e) => e.request)).toEqual([
    confirm("e1", "2026-12-02T08:01:00.000Z"),
    heartbeat("2026-12-02T08:03:00.000Z"),
  ]);
});

it("параллельные flush не отправляют одно и то же дважды", async () => {
  const store = indexedDbStore(new IDBFactory());
  await new Outbox(store, async () => "retry").enqueue(confirm("e1", "2026-12-02T08:00:00.000Z"));
  const { send } = fakeSender([]);
  const box = new Outbox(store, send);
  await Promise.all([box.flush(), box.flush()]);
  expect(send).toHaveBeenCalledTimes(1);
});

it("повторяет при событии online", async () => {
  const store = indexedDbStore(new IDBFactory());
  const { send, sent } = fakeSender(["retry", "retry"]);
  const box = new Outbox(store, send);
  await box.post(confirm("e1", "2026-12-02T08:00:00.000Z"));
  const stop = box.start(window);
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
  window.dispatchEvent(new Event("online"));
  await vi.waitFor(() => expect(sent).toHaveLength(1));
  stop();
  expect(await store.list()).toEqual([]);
});
