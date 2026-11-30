"""Печать OpenAPI-схемы без запуска сервера: `python -m app.scripts.export_openapi > openapi.json`.

Фронтенд генерирует из неё типы (`npm run gen:api:offline`), когда бэкенд не запущен.
"""

from __future__ import annotations

import json
import sys

from app.config import Settings
from app.main import create_app


def main() -> None:
    app = create_app(Settings(_env_file=None, DEV_TOOLS=False))  # type: ignore[call-arg]
    json.dump(app.openapi(), sys.stdout, ensure_ascii=False, indent=2, sort_keys=True)
    sys.stdout.write("\n")


if __name__ == "__main__":
    main()
