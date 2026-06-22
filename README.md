# NeuroChat

Чат с локальной моделью через LM Studio. Фронт лежит в `frontend/`, бэкенд в `backend/`. Запускается одним сервером — FastAPI отдаёт и статику, и API.

## Запуск

```bash
cd backend
python3 -m venv .venv
source .venv/bin/activate          # Windows: .venv\Scripts\activate
pip install -r requirements.txt
cp .env.example .env               # если .env ещё нет
uvicorn app.main:app --reload --port 8000
```

Сайт: http://localhost:8000  
Документация API: http://localhost:8000/docs

Перед чатом с моделью включите в LM Studio **Local Server** (порт 1234). Если модель называется не `local-model`, поправьте `LM_STUDIO_MODEL` в `backend/.env`.

## Страницы

- `/` — вход
- `/register.html` — регистрация
- `/chat.html` — чат

Пароль при регистрации: от 8 символов, буквы разного регистра и хотя бы одна цифра.

## Тесты

```bash
cd backend
source .venv/bin/activate
pytest
```

Подробности по бэкенду — в `backend/README.md`, по фронту — в `frontend/README.md`.
