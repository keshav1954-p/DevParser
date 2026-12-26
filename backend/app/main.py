import json
import logging
import os
import shutil
import sys
import time
from pathlib import Path
from typing import Literal
from uuid import uuid4

import httpx
import jwt
from fastapi import APIRouter, Depends, FastAPI, HTTPException, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from . import (
    access,
    ai,
    analysis,
    languages,
    operations,
    projects,
    providers,
    refactor,
    scripts,
    storage,
)


class HealthData(BaseModel):
    status: Literal["ok"] = "ok"


class HealthResponse(BaseModel):
    success: Literal[True] = True
    data: HealthData
    error: None = None


app = FastAPI(title="DevParser")
app.include_router(storage.router)
app.include_router(projects.router)
protected = APIRouter(
    route_class=operations.OperationRoute, dependencies=[Depends(operations.authorize)]
)


@app.exception_handler(HTTPException)
async def http_error(request, exc):
    return JSONResponse(
        {"success": False, "data": None, "error": exc.detail}, exc.status_code
    )


@app.get("/api/v1/health", response_model=HealthResponse)
def health() -> HealthResponse:
    return HealthResponse(data=HealthData())


@app.get("/api/v1/ready")
def ready():
    try:
        if (
            not access.keys
            or not shutil.which("node")
            or not shutil.which("java")
            or not (scripts.ANALYZER_ROOT / "node_modules" / "eslint").is_dir()
        ):
            raise ValueError
        access.keys.get_signing_keys()
        if not (
            Path(os.getenv("PMD_HOME") or Path(sys.prefix) / "tools/pmd-bin-7.17.0")
            / "lib"
        ).is_dir():
            raise ValueError
        with httpx.Client(
            timeout=4, trust_env=False, headers={"apikey": access.KEY}
        ) as client:
            # Hosted Supabase reserves the REST schema root for secret keys.
            client.get(access.URL + "/auth/v1/settings").raise_for_status()
            for table in ("workspaces", "projects"):
                probe = client.get(
                    f"{access.URL}/rest/v1/{table}", params={"select": "id", "limit": 0}
                )
                if probe.status_code == 404:
                    raise HTTPException(503, "DevParser database setup incomplete.")
                # An anonymous request must not be granted private table access.
                if probe.status_code in (401, 403) and probe.json().get("code") == "42501":
                    continue
                probe.raise_for_status()
    except (httpx.HTTPError, jwt.PyJWTError, ValueError, OSError):
        raise HTTPException(503, "Dependencies unavailable.") from None
    return HealthResponse(data=HealthData())


async def request_id(request: Request, call_next):
    rid = uuid4().hex
    start = time.monotonic()
    try:
        response = await call_next(request)
    except Exception:  # noqa: BLE001 - never log submitted data from unhandled exceptions
        response = JSONResponse(
            {"success": False, "data": None, "error": "Unexpected server failure."}, 500
        )
    response.headers["X-Request-ID"] = rid
    logging.getLogger("uvicorn.error").info(
        json.dumps(
            {
                "id": rid,
                "route": getattr(request.scope.get("route"), "path", "unmatched"),
                "status": response.status_code,
                "ms": round((time.monotonic() - start) * 1000),
            }
        )
    )
    return response


@app.middleware("http")
async def limit_request(request: Request, call_next):
    if request.method in ("POST", "PATCH"):
        body = bytearray()
        async for chunk in request.stream():
            limit = (
                262144
                if request.url.path in ("/api/v1/refactor/apply", "/api/v1/validate")
                else 65536
            )
            if request.url.path.startswith("/api/v1/projects/"):
                limit = 1048576
            if len(body) + len(chunk) > limit:
                return JSONResponse(
                    {
                        "success": False,
                        "data": None,
                        "error": "Request exceeds size limit",
                    },
                    413,
                )
            body.extend(chunk)
        request._body = bytes(body)
    return await call_next(request)


app.middleware("http")(request_id)


@app.exception_handler(RequestValidationError)
async def invalid_request(request, exc):
    return JSONResponse(
        {
            "success": False,
            "data": None,
            "error": "Invalid fields, filename, or source (maximum 32,000 characters).",
        },
        422,
    )


@app.get("/api/v1/languages", dependencies=[Depends(access.authenticate)])
def catalog() -> languages.Catalog:
    return languages.Catalog(
        data=[
            adapter.capabilities(name) for name, adapter in languages.ADAPTERS.items()
        ]
    )


def respond(payload: analysis.Source, response: Response):
    adapter = languages.resolve(payload.language)
    if isinstance(payload, analysis.Request):
        selected = (
            payload.analysis_types
            if "analysis_types" in payload.model_fields_set
            else list(adapter.tools)
        )
        if not selected or not set(selected).issubset(adapter.tools):
            raise HTTPException(422, "Unsupported analysis type for this language.")
        payload = payload.model_copy(update={"analysis_types": selected})
    report = adapter.parse(payload)
    report.language = payload.language
    status = report.statuses[adapter.parser]
    if status in ("failed", "timeout"):
        response.status_code = 504 if status == "timeout" else 503
        return analysis.Response(success=False, data=report, error="Parser unavailable")
    return analysis.Response(success=True, data=report)


@protected.post("/api/v1/parse")
def parse(payload: analysis.Source, response: Response) -> analysis.Response:
    return respond(payload, response)


@protected.post("/api/v1/analyze")
def analyze(payload: analysis.Request, response: Response) -> analysis.Response:
    return respond(payload, response)


@app.get("/api/v1/providers", dependencies=[Depends(access.authenticate)])
def provider_status():
    return {"success": True, "data": providers.configured(), "error": None}


@protected.post("/api/v1/explain")
def explain(payload: ai.Request):
    try:
        adapter = languages.resolve(payload.language)
        handler = adapter.review if payload.task == "review" else adapter.explain
        return languages.require(handler)(payload)
    except providers.ProviderError as exc:
        return JSONResponse(
            {"success": False, "data": None, "error": str(exc)}, exc.status
        )


@protected.post("/api/v1/refactor")
def plan(payload: refactor.PlanRequest) -> refactor.Response:
    try:
        return languages.require(languages.resolve(payload.language).refactor_plan)(
            payload
        )
    except ValueError:
        return JSONResponse(
            {
                "success": False,
                "data": None,
                "error": "Check syntax, selected findings and patch compatibility.",
            },
            422,
        )


@protected.post("/api/v1/refactor/apply")
def apply_changes(payload: refactor.Apply) -> refactor.Response:
    try:
        result = languages.require(languages.resolve(payload.language).apply)(payload)
        if (
            result.data.validation.syntax != "passed"
            or result.data.validation.status == "validation failed"
        ):
            return JSONResponse(
                {
                    "success": False,
                    "data": result.data.validation.model_dump(),
                    "error": "Candidate failed validation. Selection not applied.",
                },
                422,
            )
        return result
    except ValueError:
        return JSONResponse(
            {
                "success": False,
                "data": None,
                "error": "Stale, conflicting or incomplete selection.",
            },
            409,
        )


class ValidationResponse(BaseModel):
    success: bool = True
    data: refactor.Validation
    error: None = None


@protected.post("/api/v1/validate")
def validate(payload: refactor.Validate) -> ValidationResponse:
    handler = languages.require(languages.resolve(payload.language).validate)
    return ValidationResponse(data=handler(payload.code, payload.candidate))


app.include_router(protected)
