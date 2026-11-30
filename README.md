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
brew install python@3.12 node@22 ffmpeg postgresql@16

# Бэкенд
cd backend
python3.12 -m venv .venv && source .venv/bin/activate
pip install -r requirements-dev.txt
cp .env.example .env          # заполнить DATABASE_URL (и TEST_DATABASE_URL для интеграционных тестов)
alembic upgrade head           # схема БД (все таблицы ТЗ 9 + RLS)
uvicorn app.main:app --reload --port 8000 --no-access-log
# http://localhost:8000/api/health, документация API — http://localhost:8000/docs
```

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

## Переменные окружения

Полный список — `backend/.env.example` (ТЗ 14.1). Секреты только в `.env`, в репозиторий не коммитятся.
В `FRONTEND_ORIGINS` перечислите разрешённые HTTP(S)-адреса через запятую, включая порт при необходимости.
Пустое значение отключает доступ к API из других origin в браузере.
