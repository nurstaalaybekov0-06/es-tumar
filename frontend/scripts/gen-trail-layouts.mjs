// Генерирует 10 раскладок «Соедини по порядку» (ТЗ 8.4.3): 12 кругов диаметром 64 px в поле 340×520,
// расстояние между центрами ≥ 1.6 диаметра, длина пути 1→12 в пределах ±10 % от целевой (медиана кандидатов).
// Запуск: node scripts/gen-trail-layouts.mjs > src/elder/games/trailLayouts.json
const BOX = { width: 340, height: 520 };
const D = 64;
const MIN = 1.6 * D;
const MARGIN = D / 2 + 4;
const COUNT = 12;

let seed = 20261201;
function random() {
  // mulberry32 — воспроизводимо
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

function candidate() {
  for (let tries = 0; tries < 5000; tries++) {
    const points = [];
    let guard = 0;
    while (points.length < COUNT && guard++ < 2000) {
      const p = {
        x: Math.round(MARGIN + random() * (BOX.width - 2 * MARGIN)),
        y: Math.round(MARGIN + random() * (BOX.height - 2 * MARGIN)),
      };
      if (points.every((q) => Math.hypot(p.x - q.x, p.y - q.y) >= MIN)) points.push(p);
    }
    if (points.length === COUNT) return points;
  }
  throw new Error("no layout");
}

const length = (pts) => pts.slice(1).reduce((s, p, i) => s + Math.hypot(p.x - pts[i].x, p.y - pts[i].y), 0);
const pool = Array.from({ length: 400 }, candidate);
const lengths = pool.map(length).sort((a, b) => a - b);
const target = Math.round(lengths[Math.floor(lengths.length / 2)]);
const layouts = pool.filter((pts) => Math.abs(length(pts) - target) <= 0.1 * target).slice(0, 10);
if (layouts.length < 10) throw new Error("not enough layouts");
process.stdout.write(JSON.stringify({ box: BOX, diameter: D, target_length: target, layouts }, null, 1) + "\n");
