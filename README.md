# «Эс» — помощник памяти для пожилых и их семей

PWA: тест «Нарисуй часы» с ИИ-разбором, ежедневные занятия, Индекс «Эс» относительно личной нормы,
наблюдения семьи, напоминания, SOS, карточка «Если я потерялся», отчёт для врача.

Источник требований — [`docs/TZ.md`](docs/TZ.md). Ход работ — [`docs/PROGRESS.md`](docs/PROGRESS.md).

## Структура

```
backend/   FastAPI (Python 3.12), SQLAlchemy 2.0 async, Alembic
frontend/  React + Vite + TypeScript (PWA)
ml/        обучение CNN для цифр (отдельный venv)
docs/      ТЗ, прогресс, вопросы, сценарий демо
scripts/   check.sh — все проверки, clean_check.sh — проверка на свежем клоне
```

## Локальный запуск (Mac, Apple Silicon)

```bash
brew install python@3.12 node@22 ffmpeg postgresql@16   # Node ≥ 22.18

# Бэкенд
cd backend
python3.12 -m venv .venv && source .venv/bin/activate
pip install -r requirements-dev.txt
cp .env.example .env          # заполнить DATABASE_URL (и TEST_DATABASE_URL для интеграционных тестов)
alembic upgrade head           # схема БД (все таблицы ТЗ 9 + RLS)
uvicorn app.main:app --reload --port 8000 --no-access-log
# http://localhost:8000/api/health, документация API — http://localhost:8000/docs
```

Фронтенд (в другом терминале):

```bash
cd frontend
npm install
cp .env.example .env.local    # VITE_API_URL, ключи Supabase (publishable)
npm run dev                   # http://localhost:5173
npm run gen:api               # типы API из http://localhost:8000/openapi.json → src/api/schema.d.ts
```

Телефон для проверки камеры и датчиков нужен по HTTPS: `cloudflared tunnel --url http://localhost:5173`
(и такой же туннель для бэкенда) или preview-деплой Vercel (ТЗ 14.2).

## Миграции

```bash
cd backend
alembic upgrade head                                    # применить
alembic revision --autogenerate -m "что изменилось"     # новая миграция из моделей app/models
alembic check                                           # модели = схема (то же проверяет pytest)
```

Начальная миграция включает расширение `pgcrypto`. При откате расширение остаётся доступным для других схем.

## Проверки

```bash
./scripts/check.sh            # ruff, pytest, а для фронтенда — lint, typecheck, test, build
./scripts/clean_check.sh      # то же на свежем клоне закоммиченного HEAD
```

Интеграционные тесты идут, если задан `TEST_DATABASE_URL` (переменная окружения или строка в `backend/.env`).
Укажите отдельную тестовую БД `es_test`: тесты миграций откатывают её до `base`.
Чтобы прогнать только проверки без БД, задайте `TEST_DATABASE_URL=` перед командой.
Для проверки свежего клона с уже установленными зависимостями передайте абсолютный путь к интерпретатору через `PYTHON`.

## Деплой (ТЗ 14.4)

1. **Supabase** (регион Frankfurt): Auth → Email, «Confirm email» выключить на время хакатона, Site URL и Redirect URLs =
   адрес фронта. Storage → приватный bucket `es-private`. Скопировать URL, publishable-ключ, secret-ключ и строку
   **Session pooler** (`…pooler.supabase.com:5432`, IPv4 — прямое подключение работает только по IPv6).
2. **Render**: New Web Service → репозиторий → Root `backend` → Runtime **Docker** → Free. Переменные из
   `backend/.env.example` с `APP_ENV=prod`, `ENABLE_INTERNAL_SCHEDULER=false`, `TELEGRAM_MODE=webhook`.
   Health check: `/api/health`. `backend/Dockerfile` сам применяет миграции (`alembic upgrade head`) при старте.
3. **Vercel**: импорт репозитория → Root `frontend` → Framework Vite → переменные из `frontend/.env.example`,
   `VITE_API_URL=https://<backend>.onrender.com/api`. SPA-rewrite и заголовки — в `frontend/vercel.json`.
4. После деплоя фронта задать на бэкенде `FRONTEND_ORIGINS`, `PUBLIC_FRONTEND_URL`, `PUBLIC_BACKEND_URL`.
5. **cron-job.org**: каждую минуту `POST https://<backend>.onrender.com/api/internal/tick`, заголовок
   `X-Cron-Secret: <CRON_SECRET>`, таймаут 30 с (тик ещё и не даёт Render заснуть).
6. **Telegram**: @BotFather → `/newbot` → токен и username в переменные бэкенда; вебхук ставится при старте.
7. **Демо-данные**: `python -m app.scripts.seed_demo …` (локально с прод-`DATABASE_URL` или через Render Shell).
8. Пройти чек-лист `docs/DEMO.md`.

CI (`.github/workflows/ci.yml`): бэкенд — Python 3.12, ruff, pytest с сервисом `postgres:16`; фронтенд — Node 22,
`npm ci`, lint, typecheck, test, build.

## Переменные окружения

Полный список — `backend/.env.example` (ТЗ 14.1). Секреты только в `.env`, в репозиторий не коммитятся.
В `FRONTEND_ORIGINS` перечислите разрешённые HTTP(S)-адреса через запятую, включая порт при необходимости.
Пустое значение отключает доступ к API из других origin в браузере.
