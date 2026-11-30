// Типы API из схемы бэкенда без запуска сервера (CLAUDE.md: типы — только из schema.d.ts).
//   node scripts/gen-api-offline.mjs          — перегенерировать src/api/schema.d.ts
//   node scripts/gen-api-offline.mjs --check  — упасть, если schema.d.ts устарел относительно бэкенда
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const backend = resolve(root, "../backend");
const python = process.env.PYTHON || resolve(backend, ".venv/bin/python");
const check = process.argv.includes("--check");
const target = resolve(root, "src/api/schema.d.ts");

if (!existsSync(python)) {
  console.error(`gen-api: нет Python бэкенда (${python}); задайте PYTHON`);
  process.exit(check ? 0 : 1);
}
mkdirSync(resolve(root, ".cache"), { recursive: true });
const specPath = resolve(root, ".cache/openapi.json");
const spec = execFileSync(python, ["-m", "app.scripts.export_openapi"], {
  cwd: backend,
  env: { ...process.env, TEST_DATABASE_URL: "" },
  maxBuffer: 32 * 1024 * 1024,
});
writeFileSync(specPath, spec);

const out = check ? resolve(root, ".cache/schema.check.d.ts") : target;
execFileSync(resolve(root, "node_modules/.bin/openapi-typescript"), [specPath, "-o", out], { stdio: "ignore" });

if (check) {
  const fresh = readFileSync(out, "utf8");
  const current = existsSync(target) ? readFileSync(target, "utf8") : "";
  if (fresh !== current) {
    console.error("gen-api: src/api/schema.d.ts устарел — выполните `npm run gen:api:offline` и закоммитьте");
    process.exit(1);
  }
  console.log("gen-api: schema.d.ts актуален");
} else {
  console.log(`gen-api: ${out}`);
}
