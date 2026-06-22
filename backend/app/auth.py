import hashlib
import secrets
from datetime import datetime, timedelta, timezone

from fastapi import Depends, HTTPException, Request, Response, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from jose import JWTError, jwt
from passlib.context import CryptContext
from sqlalchemy.orm import Session

from app.config import settings
from app.database import get_db
from app.models import RefreshToken, User

pwd_context = CryptContext(schemes=["bcrypt"], deprecated="auto")
security = HTTPBearer(auto_error=False)

ACCESS_COOKIE = "nc_access_token"
REFRESH_COOKIE = "nc_refresh_token"


def hash_password(password: str) -> str:
    return pwd_context.hash(password)


def verify_password(plain_password: str, hashed_password: str) -> bool:
    return pwd_context.verify(plain_password, hashed_password)


def create_access_token(user: User) -> str:
    expire = datetime.now(timezone.utc) + timedelta(minutes=settings.access_token_expire_minutes)
    payload = {"sub": str(user.id), "exp": expire, "ver": user.token_version}
    return jwt.encode(payload, settings.secret_key, algorithm=settings.algorithm)


def _hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def create_refresh_token(user_id: int, db: Session, remember: bool) -> str:
    raw_token = secrets.token_urlsafe(32)
    if remember:
        expires_at = datetime.now(timezone.utc) + timedelta(days=settings.refresh_token_expire_days)
    else:
        expires_at = datetime.now(timezone.utc) + timedelta(hours=12)

    db.add(
        RefreshToken(
            user_id=user_id,
            token_hash=_hash_token(raw_token),
            remember=remember,
            expires_at=expires_at,
        )
    )
    db.commit()
    return raw_token


def revoke_refresh_token(raw_token: str, db: Session) -> None:
    token_hash = _hash_token(raw_token)
    record = db.query(RefreshToken).filter(RefreshToken.token_hash == token_hash).first()
    if record:
        db.delete(record)
        db.commit()


def revoke_all_refresh_tokens(user_id: int, db: Session) -> None:
    db.query(RefreshToken).filter(RefreshToken.user_id == user_id).delete()
    db.commit()


def cleanup_expired_refresh_tokens(db: Session, user_id: int | None = None) -> None:
    query = db.query(RefreshToken).filter(RefreshToken.expires_at <= datetime.now(timezone.utc))
    if user_id is not None:
        query = query.filter(RefreshToken.user_id == user_id)
    deleted = query.delete(synchronize_session=False)
    if deleted:
        db.commit()


def bump_token_version(user: User, db: Session) -> None:
    user.token_version += 1
    db.add(user)
    db.commit()
    db.refresh(user)


def verify_refresh_token(raw_token: str, db: Session) -> tuple[User, bool] | None:
    token_hash = _hash_token(raw_token)
    record = (
        db.query(RefreshToken)
        .filter(RefreshToken.token_hash == token_hash, RefreshToken.expires_at > datetime.now(timezone.utc))
        .first()
    )
    if not record:
        return None
    user = db.get(User, record.user_id)
    if not user:
        return None
    return user, record.remember


def set_auth_cookies(response: Response, access_token: str, refresh_token: str, remember: bool) -> None:
    response.set_cookie(
        key=ACCESS_COOKIE,
        value=access_token,
        httponly=True,
        secure=settings.effective_cookie_secure,
        samesite="lax",
        max_age=settings.access_token_expire_minutes * 60,
        path="/",
    )
    refresh_kwargs = {
        "key": REFRESH_COOKIE,
        "value": refresh_token,
        "httponly": True,
        "secure": settings.effective_cookie_secure,
        "samesite": "lax",
        "path": "/",
    }
    if remember:
        refresh_kwargs["max_age"] = settings.refresh_token_expire_days * 86400
    response.set_cookie(**refresh_kwargs)


def clear_auth_cookies(response: Response) -> None:
    cookie_kwargs = {
        "path": "/",
        "samesite": "lax",
        "secure": settings.effective_cookie_secure,
        "httponly": True,
    }
    response.delete_cookie(ACCESS_COOKIE, **cookie_kwargs)
    response.delete_cookie(REFRESH_COOKIE, **cookie_kwargs)


def _user_from_access_token(token: str, db: Session) -> User | None:
    try:
        payload = jwt.decode(token, settings.secret_key, algorithms=[settings.algorithm])
        user_id = payload.get("sub")
        token_version = payload.get("ver")
        if user_id is None or token_version is None:
            return None
    except JWTError:
        return None

    user = db.get(User, int(user_id))
    if user is None or int(token_version) != user.token_version:
        return None
    return user


def get_user_from_access_cookie(request: Request, db: Session) -> User | None:
    token = request.cookies.get(ACCESS_COOKIE)
    if not token:
        return None
    return _user_from_access_token(token, db)


def _extract_token(
    request: Request,
    credentials: HTTPAuthorizationCredentials | None,
) -> str | None:
    if credentials:
        return credentials.credentials
    return request.cookies.get(ACCESS_COOKIE)


def get_current_user(
    request: Request,
    credentials: HTTPAuthorizationCredentials | None = Depends(security),
    db: Session = Depends(get_db),
) -> User:
    credentials_exception = HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Недействительный или просроченный токен",
        headers={"WWW-Authenticate": "Bearer"},
    )

    token = _extract_token(request, credentials)
    if not token:
        raise credentials_exception

    user = _user_from_access_token(token, db)
    if user is None:
        raise credentials_exception

    return user
