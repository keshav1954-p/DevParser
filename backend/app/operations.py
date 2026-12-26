import json
import os
import time
from contextvars import ContextVar
from importlib.metadata import version
from typing import Literal
from uuid import UUID

from fastapi import HTTPException, Request
from fastapi.routing import APIRoute
from starlette.concurrency import run_in_threadpool

from . import access, refactor, storage

tokens: ContextVar[dict | None] = ContextVar("tokens", default=None)
versions = {tool: version(tool) for tool in ("ruff", "radon", "bandit")}


def authorize(
    request: Request,
    user: storage.User,
    revision_id: UUID | None = None,
    workspace_id: UUID | None = None,
    save_history: bool | None = None,
    save_revision: bool = False,
    mode: Literal["balanced", "conservative", "aggressive"] = "balanced",
    origin: Literal["ollama", "gemini"] | None = None,
):
    state = request.state
    body = state.payload
    state.user = user
    operation = request.url.path.rsplit("/", 1)[1]
    state.operation = (
        body.get("task", "explain") if operation == "explain" else operation
    )
    provider = body.get("provider") if operation in ("explain", "refactor") else None
    state.provider = origin if operation == "apply" else provider
    state.mode = body.get("mode", mode) if operation in ("refactor", "apply") else None
    bucket = (
        state.operation
        if operation == "explain" or (operation == "refactor" and provider)
        else "static"
    )
    if not isinstance(bucket, str) or bucket not in access.LIMITS:
        raise HTTPException(422, "Unsupported operation.")
    access.throttle(user.id, bucket)
    if (
        workspace_id
        and not revision_id
        or save_revision
        and (not revision_id or operation != "apply")
    ):
        raise HTTPException(422, "A saved source revision is required.")
    state.revision = None
    state.save = save_revision
    state.history = False
    if revision_id and body.get("language", "python") != "python":
        raise HTTPException(422, "Saved revisions support Python only.")
    if provider == "gemini" and body.get("cloud_consent") is not True:
        raise HTTPException(422, "Cloud consent required.")
    if provider == "gemini" or revision_id:
        prefs = storage.preferences(user).data
        if provider == "gemini" and (
            not prefs["cloud_processing_consent"]
            or body.get("cloud_consent") is not True
        ):
            raise HTTPException(
                403, "Enable Gemini consent in Settings before sending code."
            )
        if revision_id:
            row = user.one("revisions", revision_id)
            if workspace_id and str(workspace_id) != row["workspace_id"]:
                raise HTTPException(404, "Revision not found.")
            if (
                body.get("code") != row["source_code"]
                or refactor.revision(body["code"]) != row["source_hash"]
            ):
                raise HTTPException(409, "Source changed. Save a new revision first.")
            state.revision = row
            state.history = (
                prefs["save_history"] if save_history is None else save_history
            )


def finish(state, result, duration, counts):
    user = state.user
    data = result.get("data") or {}
    checks = data.get("statuses", result.get("statuses", {}))
    validation = data.get("validation") or {}
    partial = (
        any(s in ("failed", "timeout", "skipped") for s in checks.values())
        or data.get("warnings")
        or validation.get("status") == "partial validation"
    )
    status = (
        "failed"
        if not result.get("success") or "invalid" in checks.values()
        else "partial"
        if partial
        else "completed"
    )
    try:
        user.db(
            "usage_events",
            "POST",
            {
                "operation": state.operation,
                "provider": state.provider,
                "duration_ms": duration,
                "status": status,
                **counts,
            },
        )
    except HTTPException:
        pass  # Telemetry must not turn transient analysis into a database dependency.
    row = state.revision
    if not row or not result.get("success"):
        return None
    run = None
    if state.history:
        run = {
            "workspace_id": row["workspace_id"],
            "revision_id": row["id"],
            "analysis_type": state.operation,
            "status": validation.get("status", status),
            "provider": state.provider,
            "model": os.getenv(state.provider.upper() + "_MODEL")
            if state.provider
            else None,
            "duration_ms": duration,
            "report": {**result, "versions": versions},
            "mode": state.mode,
            "proposed_changes": data.get("changes"),
            "accepted_changes": state.payload.get("accepted"),
            "validation_report": validation or None,
        }
    if state.save:
        return storage.save(
            user,
            row["workspace_id"],
            row["id"],
            data["candidate"],
            row["filename"],
            "Accepted refactoring",
            run=run,
        )
    if run:
        user.db("runs", "POST", run)
    return None


class OperationRoute(APIRoute):
    def get_route_handler(self):
        handler = super().get_route_handler()

        async def execute(request: Request):
            try:
                body = await request.json()
            except (ValueError, RecursionError):
                raise HTTPException(422, "Expected JSON.") from None
            if not isinstance(body, dict):
                raise HTTPException(422, "Expected a JSON object.")
            request.state.payload = body
            if not access.slots.acquire(blocking=False):
                raise HTTPException(429, "Analysis capacity reached.")
            start = time.monotonic()
            counts = {}
            token = tokens.set(counts)
            try:
                response = await handler(request)
                duration = int((time.monotonic() - start) * 1000)
                saved = await run_in_threadpool(
                    finish, request.state, json.loads(response.body), duration, counts
                )
                if saved:
                    response.headers["X-Revision-Id"] = saved["id"]
                return response
            finally:
                tokens.reset(token)
                access.slots.release()

        return execute
