import { useEffect } from "react";

/**
 * На время теста отключаем прокрутку, зум и pull-to-refresh страницы (ТЗ 8.1.2):
 * `touch-action: none; overscroll-behavior: none; user-select: none` на <html> и <body>.
 */
export function useLockPageGestures(active = true): void {
  useEffect(() => {
    if (!active) return;
    const targets = [document.documentElement, document.body];
    const saved = targets.map((el) => el.getAttribute("style"));
    for (const el of targets) {
      el.style.setProperty("touch-action", "none");
      el.style.setProperty("overscroll-behavior", "none");
      el.style.setProperty("user-select", "none");
      el.style.setProperty("-webkit-user-select", "none");
      el.style.setProperty("-webkit-touch-callout", "none");
    }
    return () => {
      targets.forEach((el, i) => {
        const prev = saved[i];
        if (prev === null || prev === undefined) el.removeAttribute("style");
        else el.setAttribute("style", prev);
      });
    };
  }, [active]);
}
