from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.auth import (
    REFRESH_COOKIE,
    bump_token_version,
    cleanup_expired_refresh_tokens,
    clear_auth_cookies,
    create_access_token,
    create_refresh_token,
    get_current_user,
    get_user_from_access_cookie,
    hash_password,
    revoke_all_refresh_tokens,
    revoke_refresh_token,
    set_auth_cookies,
    verify_password,
    verify_refresh_token,
)
from app.database import get_db
from app.limiter import limiter
from app.models import User
from app.schemas import TokenResponse, UserLogin, UserRegister, UserResponse

router = APIRouter(prefix="/auth", tags=["auth"])


def _issue_tokens(response: Response, user: User, db: Session, remember: bool) -> TokenResponse:
    access_token = create_access_token(user)
    refresh_token = create_refresh_token(user.id, db, remember)
    set_auth_cookies(response, access_token, refresh_token, remember)
    return TokenResponse(user=UserResponse.model_validate(user))


def _duplicate_user_message(email_taken: bool, username_taken: bool) -> str:
    if email_taken and username_taken:
        return "Email и имя пользователя уже заняты"
    if email_taken:
        return "Email уже занят"
    return "Имя пользователя уже занято"


@router.post("/register", response_model=TokenResponse, status_code=status.HTTP_201_CREATED)
@limiter.limit("5/minute")
def register(request: Request, payload: UserRegister, response: Response, db: Session = Depends(get_db)):
    email_taken = db.query(User).filter(User.email == payload.email).first()
    username_taken = db.query(User).filter(User.username == payload.username).first()
    if email_taken or username_taken:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=_duplicate_user_message(bool(email_taken), bool(username_taken)),
        )

    user = User(
        email=payload.email,
        username=payload.username,
        hashed_password=hash_password(payload.password),
    )
    db.add(user)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        email_taken = db.query(User).filter(User.email == payload.email).first()
        username_taken = db.query(User).filter(User.username == payload.username).first()
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=_duplicate_user_message(bool(email_taken), bool(username_taken)),
        ) from None
    db.refresh(user)

    cleanup_expired_refresh_tokens(db, user.id)
    return _issue_tokens(response, user, db, remember=True)


@router.post("/login", response_model=TokenResponse)
@limiter.limit("5/minute")
def login(request: Request, payload: UserLogin, response: Response, db: Session = Depends(get_db)):
    user = db.query(User).filter(User.email == payload.email).first()
    if not user or not verify_password(payload.password, user.hashed_password):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Неверный email или пароль",
        )

    cleanup_expired_refresh_tokens(db, user.id)
    revoke_all_refresh_tokens(user.id, db)

    remember = payload.remember
    return _issue_tokens(response, user, db, remember=remember)


@router.post("/refresh", response_model=TokenResponse)
@limiter.limit("10/minute")
def refresh(request: Request, response: Response, db: Session = Depends(get_db)):
    raw_refresh = request.cookies.get(REFRESH_COOKIE)
    if not raw_refresh:
        clear_auth_cookies(response)
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Сессия истекла",
        )

    result = verify_refresh_token(raw_refresh, db)
    if not result:
        clear_auth_cookies(response)
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Сессия истекла",
        )

    user, remember = result
    cleanup_expired_refresh_tokens(db, user.id)
    revoke_refresh_token(raw_refresh, db)
    return _issue_tokens(response, user, db, remember=remember)


@router.post("/logout", status_code=status.HTTP_204_NO_CONTENT)
def logout(request: Request, response: Response, db: Session = Depends(get_db)):
    user = None
    raw_refresh = request.cookies.get(REFRESH_COOKIE)
    if raw_refresh:
        result = verify_refresh_token(raw_refresh, db)
        revoke_refresh_token(raw_refresh, db)
        if result:
            user, _ = result

    if user is None:
        user = get_user_from_access_cookie(request, db)

    if user:
        bump_token_version(user, db)

    clear_auth_cookies(response)


@router.get("/me", response_model=UserResponse)
def me(current_user: User = Depends(get_current_user)):
    return UserResponse.model_validate(current_user)
