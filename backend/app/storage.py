import time
from datetime import date
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict, Field
from starlette.concurrency import run_in_threadpool

from . import access

router = APIRouter(prefix="/api/v1")
User = Annotated[access.Account, Depends(access.authenticate)]
Page = Annotated[int, Query(ge=0, le=100000)]
Filename = Annotated[str, Field(pattern=r"^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,119}\.py$")]


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=False)


class Document(Input):
    code: str = Field(max_length=32000)
    filename: Filename = "scratch.py"


class Workspace(Document):
    name: str = Field(min_length=1, max_length=120, pattern=r"\S")
    description: str = Field("", max_length=1000)


class Rename(Input):
    name: str | None = Field(None, min_length=1, max_length=120, pattern=r"\S")
    description: str | None = Field(None, max_length=1000)


class Revision(Document):
    parent_revision_id: UUID
    change_summary: str = Field("Manual save", max_length=500)


class Preferences(Input):
    theme: Literal["dark", "light"] = "dark"
    explanation_level: Literal["beginner", "intermediate", "advanced"] = "intermediate"
    preferred_provider: Literal["ollama", "gemini"] = "ollama"
    refactoring_mode: Literal["balanced", "conservative", "aggressive"] = "balanced"
    save_history: bool = False
    cloud_processing_consent: bool = False


class Result(BaseModel):
    success: bool = True
    data: dict | list
    error: None = None


def save(
    user, workspace, parent, code, filename, summary, title=None, details="", run=None
):
    row = user.db(
        "rpc/save_revision",
        "POST",
        {
            "w": str(workspace) if workspace else None,
            "parent": str(parent) if parent else None,
            "content": code,
            "file_name": filename,
            "summary": summary,
            "title": title,
            "details": details,
            "run": run,
        },
    )
    return row[0] if isinstance(row, list) else row


@router.get("/users/me")
def me(user: User) -> Result:
    return Result(data={"id": user.id})


@router.post("/workspaces")
def create(payload: Workspace, user: User) -> Result:
    return Result(
        data=save(
            user,
            None,
            None,
            payload.code,
            payload.filename,
            "Created",
            payload.name,
            payload.description,
        )
    )


@router.get("/workspaces")
def workspaces(user: User, page: Page = 0) -> Result:
    return Result(
        data=user.db(
            "workspaces", order="updated_at.desc,id", limit=20, offset=20 * page
        )
    )


@router.get("/workspaces/{wid}")
def open_workspace(wid: UUID, user: User) -> Result:
    workspace = user.one("workspaces", wid)
    rows = user.db(
        "revisions", workspace_id=f"eq.{wid}", order="revision_number.desc", limit=1
    )
    return Result(data={**workspace, "current": rows[0] if rows else None})


@router.patch("/workspaces/{wid}")
def rename(wid: UUID, payload: Rename, user: User) -> Result:
    fields = payload.model_dump(exclude_none=True)
    if not fields:
        raise HTTPException(422, "Provide workspace details.")
    return Result(data=user.one("workspaces", wid, method="PATCH", body=fields))


@router.delete("/workspaces/{wid}")
def delete_workspace(wid: UUID, user: User) -> Result:
    user.one("workspaces", wid, method="DELETE")
    return Result(data={"deleted": True})


@router.get("/workspaces/{wid}/revisions")
def revisions(wid: UUID, user: User, page: Page = 0) -> Result:
    user.one("workspaces", wid)
    return Result(
        data=user.db(
            "revisions",
            workspace_id=f"eq.{wid}",
            order="revision_number.desc",
            select="id,revision_number,filename,change_summary,created_at,source_hash",
            limit=20,
            offset=page * 20,
        )
    )


@router.post("/workspaces/{wid}/revisions")
def append(wid: UUID, payload: Revision, user: User) -> Result:
    user.one("revisions", payload.parent_revision_id, workspace_id=f"eq.{wid}")
    return Result(
        data=save(
            user,
            wid,
            payload.parent_revision_id,
            payload.code,
            payload.filename,
            payload.change_summary,
        )
    )


@router.get("/revisions/{rid}")
def revision(rid: UUID, user: User) -> Result:
    return Result(data=user.one("revisions", rid))


@router.post("/revisions/{rid}/restore")
def restore(rid: UUID, parent: UUID, user: User) -> Result:
    row = user.one("revisions", rid)
    user.one("revisions", parent, workspace_id="eq." + row["workspace_id"])
    return Result(
        data=save(
            user,
            row["workspace_id"],
            parent,
            row["source_code"],
            row["filename"],
            "Restored revision " + str(row["revision_number"]),
        )
    )


@router.get("/history")
def history(
    user: User,
    page: Page = 0,
    workspace_id: UUID | None = None,
    analysis_type: Literal[
        "analyze", "parse", "review", "explain", "apply", "refactor", "validate"
    ]
    | None = None,
    since: date | None = None,
    until: date | None = None,
) -> Result:
    filters = {}
    if workspace_id:
        user.one("workspaces", workspace_id)
        filters["workspace_id"] = f"eq.{workspace_id}"
    if analysis_type:
        filters["analysis_type"] = "eq." + analysis_type
    if since:
        filters["created_at"] = f"gte.{since}"
    if until:
        filters["and"] = f"(created_at.lte.{until}T23:59:59.999999Z)"
    return Result(
        data=user.db(
            "runs",
            order="created_at.desc,id",
            limit=20,
            offset=20 * page,
            select="id,revision_id,workspace_id,analysis_type,provider,model,status,created_at,mode,resulting_revision_id",
            **filters,
        )
    )


@router.get("/history/{rid}")
def history_item(rid: UUID, user: User) -> Result:
    return Result(data=user.one("runs", rid))


@router.delete("/history/{rid}")
def delete_run(rid: UUID, user: User) -> Result:
    user.one("runs", rid, method="DELETE")
    return Result(data={"deleted": True})


@router.get("/preferences")
def preferences(user: User) -> Result:
    rows = user.db("preferences", limit=1)
    return Result(
        data=Preferences.model_validate(
            {k: rows[0][k] for k in Preferences.model_fields if k in rows[0]}
        ).model_dump()
        if rows
        else Preferences().model_dump()
    )


@router.patch("/preferences")
def update_preferences(payload: Preferences, user: User) -> Result:
    rows = user.db("preferences", limit=1)
    values = payload.model_dump(exclude_unset=True)
    if not values:
        raise HTTPException(422, "No preferences supplied.")
    if rows:
        user.db("preferences", "PATCH", values, user_id=f"eq.{user.id}")
    else:
        user.db("preferences", "POST", payload.model_dump())
    return preferences(user)


@router.get("/usage")
def usage(user: User, page: Page = 0) -> Result:
    return Result(
        data=user.db(
            "usage_events", order="created_at.desc,id", limit=20, offset=page * 20
        )
    )


@router.post("/upload")
async def upload(request: Request, filename: Filename, user: User) -> Result:
    access.throttle(user.id, "upload")
    start = time.monotonic()
    raw = await request.body()
    if len(raw) > access.UPLOAD:
        raise HTTPException(413, "File exceeds upload limit.")
    try:
        code = raw.decode("utf-8-sig")
    except UnicodeDecodeError:
        raise HTTPException(422, "Use UTF-8 encoded Python.") from None
    if (
        len(code) > 32000
        or not code.strip()
        or any(ord(c) < 32 and c not in "\r\n\t\f" for c in code)
    ):
        raise HTTPException(422, "Expected nonempty Python text without binary data.")
    try:
        await run_in_threadpool(
            user.db,
            "usage_events",
            "POST",
            {
                "operation": "upload",
                "status": "completed",
                "duration_ms": int((time.monotonic() - start) * 1000),
            },
        )
    except HTTPException:
        pass
    return Result(data={"code": code, "filename": filename})
