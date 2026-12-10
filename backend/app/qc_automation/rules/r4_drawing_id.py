from typing import List, Dict, Any, Tuple
from collections import Counter
from ..models import DrawingView, CheckResult, RuleCondition, Status, ConditionResult
import logging

logger = logging.getLogger(__name__)


def check_r4(pages_views: List[Tuple[int, List[DrawingView]]]) -> Tuple[CheckResult, List[CheckResult]]:
    """
    R4: Drawing View ID Integrity
    
    Evaluates test conditions:
    - R4.1: Drawing View Number / ID Callout Presence (1, 2, 3...)
    - R4.2: Drawing View ID Uniqueness per Sheet
    - R4.3: Drawing View Descriptive Title Presence
    """
    per_page_results: List[CheckResult] = []
    all_doc_conditions: List[RuleCondition] = []
    
    if not pages_views:
        return CheckResult(
            rule_id="R4",
            rule_name="Drawing View ID Integrity",
            status="PASS",
            message="No drawing views found to evaluate.",
            confidence=1.0,
            conditions=[]
        ), []

    total_views_found = sum(len(views) for _, views in pages_views)
    if total_views_found == 0:
        cond = RuleCondition(
            condition_id="R4.1",
            condition_name="Drawing View ID Callout Presence",
            description="Verify drawing views have callouts",
            expected="Drawing detail callouts",
            actual="No views detected",
            result="REVIEW",
            message="No drawing views or detail callouts detected in the document."
        )
        all_doc_conditions.append(cond)
        overall = CheckResult(
            rule_id="R4",
            rule_name="Drawing View ID Integrity",
            status="WARNING",
            message="No drawing views or detail callouts detected in the document.",
            confidence=0.8,
            conditions=all_doc_conditions
        )
        return overall, per_page_results

    has_fails = False
    has_warnings = False
    
    for page_num, views in pages_views:
        page_conds: List[RuleCondition] = []
        
        if not views:
            cond = RuleCondition(
                condition_id=f"R4.1-P{page_num}",
                condition_name="Drawing View ID Presence",
                description=f"Check view callouts on Page {page_num}",
                expected="Detail callouts",
                actual="None required",
                result="TRUE",
                message=f"Page {page_num}: No view callouts requiring view IDs.",
                page_number=page_num
            )
            page_conds.append(cond)
            all_doc_conditions.append(cond)
            per_page_results.append(CheckResult(
                rule_id="R4",
                rule_name="Drawing View ID Integrity",
                status="PASS",
                message=f"Page {page_num}: No view callouts requiring view IDs.",
                confidence=1.0,
                page_number=page_num,
                conditions=page_conds
            ))
            continue
            
        page_issues = []
        page_warnings = []
        
        # Check uniqueness on this sheet
        view_ids = [v.drawing_id for v in views if v.drawing_id]
        id_counts = Counter(view_ids)
        duplicates = [vid for vid, count in id_counts.items() if count > 1]
        
        if duplicates:
            page_issues.append(f"Duplicate view IDs on sheet: {duplicates}")
            
        for idx, v in enumerate(views):
            v_num = idx + 1
            v_id_val = v.drawing_id or ""
            v_title_val = v.drawing_title or ""
            
            # Condition R4.1: View ID Callout Presence
            has_id = bool(v.drawing_id and v.drawing_id.strip())
            c1_res: ConditionResult = "TRUE" if has_id else "FALSE"
            page_conds.append(RuleCondition(
                condition_id=f"R4.1-P{page_num}-V{v_num}",
                condition_name="Drawing View ID Presence",
                description=f"Verify View #{v_num} on Sheet {page_num} has numbered callout (1, 2, 3...)",
                expected="Numbered detail bubble (1, 2, 3...)",
                actual=f"View ID: {v_id_val}" if has_id else "MISSING CALLOUT ID",
                result=c1_res,
                message=f"Sheet {page_num} View #{v_num}: {'View ID ' + str(v_id_val) if has_id else 'Missing ID callout'}.",
                page_number=page_num,
                bbox=v.bbox
            ))
            
            # Condition R4.2: View ID Uniqueness
            is_dup_id = v.drawing_id and (v.drawing_id in duplicates)
            c2_res: ConditionResult = "FALSE" if is_dup_id else ("TRUE" if has_id else "FALSE")
            page_conds.append(RuleCondition(
                condition_id=f"R4.2-P{page_num}-V{v_num}",
                condition_name="Drawing View ID Uniqueness",
                description=f"Verify View ID '{v_id_val}' is unique on Sheet {page_num}",
                expected="Unique view identifier on sheet",
                actual=f"Duplicate ID '{v_id_val}'" if is_dup_id else f"Unique ID '{v_id_val}'",
                result=c2_res,
                message=f"Sheet {page_num} View #{v_num}: ID '{v_id_val}' is {'duplicated' if is_dup_id else 'unique'}.",
                page_number=page_num,
                bbox=v.bbox
            ))
            
            # Condition R4.3: View Title Presence
            has_title = bool(v.drawing_title and len(v.drawing_title.strip()) > 2)
            c3_res: ConditionResult = "TRUE" if has_title else "FALSE"
            page_conds.append(RuleCondition(
                condition_id=f"R4.3-P{page_num}-V{v_num}",
                condition_name="Drawing View Title Presence",
                description=f"Verify View #{v_num} on Sheet {page_num} has descriptive title",
                expected="Descriptive title string (e.g. ELEVATION NORTH)",
                actual=v_title_val or "UNTITLED",
                result=c3_res,
                message=f"Sheet {page_num} View #{v_num}: Title '{v_title_val}' {'verified' if has_title else 'missing'}.",
                page_number=page_num,
                bbox=v.bbox
            ))
            
            if not v.drawing_id:
                page_issues.append(f"View '{v.drawing_title or v.view_id}' is missing a numbered identifier callout")
            if not v.drawing_title:
                page_issues.append(f"View ID '{v.drawing_id or v.view_id}' is missing a descriptive title")
                
        all_doc_conditions.extend(page_conds)
        
        if page_issues:
            has_fails = True
            per_page_results.append(CheckResult(
                rule_id="R4",
                rule_name="Drawing View ID Integrity",
                status="FAIL",
                message=f"Page {page_num}: {'; '.join(page_issues)}",
                confidence=0.95,
                page_number=page_num,
                bbox=views[0].bbox if views else None,
                details={"issues": page_issues},
                conditions=page_conds
            ))
        else:
            per_page_results.append(CheckResult(
                rule_id="R4",
                rule_name="Drawing View ID Integrity",
                status="PASS",
                message=f"Page {page_num}: All {len(views)} drawing view(s) have unique identifiers and titles.",
                confidence=1.0,
                page_number=page_num,
                bbox=views[0].bbox if views else None,
                details={"view_ids": view_ids},
                conditions=page_conds
            ))

    if has_fails:
        overall = CheckResult(
            rule_id="R4",
            rule_name="Drawing View ID Integrity",
            status="FAIL",
            message="Missing, duplicate, or conflicting drawing view IDs/titles detected on one or more sheets.",
            confidence=0.95,
            conditions=all_doc_conditions
        )
    else:
        overall = CheckResult(
            rule_id="R4",
            rule_name="Drawing View ID Integrity",
            status="PASS",
            message=f"All {total_views_found} drawing views across all sheets have verified unique IDs and titles.",
            confidence=1.0,
            conditions=all_doc_conditions
        )
        
    return overall, per_page_results

