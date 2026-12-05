import { describe, expect, it } from "vitest";

import vercel from "../../vercel.json";

const rewrites = vercel.rewrites.map(({ source, destination }) => ({
  matches: new RegExp(`^${source}$`),
  destination,
}));

describe("Vercel SPA (ТЗ 14.2)", () => {
  it.each(["/", "/app", "/family/settings", "/found/token", "/app/unknown"])("%s получает index.html", (path) => {
    expect(rewrites.find(({ matches }) => matches.test(path))?.destination).toBe("/index.html");
  });

  it.each([
    "/sw.js",
    "/manifest.webmanifest",
    "/assets/index.js",
    "/icons/apple-touch-icon-180x180.png",
    "/assets/missing.js",
    "/icons/missing.png",
    "/models/weights.json",
    "/audio/ky/chime.mp3",
    "/scene/speech-scene.png",
    "/demo/tumar-3d.html",
  ])("%s не переписывается на HTML", (path) => {
    expect(rewrites.some(({ matches }) => matches.test(path))).toBe(false);
  });
});
