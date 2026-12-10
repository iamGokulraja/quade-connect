from typing import List, Dict, Any, Tuple
import re
from ..models import DrawingView, CheckResult, RuleCondition, Status, ConditionResult
import logging

logger = logging.getLogger(__name__)

# Valid architectural and engineering scale patterns (e.g. 1/4" = 1'-0", 1:50, 1:32 (3/8" = 1'-0"), NTS, AS NOTED)
VALID_SCALE_REGEX = re.compile(
    r'(?i)^(?:NTS|N\.T\.S\.?|NOT\s+TO\s+SCALE|AS\s+NOTED|NONE|\d+[\/:]\d+\s*["\']?\s*=\s*\d+[\'"](?:\s*-\s*\d+[\'"]*)?|\d+\s*[:\/]\s*\d+(?:\s*\([^)]+\))?)$'
)


def check_r5(pages_views: List[Tuple[int, List[DrawingView]]]) -> Tuple[CheckResult, List[CheckResult]]:
    """
    R5: Scale Annotation Validation
    
    Evaluates test conditions:
    - R5.1: Scale Annotation Presence per Drawing View
    - R5.2: Standard Scale Syntax & Architectural Format
    """
    per_page_results: List[CheckResult] = []
    all_doc_conditions: List[RuleCondition] = []
    
    if not pages_views:
        return CheckResult(
            rule_id="R5",
            rule_name="Scale Annotation Validation",
            status="PASS",
            message="No drawing views found to evaluate scale.",
            confidence=1.0,
            conditions=[]
        ), []

    total_views = sum(len(views) for _, views in pages_views)
    if total_views == 0:
        cond = RuleCondition(
            condition_id="R5.1",
            condition_name="Scale Annotation Presence",
            description="Verify drawing views have scales",
            expected="Scale notation",
            actual="No views present",
            result="TRUE",
            message="No drawing views requiring scale annotations."
        )
        all_doc_conditions.append(cond)
        return CheckResult(
            rule_id="R5",
            rule_name="Scale Annotation Validation",
            status="PASS",
            message="No drawing views requiring scale annotations.",
            confidence=1.0,
            conditions=all_doc_conditions
        ), []

    missing_scale_views = []
    invalid_scale_views = []
    
    for page_num, views in pages_views:
        page_conds: List[RuleCondition] = []
        
        if not views:
            cond = RuleCondition(
                condition_id=f"R5.1-P{page_num}",
                condition_name="Scale Annotation Presence",
                description=f"Check scales on Page {page_num}",
                expected="Scale annotations",
                actual="None required",
                result="TRUE",
                message=f"Page {page_num}: No view callouts requiring scale.",
                page_number=page_num
            )
            page_conds.append(cond)
            all_doc_conditions.append(cond)
            per_page_results.append(CheckResult(
                rule_id="R5",
                rule_name="Scale Annotation Validation",
                status="PASS",
                message=f"Page {page_num}: No view callouts requiring scale.",
                confidence=1.0,
                page_number=page_num,
                conditions=page_conds
            ))
            continue
            
        page_missing = []
        page_invalid = []
        page_valid = []
        first_bad_bbox = None
        
        for idx, v in enumerate(views):
            v_num = idx + 1
            scale_val = (v.scale or "").strip()
            view_label = v.drawing_title or f"View #{v_num} (ID: {v.drawing_id or v.view_id})"
            
            # Condition R5.1: Scale Presence
            has_scale = bool(scale_val)
            c1_res: ConditionResult = "TRUE" if has_scale else "FALSE"
            page_conds.append(RuleCondition(
                condition_id=f"R5.1-P{page_num}-V{v_num}",
                condition_name="Scale Annotation Presence",
                description=f"Verify {view_label} on Sheet {page_num} specifies explicit scale",
                expected="Explicit scale string (e.g. 1/4\"=1'-0\", 1:32, NTS)",
                actual=f"Scale: {scale_val}" if has_scale else "MISSING SCALE",
                result=c1_res,
                message=f"Sheet {page_num} {view_label}: {'Scale is ' + scale_val if has_scale else 'Scale is MISSING'}.",
                page_number=page_num,
                bbox=v.bbox
            ))
            
            # Condition R5.2: Format Validation
            is_valid_format = has_scale and (bool(VALID_SCALE_REGEX.match(scale_val)) or "SCALE" in scale_val.upper())
            c2_res: ConditionResult = "TRUE" if is_valid_format else ("REVIEW" if has_scale else "FALSE")
            page_conds.append(RuleCondition(
                condition_id=f"R5.2-P{page_num}-V{v_num}",
                condition_name="Standard Scale Format",
                description=f"Verify {view_label} scale conforms to architectural standard",
                expected="Standard ratio/notation (e.g. 1:32, 1/2\"=1'-0\", NTS)",
                actual=scale_val or "MISSING",
                result=c2_res,
                message=f"Sheet {page_num} {view_label}: Scale '{scale_val}' format is {'valid' if is_valid_format else 'non-standard'}.",
                page_number=page_num,
                bbox=v.bbox
            ))
            
            if not scale_val:
                page_missing.append(view_label)
                missing_scale_views.append((page_num, view_label))
                if not first_bad_bbox:
                    first_bad_bbox = v.bbox
            elif not is_valid_format:
                page_invalid.append(f"{view_label} (found: '{scale_val}')")
                invalid_scale_views.append((page_num, view_label, scale_val))
                if not first_bad_bbox:
                    first_bad_bbox = v.bbox
            else:
                page_valid.append(f"{view_label} ({scale_val})")
                
        all_doc_conditions.extend(page_conds)
        
        if page_missing:
            per_page_results.append(CheckResult(
                rule_id="R5",
                rule_name="Scale Annotation Validation",
                status="FAIL",
                message=f"Page {page_num}: Missing scale on {len(page_missing)} view(s): {', '.join(page_missing)}.",
                confidence=0.95,
                page_number=page_num,
                bbox=first_bad_bbox or (views[0].bbox if views else None),
                details={"missing": page_missing, "valid": page_valid},
                conditions=page_conds
            ))
        elif page_invalid:
            per_page_results.append(CheckResult(
                rule_id="R5",
                rule_name="Scale Annotation Validation",
                status="WARNING",
                message=f"Page {page_num}: Non-standard scale notation on {len(page_invalid)} view(s): {', '.join(page_invalid)}.",
                confidence=0.85,
                page_number=page_num,
                bbox=first_bad_bbox or (views[0].bbox if views else None),
                details={"invalid": page_invalid, "valid": page_valid},
                conditions=page_conds
            ))
        else:
            per_page_results.append(CheckResult(
                rule_id="R5",
                rule_name="Scale Annotation Validation",
                status="PASS",
                message=f"Page {page_num}: All {len(views)} drawing view(s) have valid scale notations.",
                confidence=1.0,
                page_number=page_num,
                bbox=views[0].bbox if views else None,
                details={"valid_scales": page_valid},
                conditions=page_conds
            ))

    if missing_scale_views:
        overall = CheckResult(
            rule_id="R5",
            rule_name="Scale Annotation Validation",
            status="FAIL",
            message=f"Found {len(missing_scale_views)} drawing view(s) missing mandatory scale annotations.",
            confidence=0.95,
            details={"missing_count": len(missing_scale_views)},
            conditions=all_doc_conditions
        )
    elif invalid_scale_views:
        overall = CheckResult(
            rule_id="R5",
            rule_name="Scale Annotation Validation",
            status="WARNING",
            message=f"All views have scales, but {len(invalid_scale_views)} view(s) have non-standard scale formatting.",
            confidence=0.85,
            details={"invalid_count": len(invalid_scale_views)},
            conditions=all_doc_conditions
        )
    else:
        overall = CheckResult(
            rule_id="R5",
            rule_name="Scale Annotation Validation",
            status="PASS",
            message=f"All {total_views} drawing views have valid, standardized scale annotations.",
            confidence=1.0,
            conditions=all_doc_conditions
        )
        
    return overall, per_page_results

