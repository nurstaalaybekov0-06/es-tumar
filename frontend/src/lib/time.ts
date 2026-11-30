/** «12 минут назад» на языке интерфейса (Intl.RelativeTimeFormat). */
export function formatAgo(moment: Date, lang: string, now: Date = new Date()): string {
  const seconds = Math.round((moment.getTime() - now.getTime()) / 1000);
  const format = new Intl.RelativeTimeFormat(lang === "ky" ? ["ky-KG", "ru-RU"] : "ru-RU", { numeric: "auto" });
  const abs = Math.abs(seconds);
  if (abs < 60) return format.format(0, "minute");
  if (abs < 3600) return format.format(Math.trunc(seconds / 60), "minute");
  if (abs < 86400) return format.format(Math.trunc(seconds / 3600), "hour");
  return format.format(Math.trunc(seconds / 86400), "day");
}
