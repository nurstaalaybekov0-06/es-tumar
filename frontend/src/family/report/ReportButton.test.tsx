import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { i18n } from "@/i18n";

import { ReportButton } from "./ReportButton";

const RID = "11111111-1111-4111-8111-111111111111";
const fetchMock = vi.fn<(request: Request) => Promise<Response>>();

function renderButton() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ReportButton rid={RID} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  await i18n.changeLanguage("ru");
});

describe("PDF-отчёт для врача (ТЗ 8.11)", () => {
  it("скачивается с авторизацией, за 90 дней, на языке кабинета", async () => {
    await i18n.changeLanguage("ky");
    fetchMock.mockResolvedValue(new Response(new Blob(["%PDF"]), { headers: { "Content-Type": "application/pdf" } }));
    const createObjectURL = vi.fn(() => "blob:report");
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    renderButton();
    await userEvent.setup().click(screen.getByRole("button", { name: i18n.t("family.report.download") }));
    await waitFor(() => expect(click).toHaveBeenCalled());
    const url = new URL(fetchMock.mock.calls[0]![0].url);
    expect(url.pathname).toBe(`/api/recipients/${RID}/report.pdf`);
    expect(url.searchParams.get("lang")).toBe("ky");
    expect(url.searchParams.get("days")).toBe("90");
    expect(createObjectURL).toHaveBeenCalled();
  });

  it("ошибка сервера — понятное сообщение", async () => {
    fetchMock.mockResolvedValue(new Response("{}", { status: 500, headers: { "Content-Type": "application/json" } }));
    renderButton();
    await userEvent.setup().click(screen.getByRole("button", { name: "Скачать PDF-отчёт для врача" }));
    expect(await screen.findByText("Не удалось скачать отчёт. Попробуйте ещё раз.")).toBeInTheDocument();
  });
});
