from typing import Literal

from fastapi import FastAPI, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from . import ai, analysis, providers, refactor


class HealthData(BaseModel):
    status: Literal["ok"] = "ok"


class HealthResponse(BaseModel):
    success: Literal[True] = True
    data: HealthData
    error: None = None


app = FastAPI(title="DevParser")


@app.get("/api/v1/health", response_model=HealthResponse)
def health() -> HealthResponse:
    return HealthResponse(data=HealthData())


@app.middleware("http")
async def limit_request(request: Request, call_next):
    if request.method == "POST":
        body = bytearray()
        async for chunk in request.stream():
            limit = (
                262144
                if request.url.path in ("/api/v1/refactor/apply", "/api/v1/validate")
                else 65536
            )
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


@app.exception_handler(RequestValidationError)
async def invalid_request(request, exc):
    return JSONResponse(
        {
            "success": False,
            "data": None,
            "error": "Expected nonblank Python (up to 32,000 characters) and supported analysis types.",
        },
        422,
    )


def respond(payload, response):
    report = analysis.analyze(payload)
    status = report.statuses["ast"]
    if status in ("failed", "timeout"):
        response.status_code = 504 if status == "timeout" else 503
        return analysis.Response(success=False, data=report, error="Parser unavailable")
    return analysis.Response(success=True, data=report)


@app.post("/api/v1/parse")
def parse(payload: analysis.Source, response: Response) -> analysis.Response:
    return respond(payload, response)


@app.post("/api/v1/analyze")
def analyze(payload: analysis.Request, response: Response) -> analysis.Response:
    return respond(payload, response)


@app.get("/api/v1/providers")
def provider_status():
    return {"success": True, "data": providers.configured(), "error": None}


@app.post("/api/v1/explain")
def explain(payload: ai.Request):
    try:
        return ai.explain(payload)
    except providers.ProviderError as exc:
        return JSONResponse(
            {"success": False, "data": None, "error": str(exc)}, exc.status
        )


@app.post("/api/v1/refactor")
def plan(payload: refactor.PlanRequest) -> refactor.Response:
    try:
        return refactor.plan(payload)
    except ValueError:
        return JSONResponse(
            {
                "success": False,
                "data": None,
                "error": "Check syntax, selected findings and patch compatibility.",
            },
            422,
        )


@app.post("/api/v1/refactor/apply")
def apply_changes(payload: refactor.Apply) -> refactor.Response:
    try:
        result = refactor.propose(payload)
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


@app.post("/api/v1/validate")
def validate(payload: refactor.Validate) -> ValidationResponse:
    return ValidationResponse(data=refactor.validate(payload.code, payload.candidate))
