// Проверка результата `npm run build`: Service Worker, манифест, иконки (ТЗ 14.2).
// Лимиты размеров бандлов (ТЗ 13) добавляются сюда в фазе 9.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const dist = resolve(import.meta.dirname, "../dist");
const errors = [];
function need(condition, message) {
  if (!condition) errors.push(message);
  return condition;
}

function readBuildFile(name) {
  const path = resolve(dist, name);
  return need(existsSync(path), `нет dist/${name}`) ? readFileSync(path, "utf8") : "";
}

const html = readBuildFile("index.html");
const sw = readBuildFile("sw.js");
const assets = resolve(dist, "assets");
const supabaseChunk = existsSync(assets) && readdirSync(assets).find((name) => /^supabase-.+\.js$/.test(name));
if (need(supabaseChunk, "Supabase Auth не выделен в отдельный чанк")) {
  need(!html.includes(supabaseChunk), "index.html загружает Supabase Auth на лендинге");
  need(!sw.includes(supabaseChunk), "sw.js предзагружает Supabase Auth при запуске PWA");
}
const manifestPath = resolve(dist, "manifest.webmanifest");
if (need(existsSync(manifestPath), "нет dist/manifest.webmanifest")) {
  const m = JSON.parse(readFileSync(manifestPath, "utf8"));
  need(m.name === "Эс" && m.short_name === "Эс", "manifest: name/short_name");
  need(m.start_url === "/", "manifest: start_url должен быть /");
  need(m.display === "standalone", "manifest: display standalone");
  need(m.orientation === "portrait", "manifest: orientation portrait");
  need(/^#[0-9a-f]{6}$/i.test(m.theme_color), "manifest: нет цвета темы");
  const icons = m.icons ?? [];
  for (const size of ["192x192", "512x512"]) {
    need(icons.some(({ sizes, purpose }) => sizes === size && (purpose ?? "any") === "any"), `manifest: нет обычной иконки ${size}`);
  }
  need(icons.some(({ sizes, purpose }) => sizes === "512x512" && purpose === "maskable"), "manifest: нет maskable-иконки 512x512");
  for (const icon of icons) {
    need(existsSync(resolve(dist, icon.src.replace(/^\//, ""))), `manifest: нет файла иконки ${icon.src}`);
  }
}
need(sw.includes('"url":"index.html"') && !sw.includes("__WB_MANIFEST"), "sw.js: precache-манифест не внедрён");
need(sw.includes('"url":"manifest.webmanifest"'), "sw.js: манифест не включён в precache");
need(/"url":"assets\/noto-sans-cyrillic-ext-400-normal-[^"]+\.woff2"/.test(sw), "sw.js: Noto Sans cyrillic-ext не включён в precache");
need(html.includes('rel="manifest" href="/manifest.webmanifest"'), "index.html: нет ссылки на манифест");
need(html.includes('name="apple-mobile-web-app-capable" content="yes"'), "index.html: нет apple-mobile-web-app-capable");
const appleIcon = html.match(/rel="apple-touch-icon"\s+href="\/([^"]+)"/)?.[1];
need(appleIcon && existsSync(resolve(dist, appleIcon)), "index.html: нет файла apple-touch-icon");

if (errors.length) {
  console.error("check-build: ошибки\n - " + errors.join("\n - "));
  process.exit(1);
}
console.log("check-build: ok");
