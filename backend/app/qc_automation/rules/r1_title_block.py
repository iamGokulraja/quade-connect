"""
R1: Title Block Completeness

Checks exactly 6 conditions per page:
  1. Job number          — blank = FALSE, any non-blank value (including N/A) = TRUE
  2. Module number       — blank = FALSE, any non-blank value (including N/A) = TRUE
  3. Issue date & desc   — blank = FALSE, any non-blank value (including N/A) = TRUE
  4. Sheet number        — blank = FALSE, any non-blank value (including N/A) = TRUE
  5. Project name        — blank = FALSE, any non-blank value (including N/A) = TRUE
  6. Room name           — blank = FALSE, any non-blank value (including N/A) = TRUE

NOTE:
  • A clearly shown "N/A" value IS acceptable (TRUE).
  • A blank / missing value is NOT acceptable (FALSE).
  • Project name and Room name are ALLOWED to differ between sheets (no cross-sheet check here).
"""

from typing import List, Tuple, Optional
from ..models import TitleBlock, CheckResult, RuleCondition, Status, ConditionResult
import logging

logger = logging.getLogger(__name__)

# Tokens that indicate missing or blank field (NOT present -> FAIL)
_MISSING_TOKENS = {"-", "--", "—", "NONE", "BLANK", "MISSING", "NULL", "UNDEFINED", ""}


def _is_present(val: Optional[str]) -> bool:
    """Return True only if the value is a valid non-blank string (not missing, blank, or dash)."""
    if not val or not val.strip():
        return False
    clean = val.strip().upper()
    if clean in _MISSING_TOKENS:
        return False
    return True


def _cond_result(val: Optional[str], confidence: float = 1.0) -> ConditionResult:
    if not _is_present(val):
        return "FALSE"
    if confidence < 0.65:
        return "REVIEW"
    return "TRUE"


def check_r1(pages_title_blocks: List[Tuple[int, TitleBlock]]) -> Tuple[CheckResult, List[CheckResult]]:
    # Exactly 6 conditions in the spec order
    FIELDS = [
        ("R1.1", "job_number",     "Job Number"),
        ("R1.2", "module_number",  "Module Number"),
        ("R1.3", "issue_date",     "Issue Date & Description"),
        ("R1.4", "sheet_number",   "Sheet Number"),
        ("R1.5", "project_name",   "Project Name"),
        ("R1.6", "room_name",      "Room Name"),
    ]

    per_page_results: List[CheckResult] = []
    all_doc_conditions: List[RuleCondition] = []

    if not pages_title_blocks:
        return CheckResult(
            rule_id="R1",
            rule_name="Title Block Completeness",
            status="FAIL",
            message="No drawing pages or title blocks found.",
            confidence=1.0,
            conditions=[]
        ), []

    total_false = 0
    total_review = 0

    for page_num, tb in pages_title_blocks:
        page_conds: List[RuleCondition] = []
        false_names: List[str] = []
        review_names: List[str] = []

        if tb is None:
            # Entire title block absent → all 6 conditions FALSE
            for cid, _, name in FIELDS:
                c = RuleCondition(
                    condition_id=f"{cid}-P{page_num}",
                    condition_name=name,
                    expected="Non-blank value (N/A is acceptable)",
                    actual="MISSING — no title block detected",
                    result="FALSE",
                    message=f"Sheet {page_num}: No title block detected; {name} cannot be evaluated.",
                    page_number=page_num,
                )
                page_conds.append(c)
                all_doc_conditions.append(c)
                false_names.append(name)
                total_false += 1

            per_page_results.append(CheckResult(
                rule_id="R1",
                rule_name="Title Block Completeness",
                status="FAIL",
                message=f"Sheet {page_num}: No title block detected.",
                confidence=1.0,
                page_number=page_num,
                conditions=page_conds,
            ))
            continue

        for cid, field_key, name in FIELDS:
            field = getattr(tb, field_key, None)
            val = (field.value or "").strip() if field else ""
            confidence = field.confidence if field else 0.0
            bbox = field.bbox if field else tb.bbox

            result = _cond_result(val, confidence)
            actual = val if val else "BLANK"

            if result == "FALSE":
                false_names.append(name)
                total_false += 1
                msg = f"Sheet {page_num}: {name} is blank/missing — FAIL."
            elif result == "REVIEW":
                review_names.append(name)
                total_review += 1
                msg = f"Sheet {page_num}: {name} = '{val}' (low confidence, manual review needed)."
            else:
                msg = f"Sheet {page_num}: {name} = '{val}' — TRUE."

            c = RuleCondition(
                condition_id=f"{cid}-P{page_num}",
                condition_name=name,
                expected="Non-blank value (N/A is acceptable)",
                actual=actual,
                result=result,
                message=msg,
                page_number=page_num,
                bbox=bbox,
            )
            page_conds.append(c)
            all_doc_conditions.append(c)

        # Page-level roll-up
        if false_names:
            status: Status = "FAIL"
            msg_pg = f"Sheet {page_num}: {len(false_names)} blank field(s): {', '.join(false_names)}."
        elif review_names:
            status = "REVIEW"
            msg_pg = f"Sheet {page_num}: Low-confidence on: {', '.join(review_names)}."
        else:
            status = "PASS"
            msg_pg = f"Sheet {page_num}: All 6 title block conditions TRUE."

        per_page_results.append(CheckResult(
            rule_id="R1",
            rule_name="Title Block Completeness",
            status=status,
            message=msg_pg,
            confidence=1.0 if status == "PASS" else 0.9,
            page_number=page_num,
            bbox=tb.bbox,
            conditions=page_conds,
        ))

    # Document-level summary
    fail_pages = sum(1 for r in per_page_results if r.status == "FAIL")
    if total_false > 0:
        ov_status: Status = "FAIL"
        ov_msg = f"{fail_pages} sheet(s) have blank title block fields (R1 conditions violated)."
    elif total_review > 0:
        ov_status = "REVIEW"
        ov_msg = "Title blocks present; manual review needed for low-confidence fields."
    else:
        ov_status = "PASS"
        ov_msg = "All 6 title block conditions are TRUE across every sheet."

    overall = CheckResult(
        rule_id="R1",
        rule_name="Title Block Completeness",
        status=ov_status,
        message=ov_msg,
        confidence=1.0,
        conditions=all_doc_conditions,
    )
    return overall, per_page_results
