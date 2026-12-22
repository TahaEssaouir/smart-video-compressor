from __future__ import annotations

import asyncio
import hmac
import json
from urllib.parse import parse_qs

from starlette.types import ASGIApp, Receive, Scope, Send

HEADER = b"x-access-code"
QUERY_PARAM = "code"
PUBLIC_PATHS = frozenset({"/", "/api/health"})


class AccessCodeMiddleware:
    """Rejects HTTP and WebSocket requests that lack the shared access code.

    The code travels in the `X-Access-Code` header, or in the `code` query
    parameter for requests a browser makes on its own (WebSocket, download
    links, <img> frames).
    """

    def __init__(self, app: ASGIApp, code: str) -> None:
        self.app = app
        self.code = code.encode()

    def _provided(self, scope: Scope) -> bytes:
        for name, value in scope.get("headers", []):
            if name == HEADER:
                return value
        query = parse_qs(scope.get("query_string", b"").decode("latin-1"))
        return query.get(QUERY_PARAM, [""])[0].encode()

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if (
            not self.code
            or scope["type"] not in ("http", "websocket")
            or scope["path"] in PUBLIC_PATHS
            or (scope["type"] == "http" and scope["method"] == "OPTIONS")
            or hmac.compare_digest(self._provided(scope), self.code)
        ):
            await self.app(scope, receive, send)
            return

        # Slows down guessing without holding any resource.
        await asyncio.sleep(0.5)
        if scope["type"] == "websocket":
            await send({"type": "websocket.close", "code": 4401})
            return
        body = json.dumps({"detail": "Code d'accès manquant ou invalide."}).encode()
        await send(
            {
                "type": "http.response.start",
                "status": 401,
                "headers": [(b"content-type", b"application/json"), (b"content-length", str(len(body)).encode())],
            }
        )
        await send({"type": "http.response.body", "body": body})
