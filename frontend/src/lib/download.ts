/** Сохранить файл, полученный через API с авторизацией: обычная ссылка не передаст токен семьи. */
export function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  try {
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
  } finally {
    // Некоторые браузеры начинают скачивание асинхронно.
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }
}
