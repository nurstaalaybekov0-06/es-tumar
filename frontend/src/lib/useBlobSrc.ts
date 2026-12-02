import { useCallback } from "react";

/**
 * Предпросмотр локального файла: ref-колбэк ставит ссылку `blob:` прямо в элемент
 * и освобождает её, когда элемент исчезает или файл меняется (React 19 — очистка ref).
 */
export function useBlobSrc(blob: Blob | null) {
  return useCallback(
    (element: HTMLImageElement | HTMLAudioElement | null) => {
      if (!element || !blob) return;
      const url = URL.createObjectURL(blob);
      element.src = url;
      return () => {
        element.removeAttribute("src");
        URL.revokeObjectURL(url);
      };
    },
    [blob],
  );
}
