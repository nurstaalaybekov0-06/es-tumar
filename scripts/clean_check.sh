#!/usr/bin/env bash
# Чистая сборка: свежий клон закоммиченного HEAD во временной папке, новый venv, npm ci, все проверки.
# Незакоммиченные изменения не попадают — проверяется ровно то, что в git.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PYTHON_BIN="${PYTHON_BIN:-python3.12}"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/es-clean-XXXXXX")"
trap 'rm -rf "$TMP"' EXIT

echo "==> clone $(git -C "$ROOT" rev-parse --short HEAD) → $TMP"
git clone -q "$ROOT" "$TMP/es"
cd "$TMP/es"

if [[ -d backend ]]; then
  if [[ -z "${PYTHON:-}" ]]; then
    echo "==> backend: новый venv"
    "$PYTHON_BIN" -m venv backend/.venv
    backend/.venv/bin/pip install -q -r backend/requirements-dev.txt
    export PYTHON="$TMP/es/backend/.venv/bin/python"
  fi
  if [[ -z "${TEST_DATABASE_URL+x}" && -f "$ROOT/backend/.env" ]]; then
    TEST_DATABASE_URL="$("$PYTHON" -c '
from dotenv import dotenv_values
from sys import argv

print(dotenv_values(argv[1]).get("TEST_DATABASE_URL") or "")
' "$ROOT/backend/.env")"
    export TEST_DATABASE_URL
  fi
fi
if [[ -f frontend/package-lock.json ]]; then
  echo "==> frontend: npm ci"
  (cd frontend && npm ci --no-audit --no-fund)
fi

./scripts/check.sh
