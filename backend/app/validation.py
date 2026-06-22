from fastapi.exceptions import RequestValidationError

_PYDANTIC_MSG_RU = {
    "String should have at least 8 characters": "Пароль должен содержать минимум 8 символов",
    "String should have at least 3 characters": "Имя пользователя должно содержать минимум 3 символа",
    "String should have at least 1 character": "Поле не может быть пустым",
    "String should have at most 100 characters": "Имя пользователя не должно превышать 100 символов",
    "String should have at most 128 characters": "Пароль не должен превышать 128 символов",
    "value is not a valid email address": "Введите корректный email",
}


def format_validation_error(exc: RequestValidationError) -> str:
    messages: list[str] = []
    for err in exc.errors():
        msg = err.get("msg", "Некорректные данные")
        if msg.startswith("Value error, "):
            msg = msg[len("Value error, ") :]
        else:
            msg = _PYDANTIC_MSG_RU.get(msg, msg)
        messages.append(msg)
    return messages[0] if len(messages) == 1 else "; ".join(messages)
