"""Routes for a user's own data: saved and recent queries (per deployment),
preferences (shared across deployments)."""

from __future__ import annotations

from dataclasses import asdict

from fastapi import APIRouter, HTTPException

from vars_gridview.server.deps import Session
from vars_gridview.server.schemas import (
    NewQuery,
    PrefsPatch,
    QueryBody,
    QueryImport,
    QueryLibrary,
    QueryOrder,
    QueryPatch,
    StoredQueryInfo,
)
from vars_gridview.server.userdata import QueryNotFound, StoredQuery, UserData


def _info(query: StoredQuery) -> StoredQueryInfo:
    fields = asdict(query)
    fields.pop("position")
    return StoredQueryInfo(**fields)


def _body(body: QueryBody) -> dict:
    return body.model_dump(mode="json", exclude_none=True)


def userdata_router(data: UserData) -> APIRouter:
    api = APIRouter(prefix="/api/me")

    @api.get("/queries")
    def library(session: Session) -> QueryLibrary:
        saved, recent = data.queries(session.deployment, session.username)
        return QueryLibrary(
            saved=[_info(q) for q in saved], recent=[_info(q) for q in recent]
        )

    @api.post("/queries")
    def save(body: NewQuery, session: Session) -> StoredQueryInfo:
        (query,) = data.save_queries(
            session.deployment,
            session.username,
            [(body.name, body.description, _body(body.body))],
        )
        return _info(query)

    @api.post("/queries/import")
    def import_queries(body: QueryImport, session: Session) -> list[StoredQueryInfo]:
        items = [(q.name, q.description, _body(q.body)) for q in body.queries]
        return [
            _info(q)
            for q in data.save_queries(session.deployment, session.username, items)
        ]

    @api.post("/queries/order", status_code=204)
    def reorder(body: QueryOrder, session: Session) -> None:
        data.reorder(session.deployment, session.username, body.ids)

    @api.post("/queries/runs")
    def ran(body: QueryBody, session: Session) -> StoredQueryInfo:
        return _info(data.record_run(session.deployment, session.username, _body(body)))

    @api.delete("/queries/recent", status_code=204)
    def clear_recent(session: Session) -> None:
        data.clear_recent(session.deployment, session.username)

    @api.patch("/queries/{qid}")
    def update(qid: str, body: QueryPatch, session: Session) -> StoredQueryInfo:
        try:
            query = data.update_query(
                session.deployment,
                session.username,
                qid,
                name=body.name,
                description=body.description,
                body=_body(body.body) if body.body else None,
            )
        except QueryNotFound as exc:
            raise HTTPException(404, "No such query") from exc
        return _info(query)

    @api.delete("/queries/{qid}", status_code=204)
    def delete(qid: str, session: Session) -> None:
        try:
            data.delete_query(session.deployment, session.username, qid)
        except QueryNotFound as exc:
            raise HTTPException(404, "No such query") from exc

    @api.get("/prefs")
    def prefs(session: Session) -> dict:
        return data.prefs(session.username)

    @api.patch("/prefs")
    def set_prefs(body: PrefsPatch, session: Session) -> dict:
        return data.set_prefs(session.username, body.values)

    return api


__all__ = ["userdata_router"]
