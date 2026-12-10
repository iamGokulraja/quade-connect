"""QUADE Connect API.

The browser sends its database requests here. The API checks that a signed-in user's token is present,
then forwards the request to Supabase (PostgREST) *with that user's JWT*, so Row Level Security
policies and RPC permissions are enforced exactly as before. Configuration comes from backend/.env.
"""
import asyncio
import httpx
import json
import logging
import re
from uuid import uuid4
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
from typing import Literal
from uuid import UUID
from fastapi import FastAPI, File, HTTPException, Request, Response, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel, Field

from . import config
from .assistant import (
    MAX_DOCUMENTS_PER_MESSAGE,
    MAX_DOCUMENT_BYTES,
    build_system_prompt,
    clean_history,
    extract_document,
)
from .daily_quotes import get_quote_pool, quote_candidates
from .rules import ALLOWED_METHODS, bearer, path_allowed, response_headers, upstream_headers

ASSISTANT_PAGES = {
    "admin": [
        ("Overview Dashboard", "/admin"), ("Project Portfolio", "/admin/portfolio"),
        ("Projects & Client Requests", "/admin/projects"), ("People", "/admin/people"),
        ("Reporting Hierarchy", "/admin/hierarchy"), ("Attendance & Leave", "/admin/leave"),
        ("QC Grade Reports", "/admin/qc-reports"), ("KPI Monitoring", "/admin/kpi"),
        ("Documents", "/admin/documents"), ("Team Connect", "/admin/chat"),
        ("QUADE Spotlight", "/admin/spotlight"), ("My Moments", "/admin/moments"),
    ],
    "hr": [
        ("Overview Dashboard", "/hr"), ("People & Onboarding", "/hr/people"),
        ("Teams", "/hr/teams"), ("Reporting Hierarchy", "/hr/hierarchy"),
        ("My Attendance", "/hr/attendance"), ("Attendance & Leave", "/hr/leave"),
        ("KPI Monitoring", "/hr/kpi"), ("HR Reports", "/hr/reports"),
        ("Documents", "/hr/documents"), ("Team Connect", "/hr/chat"),
        ("QUADE Spotlight", "/hr/spotlight"), ("My Moments", "/hr/moments"),
    ],
    "project_manager": [
        ("Overview Dashboard", "/project-manager"), ("Projects & Tasks", "/project-manager/projects"),
        ("Team Lead Worklogs", "/project-manager/worklog"), ("Documents", "/project-manager/documents"),
        ("My Attendance", "/project-manager/attendance"), ("Leave", "/project-manager/leave"),
        ("My KPI", "/project-manager/kpi"), ("Team Connect", "/project-manager/chat"),
        ("QUADE Spotlight", "/project-manager/spotlight"), ("My Moments", "/project-manager/moments"),
    ],
    "team_lead": [
        ("Overview", "/team-lead"), ("Projects & Tasks", "/team-lead/projects"),
        ("Daily Worklog", "/team-lead/worklog"), ("My Team", "/team-lead/team"),
        ("Documents", "/team-lead/documents"), ("My Attendance", "/team-lead/attendance"),
        ("Leave", "/team-lead/leave"), ("My KPI", "/team-lead/kpi"),
        ("Team Connect", "/team-lead/chat"), ("QUADE Spotlight", "/team-lead/spotlight"),
        ("My Moments", "/team-lead/moments"),
    ],
    "employee": [
        ("Overview", "/employee"), ("My Work", "/employee/work"),
        ("Daily Worklog", "/employee/worklog"), ("Documents", "/employee/documents"),
        ("My Attendance", "/employee/attendance"), ("Leave", "/employee/leave"),
        ("My KPI", "/employee/kpi"), ("Team Connect", "/employee/chat"),
        ("QUADE Spotlight", "/employee/spotlight"), ("My Moments", "/employee/moments"),
    ],
    "qc": [
        ("QC Dashboard", "/qc"), ("My QC Projects", "/qc/projects"),
        ("QC Reviews", "/qc/reviews"), ("QC Reports", "/qc/reports"),
        ("Documents", "/qc/documents"), ("My Attendance", "/qc/attendance"),
        ("Team Connect", "/qc/chat"), ("QUADE Spotlight", "/qc/spotlight"),
        ("My Moments", "/qc/moments"),
    ],
    "client": [("Overview", "/client"), ("My Projects", "/client/projects"), ("New Request", "/client/new"), ("Support", "/client/support")],
}

app = FastAPI(title="QUADE Connect API", docs_url=None, redoc_url=None)
app.add_middleware(
    CORSMiddleware,
    allow_origins=config.ALLOWED_ORIGINS,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["Content-Range", "Content-Profile", "Preference-Applied"],
)

_client: httpx.AsyncClient | None = None
_engineering_pool = None
_assistant_logger = logging.getLogger("quade.assistant")
_engineering_logger = logging.getLogger("quade.engineering")


def _safe_request_id(value: str | None) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9._:-]", "", value or "")[:120]
    return cleaned or uuid4().hex


@app.middleware("http")
async def add_request_id(request: Request, call_next):
    request_id = _safe_request_id(
        request.headers.get("x-vercel-id")
        or request.headers.get("x-request-id")
        or request.headers.get("x-vercel-invocation-id")
    )
    request.state.request_id = request_id
    response = await call_next(request)
    response.headers["X-Request-ID"] = request_id
    return response


@app.on_event("startup")
async def _startup() -> None:
    global _client, _engineering_pool
    _client = httpx.AsyncClient(timeout=config.REQUEST_TIMEOUT)
    if config.missing():
        print(f"WARNING: backend/.env is missing {', '.join(config.missing())}. Database requests will return 503.")
    if config.ENGINEERING_DATABASE_URL:
        try:
            import asyncpg
            _engineering_pool = await asyncpg.create_pool(
                config.ENGINEERING_DATABASE_URL,
                min_size=1,
                max_size=5,
                command_timeout=config.REQUEST_TIMEOUT,
            )
        except Exception as exc:
            # Do not log a DSN or driver message; those may contain credentials.
            _engineering_logger.warning("engineering_db.unavailable error_class=%s", type(exc).__name__)


@app.on_event("shutdown")
async def _shutdown() -> None:
    global _engineering_pool
    if _engineering_pool:
        await _engineering_pool.close()
        _engineering_pool = None
    if _client:
        await _client.aclose()


@app.get("/api/health")
async def health():
    miss = config.missing()
    return JSONResponse({
        "ok": not miss,
        "missing_env": miss,
        "assistant": {
            "configured": bool(config.AI_API_KEY and config.AI_API_URL and config.AI_MODEL),
            "provider": config.AI_PROVIDER,
            "model": config.AI_MODEL or None,
            "configuration": {
                "api_key_present": bool(config.AI_API_KEY),
                "api_url_present": bool(config.AI_API_URL),
                "model_present": bool(config.AI_MODEL),
            },
        },
        "engineering_database": {"configured": bool(config.ENGINEERING_DATABASE_URL)},
    }, status_code=200 if not miss else 503)


def _quote_date() -> date:
    try:
        return datetime.now(ZoneInfo(config.QUOTE_TIMEZONE)).date()
    except ZoneInfoNotFoundError:
        return date.today()


def _daily_headers(token: str) -> dict[str, str]:
    return {
        "apikey": config.SUPABASE_KEY,
        "authorization": f"Bearer {token}",
        "accept": "application/json",
        "content-type": "application/json",
    }


async def _daily_user_id(token: str) -> str:
    if config.missing():
        raise HTTPException(status_code=503, detail="The API is not configured for daily quotes.")
    assert _client is not None
    try:
        response = await _client.get(
            f"{config.SUPABASE_URL}/auth/v1/user",
            headers={"apikey": config.SUPABASE_KEY, "authorization": f"Bearer {token}"},
        )
    except httpx.HTTPError as exc:
        raise HTTPException(status_code=502, detail="Could not verify your session.") from exc
    if response.status_code != 200:
        raise HTTPException(status_code=401, detail="Sign in again to view your daily quote.")
    user_id = response.json().get("id")
    if not user_id:
        raise HTTPException(status_code=401, detail="Sign in again to view your daily quote.")
    try:
        active_user = await _client.get(
            f"{config.SUPABASE_URL}/rest/v1/rpc/daily_quotes_is_active_user",
            headers=_daily_headers(token),
        )
    except httpx.HTTPError as exc:
        raise HTTPException(status_code=502, detail="Could not verify account access.") from exc
    if active_user.status_code >= 400:
        raise HTTPException(status_code=503, detail="Daily quotes are not configured yet. Apply the daily quotes database migration.")
    if active_user.json() is not True:
        raise HTTPException(status_code=403, detail="Daily quotes are available to active signed-in accounts.")
    return str(user_id)


async def _daily_db_request(method: str, path: str, token: str, **kwargs) -> httpx.Response:
    allow_quote_conflict = kwargs.pop("allow_quote_conflict", False)
    assert _client is not None
    try:
        response = await _client.request(
            method,
            f"{config.SUPABASE_URL}/rest/v1/{path}",
            headers=_daily_headers(token),
            **kwargs,
        )
    except httpx.HTTPError as exc:
        raise HTTPException(status_code=502, detail="Daily quote storage is unavailable.") from exc
    if response.status_code >= 400:
        if allow_quote_conflict and response.status_code == 400:
            try:
                error = response.json()
                if error.get("code") == "P0001" and error.get("message") == "QUOTE_ALREADY_USED":
                    return response
            except (ValueError, AttributeError):
                pass
        raise HTTPException(status_code=503, detail="Could not save or load your daily quote. Check the database migration and try again.")
    return response


async def _assistant_db_request(method: str, path: str, token: str, *, params=None, json_body=None, prefer=None) -> httpx.Response:
    """Call Supabase with the signed-in user's JWT so every query remains under RLS."""
    assert _client is not None
    headers = _daily_headers(token)
    if prefer:
        headers["prefer"] = prefer
    try:
        response = await _client.request(
            method,
            f"{config.SUPABASE_URL}/rest/v1/{path}",
            headers=headers,
            params=params,
            json=json_body,
            timeout=config.REQUEST_TIMEOUT,
        )
    except httpx.HTTPError as exc:
        raise HTTPException(status_code=502, detail="QUADE Assist could not reach the project database.") from exc
    return response


async def _assistant_rows(path: str, token: str, *, params=None, required=False) -> list[dict]:
    response = await _assistant_db_request("GET", path, token, params=params)
    if response.status_code >= 400:
        if required:
            raise HTTPException(status_code=503, detail="QUADE Assist could not load data allowed for your account.")
        return []
    payload = response.json()
    return payload if isinstance(payload, list) else []


async def _assistant_user_id(token: str) -> str:
    """Verify the Supabase session and active profile without relying on quote-only RPCs."""
    if config.missing():
        raise HTTPException(status_code=503, detail="QUADE Assist is not connected to Supabase.")
    assert _client is not None
    try:
        response = await _client.get(
            f"{config.SUPABASE_URL}/auth/v1/user",
            headers={"apikey": config.SUPABASE_KEY, "authorization": f"Bearer {token}"},
            timeout=config.REQUEST_TIMEOUT,
        )
    except httpx.HTTPError as exc:
        raise HTTPException(status_code=502, detail="QUADE Assist could not verify your session.") from exc
    if response.status_code != 200 or not response.json().get("id"):
        raise HTTPException(status_code=401, detail="Sign in again to use QUADE Assist.")
    user_id = str(response.json()["id"])
    profiles = await _assistant_rows("profiles", token, params={"select": "id,is_active,role,full_name,department,designation", "id": f"eq.{user_id}", "limit": "1"}, required=True)
    if not profiles or profiles[0].get("is_active") is False:
        raise HTTPException(status_code=403, detail="QUADE Assist is available only to active accounts.")
    return user_id


async def _assistant_context(token: str, user_id: str) -> tuple[dict, str]:
    """Fetch a bounded context through PostgREST with the user's JWT/RLS."""
    profile_rows = await _assistant_rows(
        "profiles", token,
        params={"select": "id,full_name,role,department,designation", "id": f"eq.{user_id}", "limit": "1"},
        required=True,
    )
    if not profile_rows:
        raise HTTPException(status_code=403, detail="Your profile is not available to QUADE Assist.")
    profile = profile_rows[0]
    role = str(profile.get("role", "employee")).lower()
    if role == "client":
        requests, overview, deliveries = await _assistant_client_context(token)
        context = {
            "today": _quote_date().isoformat(),
            "user": {"name": profile.get("full_name"), "role": role},
            "available_pages": ASSISTANT_PAGES.get(role, []),
            "client_requests": requests,
            "project_progress": overview,
            "released_project_folders": deliveries,
            "recent_notifications_visible_under_rls": await _assistant_notifications(token, "work_notifications"),
        }
        return context, role

    projects, tasks, assignments = await _assistant_staff_context(token, role)
    project_names = {str(p.get("id")): p.get("name", "Project") for p in projects if p.get("id")}
    task_counts: dict[str, dict] = {}
    open_tasks = []
    today = _quote_date().isoformat()
    horizon = (date.fromisoformat(today) + timedelta(days=7)).isoformat()
    for task in tasks:
        project_id = str(task.get("project_id") or "")
        if project_id:
            counts = task_counts.setdefault(project_id, {"total": 0, "completed": 0})
            counts["total"] += 1
            if str(task.get("status", "")).lower() == "completed":
                counts["completed"] += 1
        status = str(task.get("status", "")).lower()
        due = task.get("due_date")
        if status != "completed":
            if due and due < today:
                bucket = "overdue"
            elif due and today <= due <= horizon:
                bucket = "due_soon"
            else:
                bucket = "open"
            open_tasks.append({
                "title": task.get("title"),
                "description": task.get("description"),
                "status": status,
                "priority": task.get("priority"),
                "due_date": due,
                "project": project_names.get(project_id, "Personal / unlinked task"),
                "estimated_hours": task.get("estimated_hours"),
                "actual_hours": task.get("actual_hours"),
                "deadline_group": bucket,
            })
    project_context = []
    for project in projects:
        counts = task_counts.get(str(project.get("id")), {"total": 0, "completed": 0})
        total, completed = counts["total"], counts["completed"]
        project_context.append({
            "name": project.get("name"), "status": project.get("status"),
            "priority": project.get("priority"), "start_date": project.get("start_date"),
            "due_date": project.get("due_date"), "description": project.get("description"),
            "task_count": total, "completed_tasks": completed,
            "completion_percent": round(completed * 100 / total) if total else 0,
        })
    context = {
        "today": today,
        "user": {"name": profile.get("full_name"), "role": role, "department": profile.get("department"), "designation": profile.get("designation")},
        "available_pages": ASSISTANT_PAGES.get(role, []),
        "projects_visible_under_rls": project_context[:200],
        "open_tasks_visible_under_rls": open_tasks[:400],
        "deadline_totals": {
            "overdue_tasks": sum(t["deadline_group"] == "overdue" for t in open_tasks),
            "due_in_next_7_days": sum(t["deadline_group"] == "due_soon" for t in open_tasks),
            "other_open_tasks": sum(t["deadline_group"] == "open" for t in open_tasks),
        },
        "recent_notifications_visible_under_rls": await _assistant_notifications(token, "work_notifications"),
    }
    context.update(await _assistant_personal_context(token, user_id, role))
    if role in {"admin", "project_manager", "team_lead", "qc"}:
        qc_rows = await _assistant_rows(
            "qc_pdfs", token,
            params={"select": "file_name,project_id,latest_revision_code,latest_status,assigned_qc_id,updated_at", "order": "updated_at.desc", "limit": "300"},
        )
        qc_by_status: dict[str, int] = {}
        project_by_id = {str(item.get("id")): item.get("name", "Project") for item in projects}
        qc_items = []
        for row in qc_rows:
            status = str(row.get("latest_status") or "pending")
            qc_by_status[status] = qc_by_status.get(status, 0) + 1
            qc_items.append({"file": row.get("file_name"), "project": project_by_id.get(str(row.get("project_id")), "Project"), "revision": row.get("latest_revision_code"), "status": status, "updated_at": row.get("updated_at")})
        context["quality_review_work_visible_under_rls"] = {"counts_by_status": qc_by_status, "recent_files": qc_items[:80]}
    if role == "qc":
        context["qc_notifications_visible_under_rls"] = await _assistant_notifications(token, "qc_notifications")
    if role in {"admin", "project_manager", "team_lead", "hr"}:
        candidates = await _assistant_rows(
            "profiles", token,
            params={"select": "id,full_name,role,is_active", "role": "in.(employee,team_lead,project_manager)", "is_active": "eq.true", "limit": "300"},
        )
        people = {str(p.get("id")): p for p in candidates if p.get("id") and p.get("full_name")}
        workload: dict[str, dict] = {user_id_: {"open_tasks": 0, "overdue_tasks": 0, "estimated_hours": 0} for user_id_ in people}
        assignment_map: dict[str, set[str]] = {}
        for task in tasks:
            if task.get("assigned_to"):
                assignment_map.setdefault(str(task.get("id")), set()).add(str(task["assigned_to"]))
        for assignment in assignments:
            if assignment.get("task_id") and assignment.get("user_id"):
                assignment_map.setdefault(str(assignment["task_id"]), set()).add(str(assignment["user_id"]))
        for task in tasks:
            if str(task.get("status", "")).lower() == "completed":
                continue
            for assigned in assignment_map.get(str(task.get("id")), set()):
                if assigned in workload:
                    item = workload[assigned]
                    item["open_tasks"] += 1
                    if task.get("due_date") and task["due_date"] < today:
                        item["overdue_tasks"] += 1
                    item["estimated_hours"] += float(task.get("estimated_hours") or 0) / max(1, len(assignment_map.get(str(task.get("id")), set())))
        context["employee_workload_visible_under_rls"] = [
            {"name": people[person_id].get("full_name"), "role": people[person_id].get("role"), **counts}
            for person_id, counts in workload.items()
        ]
    return context, role


async def _assistant_staff_context(token: str, role: str) -> tuple[list[dict], list[dict], list[dict]]:
    project_select = "id,name,description,status,priority,start_date,due_date,project_manager_id"
    task_select = "id,title,description,status,priority,due_date,project_id,assigned_to,estimated_hours,actual_hours"
    project_query = {"select": project_select, "order": "created_at.desc", "limit": "200"}
    task_query = {"select": task_select, "order": "created_at.desc", "limit": "1000"}

    # The general project policies allow QC and HR to inspect project records for
    # compliance/reporting. Keep their copilot context limited to QC data instead.
    if role in {"qc", "hr"}:
        projects, tasks, assignments = await asyncio.gather(
            _assistant_rows("projects", token, params={"select": project_select, "limit": "200"}, required=True),
            _assistant_rows("tasks", token, params={"select": "id,title,status,priority,due_date,project_id", "limit": "1000"}, required=True),
            _assistant_rows("task_assignees", token, params={"select": "task_id,user_id", "limit": "2000"}),
        )
        return projects, tasks, assignments

    projects, tasks, assignments = await asyncio.gather(
        _assistant_rows("projects", token, params=project_query, required=True),
        _assistant_rows("tasks", token, params=task_query, required=True),
        _assistant_rows("task_assignees", token, params={"select": "task_id,user_id", "limit": "2000"}),
    )
    return projects, tasks, assignments


async def _assistant_client_context(token: str) -> tuple[list[dict], list[dict], list[dict]]:
    requests, overview, deliveries = await asyncio.gather(
        _assistant_rows("client_project_requests", token, params={"select": "id,name,description,status,priority,start_date,due_date,created_at", "order": "created_at.desc", "limit": "100"}, required=True),
        _assistant_db_request("POST", "rpc/client_project_overview", token, json_body={}),
        _assistant_rows("project_deliveries", token, params={"select": "folder_name,status,updated_at,project_id", "status": "eq.submitted_to_client", "order": "updated_at.desc", "limit": "100"}),
    )
    progress: list[dict] = []
    if overview.status_code < 400:
        payload = overview.json()
        if isinstance(payload, list):
            progress = payload[:100]
        elif isinstance(payload, dict):
            progress = payload.get("projects", payload.get("data", []))[:100]
    return requests, progress, deliveries


async def _assistant_personal_context(token: str, user_id: str, role: str) -> dict:
    """Read related workplace data through the user's JWT; RLS remains authoritative."""
    broad_roles = role in {"admin", "hr"}
    own_filter = {} if broad_roles else {"employee_id": f"eq.{user_id}"}
    score_filter = {} if broad_roles else {"user_id": f"eq.{user_id}"}
    moments_filter = {"user_id": f"eq.{user_id}"}
    attendance, leaves, scores, moments = await asyncio.gather(
        _assistant_rows("attendance", token, params={"select": "employee_id,attendance_date,status,check_in,check_out,work_hours", **own_filter, "order": "attendance_date.desc", "limit": "200"}),
        _assistant_rows("leave_requests", token, params={"select": "employee_id,leave_type,start_date,end_date,status", **own_filter, "order": "start_date.desc", "limit": "200"}),
        _assistant_rows("kpi_monthly_scores", token, params={"select": "user_id,reporting_month,overall_kpi,rating,trend_delta,insufficient_data", **score_filter, "order": "reporting_month.desc", "limit": "100"}),
        _assistant_rows("moments", token, params={"select": "caption,category,moment_date,created_at", **moments_filter, "order": "moment_date.desc", "limit": "20"}) if role != "client" else asyncio.sleep(0, result=[]),
    )
    context = {
        "attendance_records_visible_under_rls": attendance,
        "leave_records_visible_under_rls": leaves,
        "kpi_records_visible_under_rls": scores,
        "my_recent_moments": moments,
    }
    # Only add names where the same authenticated user is allowed to read those profiles.
    if broad_roles:
        visible_ids = {str(row.get("employee_id")) for row in attendance + leaves if row.get("employee_id")}
        visible_ids.update(str(row.get("user_id")) for row in scores if row.get("user_id"))
        if visible_ids:
            profiles = await _assistant_rows("profiles", token, params={"select": "id,full_name,role", "id": f"in.({','.join(sorted(visible_ids))})", "limit": "300"})
            names = {str(row["id"]): {"name": row.get("full_name"), "role": row.get("role")} for row in profiles if row.get("id")}
            context["authorized_people_names"] = names
    return context


async def _assistant_notifications(token: str, table: str) -> list[dict]:
    rows = await _assistant_rows(
        table, token,
        params={"select": "type,title,message,created_at,is_read,project_id", "order": "created_at.desc", "limit": "20"},
    )
    return [{"type": row.get("type"), "title": row.get("title"), "message": row.get("message"), "created_at": row.get("created_at"), "is_read": row.get("is_read")} for row in rows]


class AssistantHistoryMessage(BaseModel):
    role: Literal["user", "assistant"]
    content: str = Field(min_length=1, max_length=4000)


class AssistantChatRequest(BaseModel):
    message: str = Field(min_length=1, max_length=4000)
    history: list[AssistantHistoryMessage] = Field(default_factory=list, max_length=12)
    document_ids: list[UUID] = Field(default_factory=list, max_length=MAX_DOCUMENTS_PER_MESSAGE)
    language: Literal["en", "ta"] = "en"
    stream: bool = True


def _raise_assistant_provider_error(status_code: int) -> None:
    if status_code in {401, 403}:
        raise HTTPException(status_code=503, detail="QUADE Assist could not authenticate with the AI provider. Check the server-side AI_API_KEY.")
    if status_code == 429:
        raise HTTPException(status_code=429, detail="QUADE Assist is busy right now because the AI provider rate limit was reached. Please try again shortly.")
    if status_code >= 500:
        raise HTTPException(status_code=503, detail="The AI provider is temporarily unavailable. Please try again shortly.")
    raise HTTPException(status_code=503, detail="QUADE Assist could not get a response from its AI provider. Check the backend AI settings.")


def _provider_error_summary(response: httpx.Response) -> tuple[str, str]:
    """Return provider error code and a safe category, never its free-form text."""
    try:
        payload = response.json()
    except (ValueError, httpx.ResponseNotRead):
        return "unparseable_error", "Provider returned a non-JSON error response."
    error = payload.get("error", {}) if isinstance(payload, dict) else {}
    if not isinstance(error, dict):
        error = {}
    code = str(error.get("code") or error.get("type") or "provider_error")
    raw_message = str(error.get("message") or "").lower()
    # Map provider text to fixed categories. Do not log free-form provider text:
    # it could reflect a prompt containing private workplace information.
    code = re.sub(r"[^A-Za-z0-9_.:-]", "_", code)[:80]
    categories = (
        (r"invalid.{0,20}(api )?key|unauthorized|authentication", "authentication_rejected"),
        (r"model.{0,30}(not found|unavailable|does not exist)", "model_unavailable"),
        (r"rate.?limit|too many requests", "rate_limited"),
        (r"permission|forbidden|access denied", "access_denied"),
        (r"timeout|timed out", "provider_timeout"),
    )
    category = next((label for pattern, label in categories if re.search(pattern, raw_message)), "provider_error")
    return code, category


def _assistant_sse(event: dict) -> str:
    return f"data: {json.dumps(event, ensure_ascii=False, separators=(',', ':'))}\n\n"


@app.post("/api/assistant/chat")
async def assistant_chat(body: AssistantChatRequest, request: Request):
    request_id = request.state.request_id
    _assistant_logger.info(
        "assistant.request_started request_id=%s provider=%s model=%s key_present=%s url_present=%s",
        request_id, config.AI_PROVIDER, config.AI_MODEL or "unset", bool(config.AI_API_KEY), bool(config.AI_API_URL),
    )
    if not config.AI_API_KEY:
        _assistant_logger.error("assistant.configuration_missing request_id=%s setting=AI_API_KEY", request_id)
        raise HTTPException(status_code=503, detail="QUADE Assist AI is not configured. Add AI_API_KEY to the FastAPI backend environment.")
    if not config.AI_API_URL or not config.AI_MODEL:
        missing_setting = "AI_API_URL" if not config.AI_API_URL else "AI_MODEL"
        _assistant_logger.error("assistant.configuration_missing request_id=%s setting=%s", request_id, missing_setting)
        raise HTTPException(status_code=503, detail="QUADE Assist AI provider settings are incomplete. Configure AI_PROVIDER, AI_API_URL, and AI_MODEL in the FastAPI environment.")
    token = bearer(request.headers.get("authorization"))
    if not token:
        raise HTTPException(status_code=401, detail="Sign in to use QUADE Assist.")
    user_id = await _assistant_user_id(token)
    context, role = await _assistant_context(token, user_id)
    documents = []
    if body.document_ids:
        requested = list(dict.fromkeys(str(doc_id) for doc_id in body.document_ids))
        docs_response = await _assistant_rows(
            "assistant_documents", token,
            params={"select": "id,filename,extracted_text", "id": f"in.({','.join(requested)})", "created_by": f"eq.{user_id}"},
            required=True,
        )
        if len(docs_response) != len(requested):
            raise HTTPException(status_code=404, detail="One or more selected documents are no longer available to your account.")
        documents = [{"filename": row.get("filename", "Document"), "extracted_text": str(row.get("extracted_text", ""))[:14000]} for row in docs_response]
    context_text = json.dumps(context, ensure_ascii=False, separators=(",", ":"))[:35_000]
    system = build_system_prompt(role, body.language, str(context.get("user", {}).get("name") or ""), context_text, documents, _quote_date().isoformat())
    messages = [{"role": "system", "content": system}]
    messages.extend(clean_history([{"role": item.role, "content": item.content} for item in body.history]))
    messages.append({"role": "user", "content": body.message.strip()})
    assert _client is not None
    provider_payload = {
        "model": config.AI_MODEL,
        "messages": messages,
        "temperature": 0.25,
        "max_completion_tokens": 1200,
        "stream": body.stream,
    }
    provider_headers = {"Authorization": f"Bearer {config.AI_API_KEY}", "Content-Type": "application/json"}
    if body.stream:
        try:
            provider_request = _client.build_request(
                "POST", config.AI_API_URL, headers=provider_headers, json=provider_payload, timeout=config.AI_TIMEOUT,
            )
            response = await _client.send(provider_request, stream=True)
        except httpx.TimeoutException as exc:
            _assistant_logger.error("assistant.provider_timeout request_id=%s provider=%s", request_id, config.AI_PROVIDER)
            raise HTTPException(status_code=504, detail="QUADE Assist took too long to respond. Please try again.") from exc
        except httpx.HTTPError as exc:
            _assistant_logger.error("assistant.provider_connection_failed request_id=%s provider=%s error_type=%s", request_id, config.AI_PROVIDER, type(exc).__name__)
            raise HTTPException(status_code=502, detail="QUADE Assist could not reach its AI provider.") from exc
        if response.status_code >= 400:
            await response.aread()
            error_code, error_message = _provider_error_summary(response)
            _assistant_logger.error(
                "assistant.provider_rejected request_id=%s provider=%s status=%d error_code=%s error_message=%s",
                request_id, config.AI_PROVIDER, response.status_code, error_code, error_message,
            )
            await response.aclose()
            _raise_assistant_provider_error(response.status_code)

        async def stream_answer():
            emitted = False
            try:
                async for line in response.aiter_lines():
                    if not line.startswith("data:"):
                        continue
                    data = line[5:].strip()
                    if not data or data == "[DONE]":
                        continue
                    try:
                        chunk = json.loads(data)
                        if isinstance(chunk, dict) and isinstance(chunk.get("error"), dict):
                            error = chunk["error"]
                            error_code = re.sub(r"[^A-Za-z0-9_.:-]", "_", str(error.get("code") or error.get("type") or "provider_stream_error"))[:80]
                            _assistant_logger.error("assistant.provider_stream_rejected request_id=%s provider=%s error_code=%s", request_id, config.AI_PROVIDER, error_code)
                            yield _assistant_sse({"error": {"detail": "The AI provider returned an error while generating this reply. Please try again shortly."}})
                            return
                        delta = chunk.get("choices", [{}])[0].get("delta", {}).get("content")
                    except (ValueError, KeyError, IndexError, TypeError):
                        continue
                    if isinstance(delta, list):
                        delta = "".join(str(part.get("text", "")) for part in delta if isinstance(part, dict))
                    if isinstance(delta, str) and delta:
                        emitted = True
                        yield _assistant_sse({"delta": delta})
                if emitted:
                    yield _assistant_sse({"done": True, "model": config.AI_MODEL})
                else:
                    yield _assistant_sse({"error": {"detail": "The AI provider returned an empty response. Please try again."}})
            except httpx.TimeoutException:
                _assistant_logger.error("assistant.stream_timeout request_id=%s provider=%s", request_id, config.AI_PROVIDER)
                yield _assistant_sse({"error": {"detail": "QUADE Assist took too long to respond. Please try again."}})
            except httpx.HTTPError:
                _assistant_logger.error("assistant.stream_interrupted request_id=%s provider=%s", request_id, config.AI_PROVIDER)
                yield _assistant_sse({"error": {"detail": "The AI provider connection was interrupted. Please try again."}})
            finally:
                await response.aclose()

        return StreamingResponse(
            stream_answer(),
            media_type="text/event-stream",
            headers={"Cache-Control": "private, no-store, no-transform", "X-Accel-Buffering": "no"},
        )

    try:
        response = await _client.post(
            config.AI_API_URL,
            headers=provider_headers,
            json={**provider_payload, "stream": False},
            timeout=config.AI_TIMEOUT,
        )
    except httpx.TimeoutException as exc:
        _assistant_logger.error("assistant.provider_timeout request_id=%s provider=%s", request_id, config.AI_PROVIDER)
        raise HTTPException(status_code=504, detail="QUADE Assist took too long to respond. Please try again.") from exc
    except httpx.HTTPError as exc:
        _assistant_logger.error("assistant.provider_connection_failed request_id=%s provider=%s error_type=%s", request_id, config.AI_PROVIDER, type(exc).__name__)
        raise HTTPException(status_code=502, detail="QUADE Assist could not reach its AI provider.") from exc
    if response.status_code >= 400:
        error_code, error_message = _provider_error_summary(response)
        _assistant_logger.error(
            "assistant.provider_rejected request_id=%s provider=%s status=%d error_code=%s error_message=%s",
            request_id, config.AI_PROVIDER, response.status_code, error_code, error_message,
        )
        _raise_assistant_provider_error(response.status_code)
    try:
        payload = response.json()
        answer = payload["choices"][0]["message"]["content"]
        if isinstance(answer, list):
            answer = "\n".join(str(part.get("text", "")) for part in answer if isinstance(part, dict))
        answer = str(answer).strip()
    except (ValueError, KeyError, IndexError, TypeError) as exc:
        raise HTTPException(status_code=502, detail="The AI provider returned an unreadable response.") from exc
    if not answer:
        raise HTTPException(status_code=502, detail="The AI provider returned an empty response. Please try again.")
    return JSONResponse({"content": answer[:12000], "model": config.AI_MODEL}, headers={"Cache-Control": "private, no-store"})


@app.post("/api/assistant/documents")
async def assistant_upload_document(request: Request, file: UploadFile = File(...)):
    token = bearer(request.headers.get("authorization"))
    if not token:
        raise HTTPException(status_code=401, detail="Sign in to upload a document.")
    user_id = await _assistant_user_id(token)
    safe_filename = (file.filename or "").replace("\\", "/").split("/")[-1].strip()[:200]
    try:
        content = await file.read(MAX_DOCUMENT_BYTES + 1)
    finally:
        await file.close()
    try:
        file_type, extracted_text = extract_document(safe_filename, content)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    response = await _assistant_db_request(
        "POST", "assistant_documents", token,
        json_body={"created_by": user_id, "filename": safe_filename, "file_type": file_type, "extracted_text": extracted_text},
        prefer="return=representation",
    )
    if response.status_code >= 400:
        raise HTTPException(status_code=503, detail="The document could not be saved. Apply the QUADE Assist database migration and try again.")
    try:
        row = response.json()[0]
    except (ValueError, IndexError, TypeError) as exc:
        raise HTTPException(status_code=502, detail="The document was processed but its saved record could not be loaded.") from exc
    return JSONResponse({"id": row.get("id"), "filename": row.get("filename"), "file_type": row.get("file_type"), "created_at": row.get("created_at")}, headers={"Cache-Control": "private, no-store"})


async def _quote_for_day(user_id: str, quote_date: date, token: str) -> dict:
    response = await _daily_db_request(
        "GET",
        "daily_employee_quotes",
        token,
        params={
            "select": "id,user_id,quote_date,quote_id,quote_text,author,source,liked,dismissed_at,created_at",
            "user_id": f"eq.{user_id}",
            "quote_date": f"eq.{quote_date.isoformat()}",
            "limit": "1",
        },
    )
    rows = response.json()
    return rows[0] if rows else {}


@app.get("/api/daily-quote")
async def daily_quote(request: Request):
    token = bearer(request.headers.get("authorization"))
    if not token:
        raise HTTPException(status_code=401, detail="Sign in required.")
    user_id = await _daily_user_id(token)
    today = _quote_date()
    assigned = await _quote_for_day(user_id, today, token)
    if not assigned:
        recent_response = await _daily_db_request(
            "GET",
            "daily_employee_quotes",
            token,
            params={
                "select": "quote_id",
                "user_id": f"eq.{user_id}",
                "and": f"(quote_date.gte.{(today - timedelta(days=30)).isoformat()},quote_date.lt.{today.isoformat()})",
                "order": "quote_date.desc",
                "limit": "30",
            },
        )
        recent_ids = {str(row["quote_id"]) for row in recent_response.json() if row.get("quote_id") is not None}
        assert _client is not None
        pool, source = await get_quote_pool(_client)
        for selected in quote_candidates(pool, recent_ids):
            result = await _daily_db_request(
                "POST",
                "rpc/daily_quote_assign",
                token,
                allow_quote_conflict=True,
                json={
                    "p_quote_id": selected["quote_id"],
                    "p_quote_text": selected["quote_text"],
                    "p_author": selected["author"],
                    "p_source": source,
                    "p_quote_date": today.isoformat(),
                },
            )
            if result.status_code < 400:
                break
        # The RPC is idempotent; read its canonical row in case another login
        # assigned today's quote at the same time.
        assigned = await _quote_for_day(user_id, today, token)
    if not assigned:
        raise HTTPException(status_code=503, detail="No unused daily quote is available right now. Please try again later.")
    return JSONResponse(assigned, headers={"Cache-Control": "private, no-store"})


class LikeDailyQuote(BaseModel):
    quote_date: date
    liked: bool


@app.patch("/api/daily-quote/like")
async def like_daily_quote(body: LikeDailyQuote, request: Request):
    token = bearer(request.headers.get("authorization"))
    if not token:
        raise HTTPException(status_code=401, detail="Sign in required.")
    user_id = await _daily_user_id(token)
    if body.quote_date != _quote_date():
        raise HTTPException(status_code=409, detail="Only today's assigned quote can be liked.")
    await _daily_db_request(
        "POST",
        "rpc/daily_quote_set_liked",
        token,
        json={"p_quote_date": body.quote_date.isoformat(), "p_liked": body.liked},
    )
    assigned = await _quote_for_day(user_id, body.quote_date, token)
    if not assigned:
        raise HTTPException(status_code=404, detail="Today's quote was not found.")
    return JSONResponse(assigned, headers={"Cache-Control": "private, no-store"})


class DismissDailyQuote(BaseModel):
    quote_date: date
    dismissed: bool = True


@app.patch("/api/daily-quote/dismiss")
async def dismiss_daily_quote(body: DismissDailyQuote, request: Request):
    token = bearer(request.headers.get("authorization"))
    if not token:
        raise HTTPException(status_code=401, detail="Sign in required.")
    user_id = await _daily_user_id(token)
    if body.quote_date != _quote_date():
        raise HTTPException(status_code=409, detail="Only today's quote can be dismissed.")
    await _daily_db_request(
        "POST",
        "rpc/daily_quote_set_dismissed",
        token,
        json={"p_quote_date": body.quote_date.isoformat(), "p_dismissed": body.dismissed},
    )
    assigned = await _quote_for_day(user_id, body.quote_date, token)
    if not assigned:
        raise HTTPException(status_code=404, detail="Today's quote was not found.")
    return JSONResponse(assigned, headers={"Cache-Control": "private, no-store"})


@app.get("/api/engineering/projects/{project_id}/work-orders")
async def engineering_project_work_orders(project_id: str, request: Request):
    """Read engineering work orders from the second PostgreSQL under the Supabase user's scope."""
    if not config.ENGINEERING_DATABASE_URL or _engineering_pool is None:
        raise HTTPException(status_code=503, detail="The engineering database is not connected yet.")
    token = bearer(request.headers.get("authorization"))
    if not token:
        raise HTTPException(status_code=401, detail="Sign in to view project work orders.")
    try:
        user_id = await _assistant_user_id(token)
        if not re.fullmatch(r"[0-9a-fA-F-]{36}", project_id):
            raise HTTPException(status_code=404, detail="Project not found or unavailable to your account.")

        profiles = await _assistant_rows(
            "profiles", token,
            params={"select": "id,role,is_active", "id": f"eq.{user_id}", "limit": "1"},
            required=True,
        )
        role = str(profiles[0].get("role") or "").lower() if profiles else ""
        if role not in {"admin", "project_manager", "team_lead", "employee", "qc"}:
            raise HTTPException(status_code=403, detail="You do not have access to engineering work orders.")

        # An RLS-scoped Supabase lookup is the authorization check for the project
        # before the second database is queried.
        visible_projects = await _assistant_rows(
            "projects", token,
            params={"select": "id", "id": f"eq.{project_id}", "limit": "1"},
            required=True,
        )
        if not visible_projects:
            raise HTTPException(status_code=404, detail="Project not found or unavailable to your account.")

        try:
            from uuid import UUID as _UUID
            supabase_project_id = _UUID(project_id)
        except ValueError as exc:
            raise HTTPException(status_code=404, detail="Project not found or unavailable to your account.") from exc

        async with _engineering_pool.acquire() as conn:
            link = await conn.fetchrow(
                "select engineering_project_id from public.quade_supabase_project_links where supabase_project_id = $1",
                supabase_project_id,
            )
            if not link:
                return {"project_linked": False, "identity_linked": True, "items": []}

            engineering_user_id = None
            if role in {"employee", "qc"}:
                user_link = await conn.fetchrow(
                    "select engineering_user_id from public.quade_supabase_user_links where supabase_user_id = $1",
                    _UUID(user_id),
                )
                engineering_user_id = user_link["engineering_user_id"] if user_link else None
                if not engineering_user_id:
                    return {"project_linked": True, "identity_linked": False, "items": []}

            filters = ""
            query_args = [link["engineering_project_id"]]
            if role == "employee":
                query_args.append(engineering_user_id)
                filters = """
                    and (
                        wo.assigned_engineer_id = $2
                        or wo.assigned_2d_engineer_id = $2
                        or exists (
                            select 1 from public.work_order_breakdowns assigned_breakdown
                            where assigned_breakdown.work_order_id = wo.id
                              and assigned_breakdown.assigned_engineer_id = $2
                        )
                    )
                """
            elif role == "qc":
                query_args.append(engineering_user_id)
                filters = """
                    and (
                        wo.assigned_qc_id = $2
                        or exists (
                            select 1 from public.work_order_breakdowns assigned_breakdown
                            where assigned_breakdown.work_order_id = wo.id
                              and assigned_breakdown.assigned_qc_id = $2
                        )
                    )
                """

            work_orders = await conn.fetch(
                """
                select wo.id, wo.code, wo.wo_number, wo.title, wo.scope,
                       wo.room_name, wo.room_number, wo.mod_number, wo.level,
                       wo.quantity, wo.is_mockup, wo.rfi_ref, wo.arch_plan_ref,
                       wo.arch_elevation_ref, wo.similar_elevation_ref,
                       wo.work_type, wo.product_type, wo.status, wo.eng_status,
                       wo.qc_status, wo.priority, wo.due_date, wo.target_date,
                       wo.eng_estimated_hours, wo.qc_estimated_hours,
                       wo.eng_actual_hours, wo.qc_actual_hours,
                       wo.eng_planned_date, wo.qc_planned_date
                from public.work_orders wo
                where wo.project_id = $1
                """ + filters + " order by coalesce(wo.due_date, wo.target_date) nulls last, wo.created_at desc",
                *query_args,
            )
            order_ids = [row["id"] for row in work_orders]
            breakdowns = []
            if order_ids:
                breakdown_filters = ""
                breakdown_args = [order_ids]
                if role == "employee":
                    breakdown_args.append(engineering_user_id)
                    breakdown_filters = " and b.assigned_engineer_id = $2"
                elif role == "qc":
                    breakdown_args.append(engineering_user_id)
                    breakdown_filters = " and b.assigned_qc_id = $2"
                breakdowns = await conn.fetch(
                    """
                    select b.id, b.work_order_id, b.category, b.task_name, b.status,
                           b.estimated_hours, b.actual_hours, b.planned_date
                    from public.work_order_breakdowns b
                    where b.work_order_id = any($1::uuid[])
                    """ + breakdown_filters + " order by b.sequence_order, b.created_at",
                    *breakdown_args,
                )

        breakdowns_by_order = {}
        for row in breakdowns:
            breakdowns_by_order.setdefault(str(row["work_order_id"]), []).append({
                "id": str(row["id"]), "category": row["category"], "task_name": row["task_name"],
                "status": row["status"], "estimated_hours": row["estimated_hours"],
                "actual_hours": row["actual_hours"],
                "planned_date": row["planned_date"].isoformat() if row["planned_date"] else None,
            })
        items = [{
            "id": str(row["id"]), "code": row["code"], "title": row["title"],
            "work_order_number": row["wo_number"], "scope": row["scope"],
            "room_name": row["room_name"], "room_number": row["room_number"],
            "mod_number": row["mod_number"], "level": row["level"],
            "quantity": row["quantity"], "is_mockup": row["is_mockup"],
            "rfi_ref": row["rfi_ref"], "arch_plan_ref": row["arch_plan_ref"],
            "arch_elevation_ref": row["arch_elevation_ref"],
            "similar_elevation_ref": row["similar_elevation_ref"],
            "work_type": row["work_type"], "product_type": row["product_type"],
            "status": row["status"], "engineering_status": row["eng_status"],
            "qc_status": row["qc_status"], "priority": row["priority"],
            "due_date": (row["due_date"] or row["target_date"]).isoformat() if (row["due_date"] or row["target_date"]) else None,
            "engineering_estimated_hours": row["eng_estimated_hours"],
            "qc_estimated_hours": row["qc_estimated_hours"],
            "engineering_actual_hours": row["eng_actual_hours"],
            "qc_actual_hours": row["qc_actual_hours"],
            "engineering_planned_date": row["eng_planned_date"].isoformat() if row["eng_planned_date"] else None,
            "qc_planned_date": row["qc_planned_date"].isoformat() if row["qc_planned_date"] else None,
            "breakdowns": breakdowns_by_order.get(str(row["id"]), []),
        } for row in work_orders]
        return {"project_linked": True, "identity_linked": True, "items": items}
    except HTTPException:
        raise
    except Exception as exc:
        _engineering_logger.warning(
            "engineering_work_orders.failed request_id=%s error_class=%s",
            getattr(request.state, "request_id", "unknown"), type(exc).__name__,
        )
        raise HTTPException(status_code=503, detail="Engineering work orders could not be loaded.") from exc


@app.get("/api/engineering/admin/summary")
async def engineering_admin_summary(request: Request):
    """Return aggregate engineering metrics for projects visible to an Admin in Supabase."""
    if not config.ENGINEERING_DATABASE_URL or _engineering_pool is None:
        raise HTTPException(status_code=503, detail="The engineering database is not connected yet.")
    token = bearer(request.headers.get("authorization"))
    if not token:
        raise HTTPException(status_code=401, detail="Sign in to view engineering metrics.")
    try:
        user_id = await _assistant_user_id(token)
        profiles = await _assistant_rows(
            "profiles", token,
            params={"select": "role", "id": f"eq.{user_id}", "limit": "1"},
            required=True,
        )
        role = str(profiles[0].get("role") or "").lower() if profiles else ""
        if role != "admin":
            raise HTTPException(status_code=403, detail="Admin access is required for company-wide engineering metrics.")

        visible_projects = await _assistant_rows(
            "projects", token,
            params={"select": "id"},
            required=True,
        )
        from uuid import UUID as _UUID
        project_ids = []
        for row in visible_projects:
            try:
                project_ids.append(_UUID(str(row.get("id"))))
            except (TypeError, ValueError):
                continue

        today = _quote_date()
        week_start = today - timedelta(days=6)
        days = [week_start + timedelta(days=offset) for offset in range(7)]
        empty_week = [{"date": day.isoformat(), "day": day.strftime("%a"), "hours": 0} for day in days]
        if not project_ids:
            return {
                "linked_project_count": 0, "unlinked_project_count": 0,
                "active_work_orders": 0, "pending_qc": 0, "total_hours": 0,
                "weekly_hours": empty_week,
            }

        async with _engineering_pool.acquire() as conn:
            links = await conn.fetch(
                """select supabase_project_id, engineering_project_id
                   from public.quade_supabase_project_links
                   where supabase_project_id = any($1::uuid[])""",
                project_ids,
            )
            engineering_ids = [row["engineering_project_id"] for row in links]
            if not engineering_ids:
                return {
                    "linked_project_count": 0, "unlinked_project_count": len(project_ids),
                    "active_work_orders": None, "pending_qc": None, "total_hours": None,
                    "weekly_hours": None,
                }

            metrics = await conn.fetchrow(
                """select
                     count(*) filter (where lower(coalesce(status::text, '')) not in
                       ('approved','qc approved','completed','complete','done','cancelled','canceled','archived','closed')) as active_work_orders,
                     count(*) filter (where lower(coalesce(qc_status, 'pending')) not in
                       ('approved','qc approved','completed','complete','done','cancelled','canceled','archived','closed')) as pending_qc
                   from public.work_orders where project_id = any($1::uuid[])""",
                engineering_ids,
            )
            hours_total = await conn.fetchval(
                "select coalesce(sum(hours), 0) from public.time_logs where project_id = any($1::uuid[])",
                engineering_ids,
            )
            hourly_rows = await conn.fetch(
                """select work_date, coalesce(sum(hours), 0) as hours
                   from public.time_logs
                   where project_id = any($1::uuid[]) and work_date between $2 and $3
                   group by work_date order by work_date""",
                engineering_ids, week_start, today,
            )

        hours_by_date = {row["work_date"].isoformat(): float(row["hours"] or 0) for row in hourly_rows}
        return {
            "linked_project_count": len(links),
            "unlinked_project_count": max(0, len(project_ids) - len(links)),
            "active_work_orders": int(metrics["active_work_orders"] or 0),
            "pending_qc": int(metrics["pending_qc"] or 0),
            "total_hours": float(hours_total or 0),
            "weekly_hours": [{"date": day.isoformat(), "day": day.strftime("%a"), "hours": hours_by_date.get(day.isoformat(), 0)} for day in days],
        }
    except HTTPException:
        raise
    except Exception as exc:
        _engineering_logger.warning(
            "engineering_admin_summary.failed request_id=%s error_class=%s",
            getattr(request.state, "request_id", "unknown"), type(exc).__name__,
        )
        raise HTTPException(status_code=503, detail="Engineering dashboard metrics could not be loaded.") from exc


@app.api_route("/api/{path:path}", methods=sorted(ALLOWED_METHODS))
async def proxy(path: str, request: Request):
    if config.missing():
        return JSONResponse({"message": "API is not configured: backend/.env is missing " + ", ".join(config.missing()) + "."}, status_code=503)
    if not path_allowed(path):
        return JSONResponse({"message": "Not found"}, status_code=404)

    token = bearer(request.headers.get("authorization"))
    if not token:
        return JSONResponse({"message": "Sign in required"}, status_code=401)

    declared = request.headers.get("content-length")
    if declared and declared.isdigit() and int(declared) > config.MAX_BODY_BYTES:
        return JSONResponse({"message": "Request too large"}, status_code=413)
    body = await request.body()
    if len(body) > config.MAX_BODY_BYTES:
        return JSONResponse({"message": "Request too large"}, status_code=413)

    assert _client is not None
    try:
        up = await _client.request(
            request.method,
            f"{config.SUPABASE_URL}/{path}",
            params=list(request.query_params.multi_items()),
            content=body or None,
            headers=upstream_headers(dict(request.headers), token, config.SUPABASE_KEY),
        )
    except httpx.TimeoutException:
        return JSONResponse({"message": "Database timed out"}, status_code=504)
    except httpx.HTTPError:
        return JSONResponse({"message": "Database unreachable"}, status_code=502)

    return Response(content=up.content, status_code=up.status_code, headers=response_headers(dict(up.headers)))
