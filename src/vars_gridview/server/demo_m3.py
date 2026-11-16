"""The demo's M3 services over HTTP, under ``/demo/m3``.

The browser talks to M3 itself, so the demo serves the same REST calls
from its in-memory data: Annosaurus, Vampire Squid, the knowledge base,
users, Skimmer, Beholder, the image host, Qdrant and the embedding server.
Demo frames are ``demo://frame/N`` inside the data; on the wire they are
URLs under ``/demo/m3/images`` so the browser can load them.
"""

from __future__ import annotations

import json
from typing import Any

import cv2
import numpy as np
from fastapi import APIRouter, HTTPException, Request, Response
from fastapi.responses import JSONResponse

from vars_gridview.lib.m3.query import QueryConstraint, QueryRequest
from vars_gridview.server.demo import (
    CONCEPTS,
    PARTS,
    SEQUENCES,
    USERS,
    DemoAnnosaurus,
    DemoFrames,
)
from vars_gridview.server.memory import MemoryResponse
from vars_gridview.server.memory_vectors import MemoryEmbedder, MemoryStore

PREFIX = "/demo/m3"
_DEMO_SCHEME = "demo://frame/"


def demo_endpoints(base: str = "") -> list[dict]:
    """What Raziel would list for the demo services."""
    root = f"{base}{PREFIX}"
    return [
        {"name": "annosaurus", "url": f"{root}/anno/v1", "secret": "demo"},
        {"name": "vampire-squid", "url": f"{root}/vam/v1", "secret": None},
        {"name": "vars-kb-server", "url": f"{root}/kb/v1", "secret": None},
        {"name": "vars-user-server", "url": f"{root}/accounts/v1", "secret": None},
        {"name": "skimmer", "url": f"{root}/skimmer", "secret": None},
        {"name": "beholder", "url": f"{root}/beholder", "secret": "demo"},
    ]


def demo_router(
    annosaurus: DemoAnnosaurus,
    frames: DemoFrames,
    store: MemoryStore,
    embedder: MemoryEmbedder,
) -> APIRouter:
    api = APIRouter(prefix=PREFIX, include_in_schema=False)

    def images_base(request: Request) -> str:
        return f"{str(request.base_url).rstrip('/')}{PREFIX}/images/frame/"

    def outward(request: Request, text: str) -> str:
        return text.replace(_DEMO_SCHEME, images_base(request))

    def inward(request: Request, text: str) -> str:
        return text.replace(images_base(request), _DEMO_SCHEME)

    def reply(request: Request, response: MemoryResponse) -> Response:
        if response.status_code >= 400:
            raise HTTPException(response.status_code)
        if response.text and response._payload is None:
            return Response(outward(request, response.text), media_type="text/plain")
        body = json.dumps(response.json(), default=str)
        return Response(outward(request, body), media_type="application/json")

    async def form(request: Request) -> dict[str, Any]:
        data = await request.form()
        return {k: inward(request, str(v)) for k, v in data.items()}

    async def body(request: Request) -> Any:
        return json.loads(inward(request, (await request.body()).decode() or "null"))

    # Annosaurus

    def query_request(raw: dict) -> QueryRequest:
        where = [
            QueryConstraint(**{("in_" if k == "in" else k): v for k, v in c.items()})
            for c in raw.get("where") or []
        ]
        return QueryRequest(
            select=raw.get("select"),
            where=where,
            order_by=raw.get("orderBy"),
            limit=raw.get("limit"),
            offset=raw.get("offset") or 0,
        )

    @api.post("/anno/v1/auth")
    def anno_auth() -> dict:
        return {"access_token": "demo"}

    @api.post("/anno/v1/query/count")
    async def anno_count(request: Request) -> Response:
        return reply(
            request, annosaurus.query_count(query_request(await body(request)))
        )

    @api.post("/anno/v1/query/download")
    async def anno_download(request: Request) -> Response:
        return reply(
            request, annosaurus.query_download(query_request(await body(request)))
        )

    @api.get("/anno/v1/observations/{uuid}")
    def anno_observation(uuid: str, request: Request) -> Response:
        return reply(request, annosaurus.get_observation(uuid))

    @api.put("/anno/v1/observations/{uuid}")
    async def anno_update_observation(uuid: str, request: Request) -> Response:
        return reply(request, annosaurus.update_observation(uuid, await form(request)))

    @api.post("/anno/v1/observations/delete")
    async def anno_delete_observations(request: Request) -> Response:
        return reply(request, annosaurus.delete_observations(await body(request)))

    @api.get("/anno/v1/imagedmoments/{uuid}")
    def anno_moment(uuid: str, request: Request) -> Response:
        return reply(request, annosaurus.get_imaged_moment(uuid))

    @api.get("/anno/v1/imagereferences/{uuid}")
    def anno_image(uuid: str, request: Request) -> Response:
        return reply(request, annosaurus.get_image_reference(uuid))

    @api.post("/anno/v1/associations")
    async def anno_create_association(request: Request) -> Response:
        return reply(request, annosaurus.create_association(await form(request)))

    @api.put("/anno/v1/associations/{uuid}")
    async def anno_update_association(uuid: str, request: Request) -> Response:
        return reply(request, annosaurus.update_association(uuid, await form(request)))

    @api.post("/anno/v1/associations/delete")
    async def anno_delete_associations(request: Request) -> Response:
        return reply(request, annosaurus.delete_associations(await body(request)))

    @api.post("/anno/v1/annotations/bulk")
    async def anno_bulk(request: Request) -> Response:
        return reply(request, annosaurus.create_annotations(await body(request)))

    # Vampire Squid, knowledge base, users

    @api.get("/vam/v1/videosequences/names")
    def vam_names() -> list[str]:
        return list(SEQUENCES)

    @api.get("/vam/v1/videosequences/name/{name}")
    def vam_sequence(name: str) -> Response:
        raise HTTPException(404)

    @api.get("/vam/v1/videos/videoreference/{uuid}")
    def vam_video(uuid: str) -> Response:
        raise HTTPException(404)

    @api.get("/kb/v1/concept")
    def kb_concepts() -> list[str]:
        return list(CONCEPTS)

    @api.get("/kb/v1/concept/{name}")
    def kb_concept(name: str) -> dict:
        lookup = {c.lower(): c for c in CONCEPTS}
        found = lookup.get(name.strip().lower())
        if found is None:
            raise HTTPException(404)
        return {"name": found, "alternateNames": []}

    @api.get("/kb/v1/phylogeny/taxa/{concept}")
    def kb_taxa(concept: str) -> list[dict]:
        if concept == "organism part":
            return [{"name": p} for p in PARTS]
        genus = concept.split()[0]
        return [{"name": c} for c in CONCEPTS if c.split()[0] == genus]

    @api.get("/accounts/v1/users")
    def users() -> list[dict]:
        return [{"username": u} for u in USERS]

    # Images: the image host, Skimmer and Beholder

    def frame(url: str) -> np.ndarray:
        if not url.startswith(_DEMO_SCHEME):
            raise HTTPException(404)
        return frames.fetch_full_image(url)

    def encoded(image: np.ndarray, ext: str) -> Response:
        ok, data = cv2.imencode(ext, image)
        if not ok:
            raise HTTPException(500)
        media = "image/png" if ext == ".png" else "image/jpeg"
        return Response(
            data.tobytes(),
            media_type=media,
            headers={"Cache-Control": "public, max-age=3600"},
        )

    @api.get("/images/frame/{n}")
    def image_host(n: str, request: Request) -> Response:
        suffix = f"?{request.url.query}" if request.url.query else ""
        return encoded(frame(f"{_DEMO_SCHEME}{n}{suffix}"), ".jpg")

    @api.get("/skimmer/crop")
    def skimmer_crop(
        request: Request, url: str, left: int, top: int, right: int, bottom: int
    ) -> Response:
        image = frame(inward(request, url))
        height, width = image.shape[:2]
        # Skimmer pads a box that runs past the frame.
        out = np.zeros((max(bottom - top, 1), max(right - left, 1), 3), np.uint8)
        sx, sy = max(left, 0), max(top, 0)
        ex, ey = min(right, width), min(bottom, height)
        if ex > sx and ey > sy:
            out[sy - top : ey - top, sx - left : ex - left] = image[sy:ey, sx:ex]
        return encoded(out, ".png")

    @api.post("/beholder/capture")
    async def beholder_capture(request: Request) -> Response:
        raw = await body(request)
        return encoded(frame(raw.get("videoUrl", "")), ".jpg")

    # Qdrant and the embedding server

    def qdrant(result: Any) -> JSONResponse:
        return JSONResponse({"result": result, "status": "ok"})

    @api.get("/qdrant/collections/{collection}")
    def qdrant_info(collection: str) -> JSONResponse:
        return qdrant(store.info())

    @api.post("/qdrant/collections/{collection}/points")
    async def qdrant_points(collection: str, request: Request) -> JSONResponse:
        raw = await body(request)
        names = raw.get("with_vector") or []
        name = names[0] if names else ""
        fields = raw.get("with_payload") or []
        found = store.vectors(raw.get("ids", []), name, fields or ())
        return qdrant(
            [
                {"id": pid, "vector": {name: v.tolist()}, "payload": payload}
                for pid, (v, payload) in found.items()
            ]
        )

    @api.post("/qdrant/collections/{collection}/points/query/batch")
    async def qdrant_batch(collection: str, request: Request) -> JSONResponse:
        searches = (await body(request)).get("searches", [])
        out = []
        for s in searches:
            query = s["query"]
            vector = query if isinstance(query, str) else np.array(query, np.float32)
            hits = store.search(
                s.get("using", ""),
                vector,
                int(s.get("limit", 10)),
                s.get("filter"),
                s.get("with_payload", True),
            )
            out.append(
                {
                    "points": [
                        {"id": h.id, "score": h.score, "payload": h.payload}
                        for h in hits
                    ]
                }
            )
        return qdrant(out)

    @api.get("/embed/health")
    def embed_health() -> dict:
        return embedder.health()

    @api.get("/embed/models")
    def embed_models() -> dict:
        return {"models": embedder.models()}

    @api.post("/embed/embed/image/{model}")
    async def embed_images(model: str, request: Request) -> dict:
        data = await request.form()
        images = [await f.read() for k, f in data.multi_items() if k == "files"]
        return {"embeddings": embedder.embed_images(model, images).tolist()}

    @api.post("/embed/embed/text/{model}")
    async def embed_texts(model: str, request: Request) -> dict:
        texts = (await body(request)).get("texts", [])
        return {"embeddings": embedder.embed_texts(model, texts).tolist()}

    return api


__all__ = ["PREFIX", "demo_endpoints", "demo_router"]
