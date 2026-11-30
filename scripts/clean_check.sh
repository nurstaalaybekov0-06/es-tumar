#!/usr/bin/env bash
# Чистая сборка: свежий клон закоммиченного HEAD во временной папке, новый venv, npm ci, все проверки.
# Незакоммиченные изменения не попадают — проверяется ровно то, что в git.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PYTHON_BIN="${PYTHON_BIN:-python3.12}"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/es-clean-XXXXXX")"
trap 'rm -rf "$TMP"' EXIT

if [[ -z "${TEST_DATABASE_URL:-}" && -f "$ROOT/backend/.env" ]]; then
  TEST_DATABASE_URL="$(grep '^TEST_DATABASE_URL=' "$ROOT/backend/.env" | head -1 | cut -d= -f2-)"
fi
export TEST_DATABASE_URL="${TEST_DATABASE_URL:-}"

echo "==> clone $(git -C "$ROOT" rev-parse --short HEAD) → $TMP"
git clone -q "$ROOT" "$TMP/es"
cd "$TMP/es"

if [[ -d backend ]]; then
  echo "==> backend: новый venv"
  "$PYTHON_BIN" -m venv backend/.venv
  backend/.venv/bin/pip install -q --upgrade pip
  backend/.venv/bin/pip install -q -r backend/requirements-dev.txt
fi
if [[ -f frontend/package-lock.json ]]; then
  echo "==> frontend: npm ci"
  (cd frontend && npm ci --no-audit --no-fund)
fi

./scripts/check.sh
