import { useLayoutEffect } from "react";

const LOCKED_STYLES = {
  "touch-action": "none",
  "overscroll-behavior": "none",
  "user-select": "none",
  "-webkit-user-select": "none",
  "-webkit-touch-callout": "none",
  "overflow-x": "hidden",
  "overflow-y": "hidden",
};

let lockCount = 0;
let unlock: (() => void) | undefined;

function lockPage(): () => void {
  const styles = Object.entries(LOCKED_STYLES);
  const saved = [document.documentElement.style, document.body.style].map((style) => ({
    style,
    values: styles.map(([name]) => ({
      name,
      value: style.getPropertyValue(name),
      priority: style.getPropertyPriority(name),
    })),
  }));
  for (const { style } of saved) {
    for (const [name, value] of styles) style.setProperty(name, value, "important");
  }
  const preventGesture = (event: Event) => event.preventDefault();
  window.addEventListener("wheel", preventGesture, { passive: false });
  window.addEventListener("gesturestart", preventGesture, { passive: false });

  return () => {
    window.removeEventListener("wheel", preventGesture);
    window.removeEventListener("gesturestart", preventGesture);
    for (const { style, values } of saved) {
      for (const { name, value, priority } of values) style.setProperty(name, value, priority);
    }
  };
}

/** На время теста блокирует прокрутку, зум и pull-to-refresh страницы (ТЗ 8.1.2). */
export function useLockPageGestures(active = true): void {
  useLayoutEffect(() => {
    if (!active) return;
    if (lockCount === 0) unlock = lockPage();
    lockCount += 1;
    return () => {
      lockCount -= 1;
      if (lockCount === 0) {
        unlock?.();
        unlock = undefined;
      }
    };
  }, [active]);
}
