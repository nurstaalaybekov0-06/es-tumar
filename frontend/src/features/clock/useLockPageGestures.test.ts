import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { useLockPageGestures } from "./useLockPageGestures";

function gesture(type: string) {
  const event = new Event(type, { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

describe("useLockPageGestures", () => {
  afterEach(() => {
    document.documentElement.removeAttribute("style");
    document.body.removeAttribute("style");
  });

  it("блокирует жесты и возвращает только изменённые свойства с исходным приоритетом", () => {
    const html = document.documentElement.style;
    const body = document.body.style;
    html.setProperty("user-select", "text", "important");
    body.setProperty("overflow-y", "scroll");
    body.setProperty("color", "blue");
    const { rerender } = renderHook(({ active }) => useLockPageGestures(active), { initialProps: { active: true } });

    expect(html.getPropertyValue("user-select")).toBe("none");
    expect(body.getPropertyValue("overflow-y")).toBe("hidden");
    expect(gesture("wheel")).toBe(true);
    expect(gesture("gesturestart")).toBe(true);
    body.setProperty("color", "red");

    rerender({ active: false });
    expect(html.getPropertyValue("user-select")).toBe("text");
    expect(html.getPropertyPriority("user-select")).toBe("important");
    expect(body.getPropertyValue("overflow-y")).toBe("scroll");
    expect(body.getPropertyPriority("overflow-y")).toBe("");
    expect(body.getPropertyValue("color")).toBe("red");
    expect(gesture("wheel")).toBe(false);
    expect(gesture("gesturestart")).toBe(false);
  });

  it("снимает блокировку после ухода последнего теста", () => {
    const first = renderHook(() => useLockPageGestures());
    const second = renderHook(() => useLockPageGestures());
    first.unmount();
    expect(document.body.style.touchAction).toBe("none");
    expect(gesture("wheel")).toBe(true);
    second.unmount();
    expect(document.body.style.touchAction).toBe("");
    expect(gesture("wheel")).toBe(false);
  });
});
