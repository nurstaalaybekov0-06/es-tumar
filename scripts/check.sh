#!/usr/bin/env bash
# Все проверки проекта: бэкенд (ruff, pytest) и фронтенд (lint, typecheck, test, build).
# Интеграционные тесты API запускаются, если задан TEST_DATABASE_URL (или он есть в backend/.env).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
step() { printf '\n\033[1m==> %s\033[0m\n' "$*"; }

if [[ -d "$ROOT/backend" ]]; then
  cd "$ROOT/backend"
  PY="${PYTHON:-.venv/bin/python}"
  [[ "$PY" == /* ]] || PY="$PWD/$PY"
  if [[ ! -x "$PY" ]]; then
    echo "Нет venv: cd backend && python3.12 -m venv .venv && .venv/bin/pip install -r requirements-dev.txt" >&2
    exit 1
  fi
  step "backend: ruff check"
  "$PY" -m ruff check .
  step "backend: ruff format --check"
  "$PY" -m ruff format --check .
  step "backend: pytest"
  "$PY" -m pytest -q
fi

if [[ -d "$ROOT/frontend" && -f "$ROOT/frontend/package.json" ]]; then
  cd "$ROOT/frontend"
  if [[ ! -d node_modules ]]; then
    step "frontend: npm ci"
    npm ci
  fi
  step "frontend: schema.d.ts = схема API бэкенда"
  PYTHON="${PY:-${PYTHON:-}}" node scripts/gen-api-offline.mjs --check
  step "frontend: lint";      npm run lint
  step "frontend: typecheck"; npm run typecheck
  step "frontend: test";      npm test
  step "frontend: build";     npm run build
  step "frontend: проверка сборки (SW, манифест, иконки)"
  node scripts/check-build.mjs
fi

printf '\n\033[1;32mВсе проверки пройдены\033[0m\n'
