import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.database import Base, get_db
from app.limiter import limiter
from app.main import app


@pytest.fixture(autouse=True)
def disable_rate_limit():
    limiter.enabled = False
    yield
    limiter.enabled = True


@pytest.fixture()
def client():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
    Base.metadata.create_all(bind=engine)

    def override_get_db():
        db = TestingSessionLocal()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override_get_db
    with TestClient(app) as test_client:
        yield test_client
    app.dependency_overrides.clear()
    Base.metadata.drop_all(bind=engine)


def _register(client: TestClient, email: str, username: str, password: str = "Strong1pass"):
    return client.post(
        "/auth/register",
        json={"email": email, "username": username, "password": password},
    )


def test_register_and_me(client):
    response = _register(client, "user@example.com", "testuser")
    assert response.status_code == 201
    data = response.json()
    assert "access_token" not in data
    assert data["user"]["email"] == "user@example.com"

    me = client.get("/auth/me")
    assert me.status_code == 200
    assert me.json()["username"] == "testuser"


def test_weak_password_rejected(client):
    response = _register(client, "weak@example.com", "weakuser", password="weak")
    assert response.status_code == 422
    assert "8" in response.json()["detail"]


def test_password_without_digit_rejected(client):
    response = _register(client, "nodigit@example.com", "nodigit", password="Strongpass")
    assert response.status_code == 422
    assert "цифру" in response.json()["detail"]


def test_duplicate_email_message(client):
    _register(client, "dup@example.com", "userone")
    response = _register(client, "dup@example.com", "usertwo")
    assert response.status_code == 400
    assert response.json()["detail"] == "Email уже занят"


def test_duplicate_username_message(client):
    _register(client, "one@example.com", "sameuser")
    response = _register(client, "two@example.com", "sameuser")
    assert response.status_code == 400
    assert response.json()["detail"] == "Имя пользователя уже занято"


def test_login_and_logout_invalidates_access_token(client):
    _register(client, "logout@example.com", "logoutuser")
    access_cookie = client.cookies.get("nc_access_token")

    logout = client.post("/auth/logout")
    assert logout.status_code == 204

    me = client.get("/auth/me", cookies={"nc_access_token": access_cookie})
    assert me.status_code == 401


def test_protected_route_requires_auth(client):
    response = client.get("/chats")
    assert response.status_code == 401


def test_login_revokes_previous_refresh_session(client):
    first = _register(client, "session@example.com", "sessionuser")
    assert first.status_code == 201
    old_refresh = client.cookies.get("nc_refresh_token")

    login = client.post(
        "/auth/login",
        json={"email": "session@example.com", "password": "Strong1pass", "remember": True},
    )
    assert login.status_code == 200

    refresh_old = client.post("/auth/refresh", cookies={"nc_refresh_token": old_refresh})
    assert refresh_old.status_code == 401


def test_login_success(client):
    _register(client, "login@example.com", "loginuser")
    client.cookies.clear()

    response = client.post(
        "/auth/login",
        json={"email": "login@example.com", "password": "Strong1pass", "remember": False},
    )
    assert response.status_code == 200
    assert response.json()["user"]["username"] == "loginuser"
    assert client.cookies.get("nc_access_token")
    assert client.cookies.get("nc_refresh_token")

    me = client.get("/auth/me")
    assert me.status_code == 200


def test_login_wrong_password(client):
    _register(client, "wrong@example.com", "wronguser")
    client.cookies.clear()

    response = client.post(
        "/auth/login",
        json={"email": "wrong@example.com", "password": "Wrong1pass", "remember": False},
    )
    assert response.status_code == 401
    assert response.json()["detail"] == "Неверный email или пароль"


def test_refresh_rotates_tokens(client):
    _register(client, "refresh@example.com", "refreshuser")
    old_refresh = client.cookies.get("nc_refresh_token")

    response = client.post("/auth/refresh")
    assert response.status_code == 200
    assert response.json()["user"]["email"] == "refresh@example.com"
    new_refresh = client.cookies.get("nc_refresh_token")
    assert new_refresh
    assert new_refresh != old_refresh

    stale = client.post("/auth/refresh", cookies={"nc_refresh_token": old_refresh})
    assert stale.status_code == 401

    me = client.get("/auth/me")
    assert me.status_code == 200


def test_logout_with_access_cookie_only(client):
    _register(client, "accessonly@example.com", "accessonly")
    access_cookie = client.cookies.get("nc_access_token")
    client.cookies.clear()

    logout = client.post("/auth/logout", cookies={"nc_access_token": access_cookie})
    assert logout.status_code == 204

    me = client.get("/auth/me", cookies={"nc_access_token": access_cookie})
    assert me.status_code == 401


def test_password_over_72_bytes_rejected(client):
    long_pass = "Aa1" + "x" * 70
    assert len(long_pass.encode("utf-8")) == 73
    response = _register(client, "long@example.com", "longuser", password=long_pass)
    assert response.status_code == 422
    assert "72" in response.json()["detail"]


def test_bearer_token_auth(client):
    _register(client, "bearer@example.com", "beareruser")
    access = client.cookies.get("nc_access_token")
    client.cookies.clear()

    me = client.get("/auth/me", headers={"Authorization": f"Bearer {access}"})
    assert me.status_code == 200
    assert me.json()["username"] == "beareruser"


def test_register_then_create_chat(client):
    _register(client, "chat@example.com", "chatuser")
    chats = client.get("/chats")
    assert chats.status_code == 200
    assert chats.json() == []

    created = client.post("/chats", json={"title": "Тест"})
    assert created.status_code == 201
    assert created.json()["title"] == "Тест"
