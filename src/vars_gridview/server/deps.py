"""Request dependencies shared by the API routers."""

from __future__ import annotations

from typing import Annotated

from fastapi import Depends, HTTPException, Request

from vars_gridview.server.session import SessionStore, UserSession

SESSION_COOKIE = "gridview_session"


def current_session(request: Request) -> UserSession:
    sessions: SessionStore = request.app.state.sessions
    session = sessions.get(request.cookies.get(SESSION_COOKIE))
    if session is None:
        raise HTTPException(401, "Not signed in")
    return session


Session = Annotated[UserSession, Depends(current_session)]

__all__ = ["SESSION_COOKIE", "Session", "current_session"]
