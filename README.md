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
brew install python@3.12 node@22 ffmpeg
export PATH="$(brew --prefix node@22)/bin:$PATH"
node --version  # Node 22.22.2 или новее в ветке 22.x
```

Для локальной БД установите Postgres 16 и создайте две отдельные базы.

```bash
brew install postgresql@16
brew services start postgresql@16
export PATH="$(brew --prefix postgresql@16)/bin:$PATH"
createdb es_dev
createdb es_test
```

В `backend/.env` задайте `DATABASE_URL=postgresql+asyncpg://<пользователь_macOS>@localhost:5432/es_dev` для
локальной БД или URL **Session pooler** для Supabase. Для тестов задайте `TEST_DATABASE_URL` с адресом `es_test`.

```bash
cd backend
python3.12 -m venv .venv && source .venv/bin/activate
pip install -r requirements-dev.txt
cp .env.example .env           # отредактировать по инструкции выше
alembic upgrade head
uvicorn app.main:app --reload --port 8000 --no-access-log
```

По адресу `http://localhost:8000/api/health` проверьте поля `status` и `db` со значением `ok`. Документация API
доступна на `http://localhost:8000/docs`.

Запустите фронтенд в отдельном терминале из корня репозитория.

```bash
export PATH="$(brew --prefix node@22)/bin:$PATH"
cd frontend
npm ci
cp .env.example .env.local
npm run gen:api               # с запущенным бэкендом, типы пишутся в src/api/schema.d.ts
npm run dev                   # http://localhost:5173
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
Чтобы использовать готовый Python venv при проверке свежего клона, передайте абсолютный путь к его интерпретатору
через `PYTHON`. Фронтенд в свежем клоне устанавливается через `npm ci`.

## Деплой (ТЗ 14.4)

1. **Supabase** (регион Frankfurt): Auth → Email, «Confirm email» выключить на время хакатона, Site URL и Redirect URLs =
   адрес фронта. Storage → приватный bucket `es-private`. Скопировать URL, publishable-ключ, secret-ключ и строку
   **Session pooler** (`…pooler.supabase.com:5432`, IPv4 — прямое подключение работает только по IPv6).
2. **Render**: New Web Service → репозиторий → Root `backend` → Runtime **Docker** → Free. Переменные из
   `backend/.env.example` с `APP_ENV=prod`, `ENABLE_INTERNAL_SCHEDULER=false`, `TELEGRAM_MODE=webhook`.
   Health check: `/api/health`. `backend/Dockerfile` сам применяет миграции (`alembic upgrade head`) при старте.
   **Обязательно** задайте `FORWARDED_ALLOW_IPS` — IP/CIDR прокси Render (см. `backend/.env.example`), иначе лимит
   гостевой оценки 30/ч будет общим для всех посетителей.
3. **Vercel**: импорт репозитория → Root `frontend` → Framework Vite → переменные из `frontend/.env.example`,
   `VITE_API_URL=https://<backend>.onrender.com/api`. `engines.node` в `frontend/package.json` выбирает ветку Node 22.x.
   Проверьте в логе сборки, что версия не ниже 22.22.2. SPA-rewrite и заголовки настроены в `frontend/vercel.json`.
4. После деплоя фронта задать на бэкенде `FRONTEND_ORIGINS`, `PUBLIC_FRONTEND_URL`, `PUBLIC_BACKEND_URL`.
   Проверить `/api/health` на Render, открыть `/` на телефоне и переключить ru/ky. На Vercel открыть `/privacy`
   напрямую и проверить, что `/sw.js`, `/manifest.webmanifest` и `/icons/pwa-192x192.png` отдаются как файлы.

После реализации планировщика, Telegram-бота и демо-данных завершите настройку по ТЗ 14.4.

5. **cron-job.org**: каждую минуту `POST https://<backend>.onrender.com/api/internal/tick`, заголовок
   `X-Cron-Secret: <CRON_SECRET>`, таймаут 30 с (тик ещё и не даёт Render заснуть).
6. **Telegram**: @BotFather → `/newbot` → токен и username в переменные бэкенда; вебхук ставится при старте.
7. **Демо-данные**: из `backend/` с прод-`DATABASE_URL` или в Render Shell запустить
   `python -m app.scripts.seed_demo --email demo@es.kg --password "$DEMO_PASSWORD" --days 120`.
8. Пройти чек-лист `docs/DEMO.md` после его добавления в фазе 9.

CI (`.github/workflows/ci.yml`): бэкенд — Python 3.12, ruff, pytest с сервисом `postgres:16`; фронтенд — Node 22,
`npm ci`, lint, typecheck, test, build.

## Переменные окружения

- **Бэкенд.** Для локального запуска скопируйте переменные из [backend/.env.example](backend/.env.example) в
  `backend/.env`, на деплое задайте их в Render. `DATABASE_URL` задаёт основную БД, `TEST_DATABASE_URL` — отдельную
  БД для тестов. В `FRONTEND_ORIGINS` перечислите разрешённые HTTP(S) origin через запятую, включая порт при необходимости.
  Пустое значение отключает доступ к API из других origin в браузере.
- **Фронтенд.** Используйте [frontend/.env.example](frontend/.env.example) как шаблон для `frontend/.env.local`
  и окружения Vercel. `VITE_API_URL` содержит префикс `/api`. `VITE_SUPABASE_URL` определяет проект Supabase,
  сохранённую сессию которого учитывает редирект. `VITE_SUPABASE_PUBLISHABLE_KEY` — публичный ключ. Все `VITE_*`
  доступны в бандле браузера. Секреты задавайте в окружении бэкенда.
