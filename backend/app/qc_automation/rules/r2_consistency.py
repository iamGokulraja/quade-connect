"""
R2: Multi-sheet Consistency

Checks exactly 5 conditions (document-level, comparing all sheets):
  1. Job number     — must be identical on every sheet
  2. Module number  — must be identical on every sheet
  3. Site address   — must be identical on every sheet
  4. Project name   — must be identical on every sheet
  5. Room name      — must be identical on every sheet

NOTE:
  • Sheet number is intentionally NOT checked for consistency here (R3 handles that).
  • N/A values are skipped from comparison (a sheet with N/A does not break consistency).
  • If a value is only present on one sheet it is not compared (no conflict).
"""

from typing import List, Tuple, Dict
from collections import Counter
from ..models import TitleBlock, CheckResult, RuleCondition, Status, ConditionResult
import logging

logger = logging.getLogger(__name__)

# Exactly the 5 fields per spec (NO sheet_number, NO issue_date)
FIELDS = [
    ("R2.1", "job_number",    "Job Number"),
    ("R2.2", "module_number", "Module Number"),
    ("R2.3", "site_address",  "Site Address"),
    ("R2.4", "project_name",  "Project Name"),
    ("R2.5", "room_name",     "Room Name"),
]

_SKIP_VALS = {"NA", "N/A", "N.A.", "NONE", "-", "--", "—", ""}


def _norm(v: str) -> str:
    """Normalise for comparison: upper-case, collapse whitespace."""
    return " ".join((v or "").upper().strip().split())


def check_r2(pages_title_blocks: List[Tuple[int, TitleBlock]]) -> Tuple[CheckResult, List[CheckResult]]:
    per_page_results: List[CheckResult] = []
    all_doc_conditions: List[RuleCondition] = []

    if not pages_title_blocks:
        return CheckResult(
            rule_id="R2",
            rule_name="Multi-sheet Consistency",
            status="PASS",
            message="No pages to compare.",
            confidence=1.0,
            conditions=[]
        ), []

    if len(pages_title_blocks) == 1:
        # Single sheet — consistency trivially satisfied
        conds = []
        for cid, _, name in FIELDS:
            c = RuleCondition(
                condition_id=cid,
                condition_name=name,
                expected="Identical value on all sheets",
                actual="Single sheet — no cross-sheet comparison needed",
                result="TRUE",
                message=f"Single-sheet package; {name} consistency satisfied automatically.",
            )
            conds.append(c)
            all_doc_conditions.append(c)
        p_num = pages_title_blocks[0][0]
        per_page_results.append(CheckResult(
            rule_id="R2",
            rule_name="Multi-sheet Consistency",
            status="PASS",
            message=f"Sheet {p_num}: Single sheet — consistency satisfied.",
            confidence=1.0,
            page_number=p_num,
            conditions=conds,
        ))
        return CheckResult(
            rule_id="R2",
            rule_name="Multi-sheet Consistency",
            status="PASS",
            message="Single-sheet package — R2 consistency satisfied.",
            confidence=1.0,
            conditions=all_doc_conditions,
        ), per_page_results

    # ── Step 1: collect raw values per field per page ─────────────────
    field_vals: Dict[str, Dict[int, str]] = {fk: {} for _, fk, _ in FIELDS}

    for page_num, tb in pages_title_blocks:
        if tb is None:
            continue
        for _, fk, _ in FIELDS:
            field = getattr(tb, fk, None)
            raw = (field.value or "").strip() if field else ""
            norm = _norm(raw)
            if norm and norm not in _SKIP_VALS:
                field_vals[fk][page_num] = norm
            else:
                field_vals[fk][page_num] = "" # Missing / Blank on this page

    # ── Step 2: find dominant value and mismatches ───────────────────────────
    dominant: Dict[str, str] = {}
    mismatches: Dict[str, Dict] = {}   # field_key → { dominant, bad_pages }

    for _, fk, name in FIELDS:
        vals = field_vals[fk]
        present_vals = [v for v in vals.values() if v]
        if len(present_vals) == 0:
            dominant[fk] = ""
            mismatches[fk] = {"dominant": "MISSING", "bad_pages": {p: "MISSING" for p in vals}}
            continue
            
        counts = Counter(present_vals)
        dom_val, _ = counts.most_common(1)[0]
        dominant[fk] = dom_val
        
        # Check every sheet against dominant value
        bad = {}
        for p, v in vals.items():
            if not v:
                bad[p] = "MISSING"
            elif v != dom_val:
                bad[p] = v
                
        if bad:
            mismatches[fk] = {"dominant": dom_val, "bad_pages": bad}

    # ── Step 3: document-level condition rows (one per field) ────────────────
    doc_conds: List[RuleCondition] = []
    total_false = 0

    for cid, fk, name in FIELDS:
        dom = dominant.get(fk, "")
        if fk in mismatches:
            bad = mismatches[fk]["bad_pages"]
            result: ConditionResult = "FALSE"
            if dom == "":
                actual = "MISSING — not found on any sheet"
                msg = f"{name} is missing across all sheets — FAIL."
            else:
                actual = (
                    f"Mismatch (Dominant: '{dom}') — differing/missing on "
                    f"sheet(s): " + ", ".join(f"{p}='{v}'" for p, v in bad.items())
                )
                msg = f"{name} is inconsistent or missing: {actual}."
            total_false += 1
        else:
            result = "TRUE"
            actual = f"Consistent: '{dom}'"
            msg = f"{name} is identical across all sheets: '{dom}'."

        c = RuleCondition(
            condition_id=cid,
            condition_name=name,
            expected="Identical non-blank value on all sheets",
            actual=actual,
            result=result,
            message=msg,
        )
        doc_conds.append(c)
        all_doc_conditions.append(c)

    # ── Step 4: per-page results ─────────────────────────────────────────────
    for page_num, tb in pages_title_blocks:
        page_conds: List[RuleCondition] = []
        page_issues: List[str] = []

        for cid, fk, name in FIELDS:
            if fk not in mismatches:
                # No cross-sheet mismatch → this page is fine
                result = "TRUE"
                act = f"Matches document value '{dominant.get(fk, '')}'"
                pm = f"Sheet {page_num}: {name} is consistent."
            else:
                dom = mismatches[fk]["dominant"]
                page_val = field_vals[fk].get(page_num, "")
                if not page_val:
                    result = "FALSE"
                    act = f"MISSING on this sheet (expected '{dom}')"
                    pm = f"Sheet {page_num}: {name} is missing/blank — FAIL."
                    page_issues.append(name)
                elif page_val != dom:
                    result = "FALSE"
                    act = f"'{page_val}' ≠ expected '{dom}'"
                    pm = f"Sheet {page_num}: {name} is '{page_val}', expected '{dom}'."
                    page_issues.append(name)
                else:
                    result = "TRUE"
                    act = f"Matches '{dom}'"
                    pm = f"Sheet {page_num}: {name} consistent."

            page_conds.append(RuleCondition(
                condition_id=f"{cid}-P{page_num}",
                condition_name=name,
                expected="Identical non-blank value on all sheets",
                actual=act,
                result=result,
                message=pm,
                page_number=page_num,
                bbox=tb.bbox if tb else None,
            ))

        p_status: Status = "FAIL" if page_issues else "PASS"
        p_msg = (
            f"Sheet {page_num}: Inconsistent or missing — {', '.join(page_issues)}."
            if page_issues else
            f"Sheet {page_num}: All 5 consistency conditions TRUE."
        )
        per_page_results.append(CheckResult(
            rule_id="R2",
            rule_name="Multi-sheet Consistency",
            status=p_status,
            message=p_msg,
            confidence=1.0 if p_status == "PASS" else 0.95,
            page_number=page_num,
            bbox=tb.bbox if tb else None,
            conditions=page_conds,
        ))

    # ── Step 5: overall summary ──────────────────────────────────────────────
    if total_false > 0:
        ov_status: Status = "FAIL"
        ov_msg = (
            f"{total_false} field(s) are inconsistent or missing across sheets: "
            + ", ".join(name for _, fk, name in FIELDS if fk in mismatches) + "."
        )
    else:
        ov_status = "PASS"
        ov_msg = "All 5 consistency conditions are TRUE across all sheets."

    overall = CheckResult(
        rule_id="R2",
        rule_name="Multi-sheet Consistency",
        status=ov_status,
        message=ov_msg,
        confidence=1.0 if ov_status == "PASS" else 0.95,
        conditions=all_doc_conditions,
    )
    return overall, per_page_results
