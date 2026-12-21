from __future__ import annotations

import logging
from typing import AsyncIterator

from fastapi import FastAPI, Header, HTTPException
from fastapi.responses import StreamingResponse

from .config import settings
from .contracts import InvestigateRequest
from .graph.build import graph
from .providers.factory import get_provider
from .sse import format_sse

logging.basicConfig(level=settings.log_level.upper())
log = logging.getLogger("agent-engine")

app = FastAPI(title="ai-sre Agent Engine", version="0.1.0")


@app.get("/health")
async def health() -> dict[str, str]:
    return {"status": "ok", "provider": get_provider().name}


async def _run_investigation(req: InvestigateRequest) -> AsyncIterator[str]:
    state = {
        "investigation_id": req.investigation_id,
        "org_id": req.org_id,
        "question": req.question,
        "scope": req.scope,
        "evidence": [],
    }
    summary = ""
    try:
        # stream_mode="custom" surfaces the events nodes emit via get_stream_writer.
        async for chunk in graph.astream(state, stream_mode="custom"):
            event = chunk.get("event", "message")
            data = chunk.get("data", {})
            if event == "token" and isinstance(data, dict):
                summary += data.get("text", "")
            yield format_sse(event, data)
        yield format_sse("done", {"summary": summary.strip()})
    except Exception as e:  # noqa: BLE001 — surface failure on the stream
        log.exception("investigation failed")
        yield format_sse("error", {"message": str(e)})


@app.post("/investigate")
async def investigate(
    req: InvestigateRequest,
    x_internal_secret: str | None = Header(default=None),
) -> StreamingResponse:
    if x_internal_secret != settings.internal_api_secret:
        raise HTTPException(status_code=401, detail="invalid internal secret")
    return StreamingResponse(
        _run_investigation(req),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )
