// Типы API из схемы бэкенда без запуска сервера.
//   npm run gen:api:offline          — перегенерировать src/api/schema.d.ts
//   npm run gen:api:offline -- --check — проверить актуальность файла
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve, sep } from "node:path";

const root = resolve(import.meta.dirname, "..");
const backend = resolve(root, "../backend");
const cache = resolve(root, ".cache");
const target = resolve(root, "src/api/schema.d.ts");
const pythonSetting = process.env.PYTHON || resolve(backend, ".venv/bin/python");
const python = pythonSetting.includes(sep) ? resolve(pythonSetting) : pythonSetting;

// Сохраняем порядок ключей FastAPI, чтобы результат совпадал с `npm run gen:api`.
// DEV_TOOLS выключен, схема описывает API обычного приложения.
const exportOpenApi = `
import json
from app.config import Settings
from app.main import create_app

print(json.dumps(create_app(Settings(_env_file=None, DEV_TOOLS=False)).openapi(), ensure_ascii=False))
`;

function run(stage, command, args, options) {
  const result = spawnSync(command, args, { encoding: "utf8", maxBuffer: 32 * 1024 * 1024, ...options });
  if (result.status !== 0) {
    const details = result.error?.message || result.stderr.trim() || result.stdout.trim() || result.signal;
    throw new Error(`${stage}${details ? `\n${details}` : ""}`);
  }
  return result.stdout;
}

function generate(check) {
  mkdirSync(cache, { recursive: true });
  const temp = mkdtempSync(resolve(cache, "gen-api-"));
  try {
    const specPath = resolve(temp, "openapi.json");
    const out = resolve(temp, "schema.d.ts");
    // Запуск из временной папки исключает влияние backend/.env и настроек окружения приложения.
    const spec = run(`не удалось получить OpenAPI (${python}); проверьте PYTHON и зависимости бэкенда`,
      python, ["-c", exportOpenApi], {
        cwd: temp,
        env: { PATH: process.env.PATH, PYTHONPATH: backend, PYTHONIOENCODING: "utf-8" },
      });
    writeFileSync(specPath, spec);

    const require = createRequire(import.meta.url);
    const cli = resolve(dirname(require.resolve("openapi-typescript/package.json")), "bin/cli.js");
    run("ошибка openapi-typescript", process.execPath, [cli, specPath, "-o", out], { cwd: root });

    if (check) {
      if (!existsSync(target) || readFileSync(out, "utf8") !== readFileSync(target, "utf8").replace(/\r\n/g, "\n")) {
        throw new Error("src/api/schema.d.ts отсутствует или устарел — выполните `npm run gen:api:offline` и закоммитьте файл");
      }
      console.log("gen-api: schema.d.ts актуален");
    } else {
      renameSync(out, target);
      console.log(`gen-api: ${target}`);
    }
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

try {
  const args = process.argv.slice(2);
  const check = args.length === 1 && args[0] === "--check";
  if (args.length && !check) throw new Error("использование: npm run gen:api:offline -- [--check]");
  generate(check);
} catch (error) {
  console.error(`gen-api: ${error.message}`);
  process.exitCode = 1;
}
