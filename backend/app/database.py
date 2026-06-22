from sqlalchemy import create_engine, inspect, text
from sqlalchemy.orm import DeclarativeBase, sessionmaker

from app.config import settings

connect_args = {"check_same_thread": False} if settings.database_url.startswith("sqlite") else {}

engine = create_engine(settings.database_url, connect_args=connect_args)
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)


class Base(DeclarativeBase):
    pass


def apply_migrations() -> None:
    inspector = inspect(engine)
    table_names = inspector.get_table_names()

    if "refresh_tokens" in table_names:
        columns = {column["name"] for column in inspector.get_columns("refresh_tokens")}
        if "remember" not in columns:
            with engine.begin() as connection:
                connection.execute(
                    text("ALTER TABLE refresh_tokens ADD COLUMN remember BOOLEAN NOT NULL DEFAULT 0")
                )

    if "users" in table_names:
        user_columns = {column["name"] for column in inspector.get_columns("users")}
        if "token_version" not in user_columns:
            with engine.begin() as connection:
                connection.execute(
                    text("ALTER TABLE users ADD COLUMN token_version INTEGER NOT NULL DEFAULT 0")
                )


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
