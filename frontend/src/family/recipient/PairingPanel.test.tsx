import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { i18n } from "@/i18n";
import { pairingFixture, recipientFixture } from "@/test/recipient";

import { PairingPanel } from "./PairingPanel";

function renderPanel() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <PairingPanel rid={recipientFixture.id} />
    </QueryClientProvider>,
  );
}

async function advance(ms: number) {
  await act(() => vi.advanceTimersByTimeAsync(ms));
}

beforeEach(async () => {
  await i18n.changeLanguage("ru");
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("повторяет проверку после ошибки, прекращает опрос при истечении срока и выдаёт новый код", async () => {
  let reads = 0;
  let codes = 0;
  const fetcher = vi.fn(async (request: Request) => {
    if (request.method === "POST") {
      codes++;
      return Response.json(pairingFixture(6_500), { status: 201 });
    }
    if (++reads === 2) throw new TypeError("offline");
    return Response.json([]);
  });
  vi.stubGlobal("fetch", fetcher);
  renderPanel();
  fireEvent.click(screen.getByRole("button", { name: "Показать код" }));
  await advance(25);
  expect(reads).toBe(2);
  expect(screen.getByText(/Не удалось проверить подключение/)).toBeInTheDocument();
  await advance(3_000);
  expect(reads).toBe(3);
  expect(screen.queryByText(/Не удалось проверить подключение/)).toBeNull();
  await advance(3_600);
  expect(screen.getByText(/Срок действия кода истёк/)).toBeInTheDocument();
  expect(screen.queryByRole("img")).toBeNull();
  const readsAtExpiry = reads;
  await advance(30_000);
  expect(reads).toBe(readsAtExpiry);
  fireEvent.click(screen.getByRole("button", { name: "Новый код" }));
  await advance(25);
  expect(codes).toBe(2);
  expect(screen.getByRole("img", { name: "QR-код со ссылкой для подключения" })).toBeInTheDocument();
});

it("при уходе со страницы отменяет текущую проверку и прекращает опрос", async () => {
  let reads = 0;
  let inFlight: AbortSignal | undefined;
  vi.stubGlobal("fetch", vi.fn(async (request: Request) => {
    if (request.method === "POST") return Response.json(pairingFixture(), { status: 201 });
    if (++reads === 1) return Response.json([]);
    inFlight = request.signal;
    return new Promise<Response>((_resolve, reject) => {
      request.signal.addEventListener("abort", () => reject(request.signal.reason), { once: true });
    });
  }));
  const panel = renderPanel();
  fireEvent.click(screen.getByRole("button", { name: "Показать код" }));
  await advance(25);
  expect(inFlight?.aborted).toBe(false);
  panel.unmount();
  expect(inFlight?.aborted).toBe(true);
  await advance(30_000);
  expect(reads).toBe(2);
});
