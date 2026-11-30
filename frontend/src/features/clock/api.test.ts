import { afterEach, describe, expect, it, vi } from "vitest";

import input from "@/test/fixtures/clock-input.json";
import score from "@/test/fixtures/clock-score.json";

import type { ClockInput } from "./types";

describe("гостевой API оценки часов", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("сериализует язык и годы учёбы, опускает неизвестные годы и передаёт сигнал отмены", async () => {
    vi.stubEnv("VITE_API_URL", "https://es.test/api");
    const { api } = await import("@/api/client");
    const { scoreGuestClock } = await import("./api");
    const requests: Request[] = [];
    const middleware = {
      onRequest: ({ request }: { request: Request }) => {
        requests.push(request);
        return Response.json(score);
      },
    };
    api.use(middleware);
    try {
      const controller = new AbortController();
      const drawing = input as ClockInput;
      expect((await scoreGuestClock(drawing, "ky", 0, controller.signal)).data?.total).toBe(8);
      await scoreGuestClock(drawing, "ru", null);
      expect(requests.map((request) => request.url)).toEqual([
        "https://es.test/api/public/clock/score?lang=ky&education_years=0",
        "https://es.test/api/public/clock/score?lang=ru",
      ]);
      const request = requests[0]!;
      expect(request.method).toBe("POST");
      expect(await request.json()).toEqual(input);
      controller.abort();
      expect(request.signal.aborted).toBe(true);
    } finally {
      api.eject(middleware);
    }
  });
});
