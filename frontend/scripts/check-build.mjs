// Проверка результата `npm run build`: Service Worker, манифест, иконки (ТЗ 14.2).
// Лимиты размеров бандлов (ТЗ 13) добавляются сюда в фазе 9; страница нашедшего — уже сейчас (задача 5.5).
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { gzipSync } from "node:zlib";

/** Страница нашедшего открывается у незнакомого человека на мобильном интернете (ТЗ 8.17.2, 13). */
const FOUND_PAGE_GZIP_LIMIT = 60 * 1024;
/** Тяжёлые модули, которых не должно быть в чанке страницы нашедшего. */
const FOUND_PAGE_FORBIDDEN = /^(supabase|LineChart|ReferenceArea|ReferenceLine|leaflet|face-api|qrcode)/i;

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

// Чанк страницы нашедшего и всё, что он подтягивает сверх общего входного чанка.
const entry = html.match(/<script type="module"[^>]*src="\/assets\/([^"]+\.js)"/)?.[1];
const foundChunk = existsSync(assets) && readdirSync(assets).find((name) => /^FoundPage-.+\.js$/.test(name));
if (need(entry, "index.html: не найден входной чанк") && need(foundChunk, "страница нашедшего не выделена в отдельный чанк")) {
  const seen = new Set();
  const queue = [foundChunk];
  while (queue.length) {
    const name = queue.pop();
    if (seen.has(name) || name === entry) continue;
    seen.add(name);
    const code = readFileSync(resolve(assets, name), "utf8");
    // Только статические импорты: динамические грузятся по действию, а не при открытии страницы.
    for (const [, dep] of code.matchAll(/(?:from|import)\s*"\.\/([^"]+\.js)"/g)) queue.push(dep);
  }
  let gzip = 0;
  for (const name of seen) {
    need(!FOUND_PAGE_FORBIDDEN.test(name), `страница нашедшего тянет тяжёлый модуль ${name}`);
    gzip += gzipSync(readFileSync(resolve(assets, name))).length;
  }
  need(gzip <= FOUND_PAGE_GZIP_LIMIT, `страница нашедшего: ${(gzip / 1024).toFixed(1)} КБ gzip > 60 КБ`);
  console.log(`check-build: страница нашедшего ${(gzip / 1024).toFixed(1)} КБ gzip (${seen.size} чанков сверх входного)`);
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
