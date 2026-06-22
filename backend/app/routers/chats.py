import asyncio
import json

from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.responses import StreamingResponse
from sqlalchemy.orm import Session

from app.auth import get_current_user
from app.database import get_db
from app.lm_studio import get_lm_studio_response, messages_to_payload, stream_lm_studio_response
from app.models import Chat, Message, User
from app.schemas import (
    ChatCreate,
    ChatDetail,
    ChatSummary,
    ChatUpdate,
    MessageCreate,
    MessageResponse,
    SendMessageResponse,
)

router = APIRouter(prefix="/chats", tags=["chats"])


def _get_user_chat(chat_id: int, user_id: int, db: Session) -> Chat:
    chat = db.query(Chat).filter(Chat.id == chat_id, Chat.user_id == user_id).first()
    if not chat:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Чат не найден")
    return chat


def _rollback_message_turn(
    db: Session,
    chat_id: int,
    user_message_id: int,
    restore_title: str | None = None,
) -> None:
    """Удаляет сообщение пользователя и ответ ассистента после остановки генерации."""
    user_message = (
        db.query(Message)
        .filter(Message.id == user_message_id, Message.chat_id == chat_id, Message.role == "user")
        .first()
    )
    if not user_message:
        return

    user_created_at = user_message.created_at
    db.delete(user_message)

    assistants = (
        db.query(Message)
        .filter(
            Message.chat_id == chat_id,
            Message.created_at > user_created_at,
            Message.role == "assistant",
        )
        .order_by(Message.created_at)
        .all()
    )
    for assistant in assistants:
        db.delete(assistant)

    if restore_title is not None:
        db.query(Chat).filter(Chat.id == chat_id).update({"title": restore_title})

    db.commit()


@router.get("", response_model=list[ChatSummary])
def list_chats(current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    chats = (
        db.query(Chat)
        .filter(Chat.user_id == current_user.id)
        .order_by(Chat.updated_at.desc())
        .all()
    )
    return [ChatSummary.model_validate(chat) for chat in chats]


@router.post("", response_model=ChatSummary, status_code=status.HTTP_201_CREATED)
def create_chat(
    payload: ChatCreate,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    chat = Chat(user_id=current_user.id, title=payload.title)
    db.add(chat)
    db.commit()
    db.refresh(chat)
    return ChatSummary.model_validate(chat)


@router.get("/{chat_id}", response_model=ChatDetail)
def get_chat(
    chat_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    chat = _get_user_chat(chat_id, current_user.id, db)
    return ChatDetail.model_validate(chat)


@router.patch("/{chat_id}", response_model=ChatSummary)
def update_chat(
    chat_id: int,
    payload: ChatUpdate,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    chat = _get_user_chat(chat_id, current_user.id, db)
    chat.title = payload.title
    db.commit()
    db.refresh(chat)
    return ChatSummary.model_validate(chat)


@router.delete("/{chat_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_chat(
    chat_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    chat = _get_user_chat(chat_id, current_user.id, db)
    db.delete(chat)
    db.commit()


@router.post("/{chat_id}/messages", response_model=SendMessageResponse)
async def send_message(
    chat_id: int,
    payload: MessageCreate,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    chat = _get_user_chat(chat_id, current_user.id, db)

    user_message = Message(chat_id=chat.id, role="user", content=payload.content)
    db.add(user_message)
    db.flush()

    history = db.query(Message).filter(Message.chat_id == chat.id).order_by(Message.created_at).all()
    assistant_content = await get_lm_studio_response(history)

    assistant_message = Message(chat_id=chat.id, role="assistant", content=assistant_content)
    db.add(assistant_message)

    if chat.title == "Новый чат" and len(history) == 1:
        chat.title = payload.content[:50] + ("..." if len(payload.content) > 50 else "")

    db.commit()
    db.refresh(user_message)
    db.refresh(assistant_message)

    return SendMessageResponse(
        user_message=MessageResponse.model_validate(user_message),
        assistant_message=MessageResponse.model_validate(assistant_message),
    )


@router.delete("/{chat_id}/messages/{message_id}", status_code=status.HTTP_204_NO_CONTENT)
def cancel_message_turn(
    chat_id: int,
    message_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    _get_user_chat(chat_id, current_user.id, db)
    _rollback_message_turn(db, chat_id, message_id)


@router.post("/{chat_id}/messages/stream")
async def send_message_stream(
    request: Request,
    chat_id: int,
    payload: MessageCreate,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    chat = _get_user_chat(chat_id, current_user.id, db)

    user_message = Message(chat_id=chat.id, role="user", content=payload.content)
    db.add(user_message)
    db.flush()

    history = db.query(Message).filter(Message.chat_id == chat.id).order_by(Message.created_at).all()
    history_payload = messages_to_payload(history)
    chat_id = chat.id
    original_title = chat.title
    is_first_message = chat.title == "Новый чат" and len(history) == 1
    new_title = payload.content[:50] + ("..." if len(payload.content) > 50 else "") if is_first_message else None
    user_message_id = user_message.id
    db.commit()
    db.refresh(user_message)

    async def event_stream():
        disconnected = False
        assistant_saved = False

        user_data = MessageResponse.model_validate(user_message).model_dump(mode="json")
        yield f"data: {json.dumps({'type': 'user_message', 'message': user_data}, ensure_ascii=False)}\n\n"

        try:
            full_content = ""
            async for token in stream_lm_studio_response(history_payload):
                if await request.is_disconnected():
                    disconnected = True
                    break
                full_content += token
                yield f"data: {json.dumps({'type': 'token', 'content': token}, ensure_ascii=False)}\n\n"

            if disconnected:
                return

            assistant_message = Message(chat_id=chat_id, role="assistant", content=full_content)
            db.add(assistant_message)

            if new_title:
                db.query(Chat).filter(Chat.id == chat_id).update({"title": new_title})

            db.commit()
            db.refresh(assistant_message)
            assistant_saved = True

            done_data = {
                "type": "done",
                "assistant_message": MessageResponse.model_validate(assistant_message).model_dump(mode="json"),
                "chat_title": new_title,
            }
            yield f"data: {json.dumps(done_data, ensure_ascii=False)}\n\n"
        except HTTPException as exc:
            yield f"data: {json.dumps({'type': 'error', 'detail': exc.detail}, ensure_ascii=False)}\n\n"
        except asyncio.CancelledError:
            disconnected = True
            raise
        except Exception:
            yield f"data: {json.dumps({'type': 'error', 'detail': 'Внутренняя ошибка сервера'}, ensure_ascii=False)}\n\n"
        finally:
            if disconnected and not assistant_saved:
                restore_title = original_title if is_first_message else None
                _rollback_message_turn(db, chat_id, user_message_id, restore_title)

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )
