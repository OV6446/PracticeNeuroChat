# Backend

FastAPI + SQLite. Раздаёт фронт из `../frontend`.

## Запуск

```bash
cd backend
source .venv/bin/activate
uvicorn app.main:app --reload --port 8000
```

Swagger: http://localhost:8000/docs

## LM Studio

Запустите Local Server на порту 1234. Имя модели — в `.env`, ключ `LM_STUDIO_MODEL`.

## Авторизация

Токены в HttpOnly cookies (`nc_access_token`, `nc_refresh_token`). В JSON они не отдаются. Можно ещё слать `Authorization: Bearer ...`.

С фронта все запросы идут с `credentials: "include"`.

«Запомнить меня» влияет только на срок refresh-токена: 30 дней или до закрытия браузера.

## .env

Скопируйте `.env.example` в `.env`. Для деплоя смените `SECRET_KEY`, поставьте `ENVIRONMENT=production` и `COOKIE_SECURE=true`.

Остальное обычно трогать не нужно: SQLite, CORS для localhost, LM Studio на 1234.

## Где что лежит

- `app/main.py` — вход в приложение
- `app/auth.py`, `app/routers/auth.py` — JWT, login/register
- `app/routers/chats.py` — чаты и сообщения
- `app/lm_studio.py` — запросы к модели
