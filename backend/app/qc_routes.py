"""Automated Drawing Quality Review (R1-R6 + B1) routes for QUADE Connect."""
from __future__ import annotations

import os
import tempfile
from collections import OrderedDict
from datetime import datetime, timezone
from typing import Any
from urllib.parse import quote
from uuid import uuid4

import httpx
from fastapi import APIRouter, File, Form, HTTPException, Request, Response, UploadFile

from . import config
from .qc_automation.pipeline import ReviewPipeline
from .qc_automation.reporting import ReportExporter
from .rules import bearer

router = APIRouter(prefix="/api/qc-automation", tags=["QC Automation"])

ALLOWED_ROLES = {"qc", "admin", "project_manager", "team_lead", "employee"}
_PIPELINE = ReviewPipeline()
_MAX_CACHED_REPORTS = 40
_REPORT_CACHE: OrderedDict[str, dict[str, Any]] = OrderedDict()


def _supabase_headers(token: str) -> dict[str, str]:
    return {
        "apikey": config.SUPABASE_KEY,
        "authorization": f"Bearer {token}",
        "accept": "application/json",
    }


async def _verify_user(request: Request) -> tuple[str, dict[str, Any]]:
    token = bearer(request.headers.get("authorization"))
    if not token:
        raise HTTPException(status_code=401, detail="Sign in required to run QC Automation.")
    if config.missing():
        raise HTTPException(status_code=503, detail="Supabase API configuration is incomplete.")
    async with httpx.AsyncClient(timeout=config.REQUEST_TIMEOUT) as client:
        user_res = await client.get(
            f"{config.SUPABASE_URL}/auth/v1/user",
            headers=_supabase_headers(token),
        )
        if user_res.status_code != 200:
            raise HTTPException(status_code=401, detail="Session expired. Please sign in again.")
        user = user_res.json()
        user_id = user.get("id")
        if not user_id:
            raise HTTPException(status_code=401, detail="Invalid user session.")
        prof_res = await client.get(
            f"{config.SUPABASE_URL}/rest/v1/profiles",
            headers=_supabase_headers(token),
            params={"id": f"eq.{user_id}", "select": "id,full_name,email,role,is_active"},
        )
        if prof_res.status_code >= 400 or not prof_res.json():
            raise HTTPException(status_code=403, detail="User profile not found.")
        profile = prof_res.json()[0]
        if profile.get("is_active") is False:
            raise HTTPException(status_code=403, detail="Account is inactive.")
        role = str(profile.get("role") or "").lower()
        if role not in ALLOWED_ROLES:
            raise HTTPException(status_code=403, detail="Your role does not have access to QC Automation.")
        return token, profile


def _cache_report(record: dict[str, Any]) -> None:
    report_id = record["report_id"]
    if report_id in _REPORT_CACHE:
        _REPORT_CACHE.move_to_end(report_id)
    _REPORT_CACHE[report_id] = record
    while len(_REPORT_CACHE) > _MAX_CACHED_REPORTS:
        _REPORT_CACHE.popitem(last=False)


def _compute_readiness(report_dict: dict[str, Any]) -> int:
    cond_summary = report_dict.get("condition_summary") or {}
    total = int(cond_summary.get("total_conditions") or 0)
    passed = int(cond_summary.get("true_count") or 0)
    if total <= 0:
        return 100 if report_dict.get("overall_status") == "PASS" else 50
    return max(0, min(100, round((passed * 100) / total)))


@router.post("/analyze")
async def analyze_pdf(
    request: Request,
    file: UploadFile | None = File(default=None),
    storage_path: str | None = Form(default=None),
    bucket: str = Form(default="qc-pdfs"),
    file_name: str | None = Form(default=None),
    project_id: str | None = Form(default=None),
):
    token, profile = await _verify_user(request)

    pdf_bytes: bytes | None = None
    resolved_name = file_name or "drawing.pdf"

    if file is not None:
        resolved_name = file.filename or resolved_name
        if not resolved_name.lower().endswith(".pdf"):
            raise HTTPException(status_code=400, detail="Only PDF files (.pdf) are supported.")
        pdf_bytes = await file.read()
    elif storage_path:
        clean_bucket = bucket.strip("/") or "qc-pdfs"
        encoded_path = "/".join(quote(part, safe="") for part in storage_path.strip("/").split("/"))
        async with httpx.AsyncClient(timeout=config.REQUEST_TIMEOUT) as client:
            dl_res = await client.get(
                f"{config.SUPABASE_URL}/storage/v1/object/{clean_bucket}/{encoded_path}",
                headers={"apikey": config.SUPABASE_KEY, "authorization": f"Bearer {token}"},
            )
            if dl_res.status_code >= 400:
                raise HTTPException(
                    status_code=404,
                    detail="Could not download the selected PDF from Supabase Storage.",
                )
            pdf_bytes = dl_res.content
        if not file_name:
            resolved_name = os.path.basename(storage_path) or "drawing.pdf"
    else:
        raise HTTPException(status_code=400, detail="Provide either a PDF upload or a storage_path.")

    if not pdf_bytes:
        raise HTTPException(status_code=400, detail="The PDF file is empty.")

    safe_name = os.path.basename(resolved_name)
    if not safe_name.lower().endswith(".pdf"):
        safe_name = f"{safe_name}.pdf"

    report_id = str(uuid4())
    tmp_path: str | None = None
    try:
        with tempfile.NamedTemporaryFile(suffix=".pdf", delete=False) as tmp:
            tmp.write(pdf_bytes)
            tmp_path = tmp.name
        report = _PIPELINE.process_pdf(tmp_path)
        report.report_id = report_id
        report.file = safe_name
    except Exception as exc:
        raise HTTPException(status_code=422, detail=f"Failed to process PDF: {exc}") from exc
    finally:
        if tmp_path and os.path.exists(tmp_path):
            try:
                os.unlink(tmp_path)
            except OSError:
                pass

    report_dict = report.model_dump()
    readiness = _compute_readiness(report_dict)
    record = {
        "report_id": report_id,
        "project_id": project_id,
        "file_name": safe_name,
        "overall_status": report.overall_status,
        "readiness_score": readiness,
        "created_by": profile.get("full_name") or profile.get("email") or "User",
        "created_at": datetime.now(timezone.utc).isoformat(),
        "report_obj": report,
        "pdf_bytes": pdf_bytes,
        "report": report_dict,
    }
    _cache_report(record)

    return {k: v for k, v in record.items() if k not in ("report_obj", "pdf_bytes")}


@router.get("/reports")
async def list_reports(request: Request):
    await _verify_user(request)
    items = []
    for rec in reversed(_REPORT_CACHE.values()):
        rep = rec["report"]
        items.append(
            {
                "report_id": rec["report_id"],
                "project_id": rec.get("project_id"),
                "file_name": rec["file_name"],
                "overall_status": rec["overall_status"],
                "readiness_score": rec["readiness_score"],
                "total_pages": (rep.get("summary") or {}).get("total_pages", 0),
                "true_count": (rep.get("condition_summary") or {}).get("true_count", 0),
                "false_count": (rep.get("condition_summary") or {}).get("false_count", 0),
                "created_by": rec["created_by"],
                "created_at": rec["created_at"],
            }
        )
    return {"items": items}


@router.get("/reports/{report_id}/page/{page_num}/image")
async def render_page_image(report_id: str, page_num: int, request: Request, dpi: int = 150):
    await _verify_user(request)
    rec = _REPORT_CACHE.get(report_id)
    if not rec:
        raise HTTPException(status_code=404, detail="QC report expired from cache. Re-run analysis.")
    try:
        import fitz

        doc = fitz.open(stream=rec["pdf_bytes"], filetype="pdf")
        if page_num < 1 or page_num > len(doc):
            doc.close()
            raise HTTPException(status_code=404, detail="Page number out of range.")
        page = doc[page_num - 1]
        zoom = max(0.5, min(3.0, dpi / 72.0))
        pix = page.get_pixmap(matrix=fitz.Matrix(zoom, zoom), alpha=False)
        png_bytes = pix.tobytes("png")
        doc.close()
        return Response(content=png_bytes, media_type="image/png")
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Could not render page image: {exc}") from exc


@router.get("/reports/{report_id}/export")
async def export_report(report_id: str, request: Request, fmt: str = "pdf"):
    await _verify_user(request)
    rec = _REPORT_CACHE.get(report_id)
    if not rec:
        raise HTTPException(status_code=404, detail="QC report expired from cache. Re-run analysis.")
    report = rec["report_obj"]
    base = os.path.splitext(rec["file_name"])[0]
    mode = fmt.lower().strip()
    if mode == "json":
        return Response(
            content=ReportExporter.to_json(report),
            media_type="application/json",
            headers={"Content-Disposition": f'attachment; filename="{base}_qc_audit.json"'},
        )
    if mode == "csv":
        return Response(
            content=ReportExporter.to_csv(report),
            media_type="text/csv",
            headers={"Content-Disposition": f'attachment; filename="{base}_qc_audit.csv"'},
        )
    if mode == "pdf":
        pdf_out = ReportExporter.to_pdf(report)
        return Response(
            content=pdf_out,
            media_type="application/pdf",
            headers={"Content-Disposition": f'attachment; filename="{base}_qc_audit.pdf"'},
        )
    raise HTTPException(status_code=400, detail="Unsupported export format. Use pdf, csv, or json.")


@router.post("/reports/{report_id}/ai-explain")
async def explain_report(report_id: str, request: Request):
    await _verify_user(request)
    rec = _REPORT_CACHE.get(report_id)
    if not rec:
        raise HTTPException(status_code=404, detail="QC report expired from cache. Re-run analysis.")

    rep = rec["report"]
    failed = [c for c in (rep.get("all_conditions") or []) if c.get("result") in ("FALSE", "REVIEW")]
    summary_lines = [
        f"- [{c.get('condition_id')}] {c.get('condition_name')}: {c.get('result')} — {c.get('message')}"
        for c in failed[:20]
    ]

    if config.AI_API_KEY and config.AI_API_URL and config.AI_MODEL:
        prompt = (
            f"You are a senior architectural millwork QC lead reviewing '{rec['file_name']}' "
            f"(Status: {rec['overall_status']}, Readiness: {rec['readiness_score']}%).\n"
            f"Flagged rule conditions:\n" + ("\n".join(summary_lines) or "None — all checks passed.") + "\n\n"
            "Write a concise, actionable redline summary grouped by CAD fix priority for the engineer."
        )
        try:
            async with httpx.AsyncClient(timeout=config.AI_TIMEOUT) as client:
                ai_res = await client.post(
                    config.AI_API_URL,
                    headers={"Authorization": f"Bearer {config.AI_API_KEY}", "Content-Type": "application/json"},
                    json={
                        "model": config.AI_MODEL,
                        "messages": [{"role": "user", "content": prompt}],
                        "temperature": 0.2,
                    },
                )
                if ai_res.status_code < 400:
                    data = ai_res.json()
                    text = data["choices"][0]["message"]["content"]
                    return {"explanation": text, "provider": config.AI_MODEL}
        except Exception:
            pass

    if not failed:
        fallback = (
            f"All automated R1–R6 and B1 checks passed for {rec['file_name']} "
            f"({rec['readiness_score']}% readiness). Ready for formal QC sign-off."
        )
    else:
        fallback = (
            f"Automated QC Summary for {rec['file_name']} ({rec['readiness_score']}% readiness):\n\n"
            + "\n".join(summary_lines)
            + "\n\nRecommended Action: Address all FALSE items on the marked sheets and re-upload the revised PDF."
        )
    return {"explanation": fallback, "provider": "rule-engine"}
