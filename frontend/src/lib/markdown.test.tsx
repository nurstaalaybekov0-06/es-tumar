import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { Markdown } from "./markdown";

describe("Markdown для текстов content/*", () => {
  it("заголовки, абзацы, списки и жирный", () => {
    render(<Markdown source={"## Куда идти\n\nК **семейному врачу**.\nВторая строка.\n\n- раз\n- два\n\n1. первый\n2. второй"} />);
    expect(screen.getByRole("heading", { level: 2, name: "Куда идти" })).toBeInTheDocument();
    expect(screen.getByText("семейному врачу").tagName).toBe("STRONG");
    expect(screen.getByText(/Вторая строка/)).toBeInTheDocument();
    expect(screen.getAllByRole("list")).toHaveLength(2);
    expect(screen.getAllByRole("listitem")).toHaveLength(4);
  });

  it("HTML в тексте не исполняется — выводится как текст", () => {
    const { container } = render(<Markdown source={"<img src=x onerror=alert(1)> **<b>x</b>**"} />);
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("b")).toBeNull();
    expect(container.textContent).toContain("<img src=x onerror=alert(1)>");
  });

  it.each([
    "[ссылка](javascript:void(0))",
    "[ссылка](JaVaScRiPt:void(0))",
    "[ссылка](java&#x73;cript:void(0))",
    "[ссылка](data:text/html,текст)",
    '<a href="javascript:void(0)">ссылка</a>',
    "![картинка](https://example.invalid/image)",
    "<script>void(0)</script>",
    '<iframe srcdoc="<p>текст</p>"></iframe>',
  ])("оставляет %s текстом во всех поддерживаемых блоках", (source) => {
    const { container } = render(<Markdown source={`## ${source}\n\n- item **${source}**\n\n${source}`} />);
    expect(screen.getByRole("heading")).toHaveTextContent(source);
    expect(screen.getByRole("listitem")).toHaveTextContent(source);
    expect(container.querySelector("p")).toHaveTextContent(source);
    expect(container.querySelector("a, img, script, iframe")).toBeNull();
  });

  it("разделяет соседние маркированный и нумерованный списки", () => {
    render(<Markdown source={"- раз\n1. один\n2. два"} />);
    expect(screen.getAllByRole("list").map((list) => list.tagName)).toEqual(["UL", "OL"]);
  });
});
