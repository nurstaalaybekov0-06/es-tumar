// Проверка результата `npm run build`: Service Worker, манифест, иконки (ТЗ 14.2).
// Лимиты размеров бандлов (ТЗ 13) добавляются сюда в фазе 9.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const dist = resolve(import.meta.dirname, "../dist");
const errors = [];
const need = (cond, msg) => cond || errors.push(msg);

need(existsSync(resolve(dist, "index.html")), "нет dist/index.html");
need(existsSync(resolve(dist, "sw.js")), "нет dist/sw.js (injectManifest)");
const manifestPath = resolve(dist, "manifest.webmanifest");
if (need(existsSync(manifestPath), "нет dist/manifest.webmanifest")) {
  const m = JSON.parse(readFileSync(manifestPath, "utf8"));
  need(m.name === "Эс" && m.short_name === "Эс", "manifest: name/short_name");
  need(m.start_url === "/", "manifest: start_url должен быть /");
  need(m.display === "standalone", "manifest: display standalone");
  need(m.orientation === "portrait", "manifest: orientation portrait");
  for (const icon of m.icons ?? []) {
    need(existsSync(resolve(dist, icon.src.replace(/^\//, ""))), `manifest: нет файла иконки ${icon.src}`);
  }
}
const sw = existsSync(resolve(dist, "sw.js")) ? readFileSync(resolve(dist, "sw.js"), "utf8") : "";
need(sw.includes("index.html"), "sw.js: precache-манифест не внедрён");
const html = existsSync(resolve(dist, "index.html")) ? readFileSync(resolve(dist, "index.html"), "utf8") : "";
need(html.includes('rel="manifest"'), "index.html: нет ссылки на манифест");
need(html.includes("apple-touch-icon"), "index.html: нет apple-touch-icon");

if (errors.length) {
  console.error("check-build: ошибки\n - " + errors.join("\n - "));
  process.exit(1);
}
console.log("check-build: ok");
