from typing import List, Dict, Any, Tuple, Set
import re
from ..models import DrawingView, CheckResult, RuleCondition, Status, ConditionResult
import logging

logger = logging.getLogger(__name__)

# Valid Architectural reference patterns (e.g. 3/AE500, A7/A1-12B2-B, SEE SCHEDULE, NA, A-101, 3/A-201)
REF_FORMAT_REGEX = re.compile(r'^(?:[0-9]{1,2}\/)?([A-Z0-9\.\-\/\s]+)$', re.IGNORECASE)


def check_r6(pages_views: List[Tuple[int, List[DrawingView]]], all_known_sheets: Set[str]) -> Tuple[CheckResult, List[CheckResult]]:
    """
    R6: Architectural Reference Validation
    
    Evaluates test conditions:
    - R6.1: Architectural Reference Callout Specified
    - R6.2: Architectural Reference Format Integrity
    - R6.3: Cross-Discipline & Referenced Sheet Resolution
    """
    per_page_results: List[CheckResult] = []
    all_doc_conditions: List[RuleCondition] = []
    
    if not pages_views:
        return CheckResult(
            rule_id="R6",
            rule_name="Architectural Reference Validation",
            status="PASS",
            message="No drawing views to check for architectural references.",
            confidence=1.0,
            conditions=[]
        ), []

    views_with_refs = 0
    malformed_refs = []
    unresolved_refs = []
    
    clean_known_sheets = {s.upper().replace(" ", "").replace("-", "") for s in all_known_sheets if s}
    
    for page_num, views in pages_views:
        page_conds: List[RuleCondition] = []
        
        if not views:
            cond = RuleCondition(
                condition_id=f"R6.1-P{page_num}",
                condition_name="Architectural Reference Presence",
                description=f"Check references on Page {page_num}",
                expected="Architectural cross-references",
                actual="None required",
                result="TRUE",
                message=f"Page {page_num}: No view references.",
                page_number=page_num
            )
            page_conds.append(cond)
            all_doc_conditions.append(cond)
            per_page_results.append(CheckResult(
                rule_id="R6",
                rule_name="Architectural Reference Validation",
                status="PASS",
                message=f"Page {page_num}: No view references.",
                confidence=1.0,
                page_number=page_num,
                conditions=page_conds
            ))
            continue
            
        page_ref_issues = []
        page_ref_warnings = []
        page_ref_valid = []
        ref_bbox = None
        
        for idx, v in enumerate(views):
            v_num = idx + 1
            ref_val = (v.arch_ref or "").strip()
            view_label = v.drawing_title or f"View #{v_num} (ID: {v.drawing_id or v.view_id})"
            
            # Condition R6.1: Arch Ref Specified / Handled
            has_ref = bool(ref_val)
            c1_res: ConditionResult = "TRUE" if has_ref else "REVIEW"
            page_conds.append(RuleCondition(
                condition_id=f"R6.1-P{page_num}-V{v_num}",
                condition_name="Architectural Reference Specified",
                description=f"Verify {view_label} on Sheet {page_num} specifies ARCH REF or is self-contained",
                expected="Valid ARCH REF annotation (e.g. 3/AE500, SEE SCHEDULE, NA)",
                actual=f"ARCH REF: {ref_val}" if has_ref else "Self-contained / Unspecified",
                result=c1_res,
                message=f"Sheet {page_num} {view_label}: {'ARCH REF is ' + ref_val if has_ref else 'No external reference specified.'}",
                page_number=page_num,
                bbox=v.bbox
            ))
            
            if ref_val:
                views_with_refs += 1
                # Condition R6.2: Format Validation
                is_invalid = any(c in ref_val for c in ["?", "!", "$", "%"]) or len(ref_val) < 2
                c2_res: ConditionResult = "FALSE" if is_invalid else "TRUE"
                page_conds.append(RuleCondition(
                    condition_id=f"R6.2-P{page_num}-V{v_num}",
                    condition_name="Architectural Reference Format",
                    description=f"Verify {view_label} ARCH REF follows standard reference syntax",
                    expected="Standard reference syntax (e.g. 3/AE500, A7/A1-12B2-B, NA)",
                    actual=ref_val,
                    result=c2_res,
                    message=f"Sheet {page_num} {view_label}: Reference format is {'INVALID' if is_invalid else 'VALID'}.",
                    page_number=page_num,
                    bbox=v.bbox
                ))
                
                # Condition R6.3: Resolution / Target Sheet check
                is_special = any(k in ref_val.upper() for k in ["SCHEDULE", "NA", "N/A", "NONE"])
                target_sheet = ref_val.split("/")[-1] if "/" in ref_val else ref_val
                target_clean = target_sheet.upper().replace(" ", "").replace("-", "")
                
                if is_invalid:
                    page_ref_issues.append(f"View '{view_label}': Malformed reference '{ref_val}'")
                    malformed_refs.append((page_num, ref_val))
                    if not ref_bbox:
                        ref_bbox = v.bbox
                elif is_special or (clean_known_sheets and target_clean in clean_known_sheets):
                    page_ref_valid.append(f"{view_label} -> {ref_val}")
                    page_conds.append(RuleCondition(
                        condition_id=f"R6.3-P{page_num}-V{v_num}",
                        condition_name="Referenced Sheet Verification",
                        description=f"Verify reference '{ref_val}' is verified",
                        expected="Resolved sheet identifier",
                        actual=f"Resolved: {ref_val}",
                        result="TRUE",
                        message=f"Sheet {page_num} {view_label}: Target reference '{ref_val}' verified.",
                        page_number=page_num,
                        bbox=v.bbox
                    ))
                else:
                    page_ref_warnings.append(f"View '{view_label}': References external/discipline drawing '{target_sheet}'")
                    unresolved_refs.append((page_num, target_sheet))
                    page_conds.append(RuleCondition(
                        condition_id=f"R6.3-P{page_num}-V{v_num}",
                        condition_name="Referenced Sheet Verification",
                        description=f"Verify reference '{ref_val}' is verified",
                        expected="Resolved sheet identifier",
                        actual=f"External / Cross-discipline ({target_sheet})",
                        result="REVIEW",
                        message=f"Sheet {page_num} {view_label}: Cross-discipline external reference to '{target_sheet}'.",
                        page_number=page_num,
                        bbox=v.bbox
                    ))
                    
        all_doc_conditions.extend(page_conds)
        
        if page_ref_issues:
            per_page_results.append(CheckResult(
                rule_id="R6",
                rule_name="Architectural Reference Validation",
                status="FAIL",
                message=f"Page {page_num}: {'; '.join(page_ref_issues)}.",
                confidence=0.95,
                page_number=page_num,
                bbox=ref_bbox or (views[0].bbox if views else None),
                details={"issues": page_ref_issues},
                conditions=page_conds
            ))
        elif page_ref_warnings:
            per_page_results.append(CheckResult(
                rule_id="R6",
                rule_name="Architectural Reference Validation",
                status="WARNING",
                message=f"Page {page_num}: {'; '.join(page_ref_warnings)}.",
                confidence=0.85,
                page_number=page_num,
                bbox=views[0].bbox if views else None,
                details={"warnings": page_ref_warnings, "valid": page_ref_valid},
                conditions=page_conds
            ))
        else:
            per_page_results.append(CheckResult(
                rule_id="R6",
                rule_name="Architectural Reference Validation",
                status="PASS",
                message=f"Page {page_num}: Architectural references are valid and verified.",
                confidence=1.0,
                page_number=page_num,
                bbox=views[0].bbox if views else None,
                details={"valid": page_ref_valid},
                conditions=page_conds
            ))

    if malformed_refs:
        overall = CheckResult(
            rule_id="R6",
            rule_name="Architectural Reference Validation",
            status="FAIL",
            message=f"Found {len(malformed_refs)} malformed architectural reference(s).",
            confidence=0.95,
            details={"malformed": malformed_refs},
            conditions=all_doc_conditions
        )
    elif unresolved_refs:
        overall = CheckResult(
            rule_id="R6",
            rule_name="Architectural Reference Validation",
            status="WARNING",
            message=f"{len(unresolved_refs)} external architectural reference(s) detected.",
            confidence=0.90,
            details={"external_refs": unresolved_refs},
            conditions=all_doc_conditions
        )
    else:
        overall = CheckResult(
            rule_id="R6",
            rule_name="Architectural Reference Validation",
            status="PASS",
            message="All architectural references are well-formed and verified.",
            confidence=1.0,
            conditions=all_doc_conditions
        )
        
    return overall, per_page_results

