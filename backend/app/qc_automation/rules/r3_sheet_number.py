from typing import List, Dict, Any, Tuple
import re
from ..models import TitleBlock, CheckResult, RuleCondition, Status, ConditionResult
import logging

logger = logging.getLogger(__name__)

# Standard architectural / shop drawing sheet formats: e.g. 1.10, 6.1, A-101, A101, S-201, M-001, G-001
SHEET_NUM_FORMAT_REGEX = re.compile(r'^(?:\d{1,2}\.\d{1,3}|[A-Z]{1,2}[-\s]?\d{1,4}[A-Z]?|\d{1,3})$', re.IGNORECASE)


def check_r3(pages_title_blocks: List[Tuple[int, TitleBlock]]) -> Tuple[CheckResult, List[CheckResult]]:
    """
    R3: Sheet Number Sequence & Uniqueness
    
    Evaluates test conditions:
    - R3.1: Sheet Identifier Presence
    - R3.2: Sheet Number Uniqueness (No duplicates)
    - R3.3: Standard Numbering Syntax (e.g., 1.10, 6.1, A-101)
    """
    per_page_results: List[CheckResult] = []
    all_doc_conditions: List[RuleCondition] = []
    
    if not pages_title_blocks:
        overall = CheckResult(
            rule_id="R3",
            rule_name="Sheet Number Validation",
            status="FAIL",
            message="No pages provided to evaluate sheet numbers.",
            confidence=1.0,
            conditions=[]
        )
        return overall, per_page_results
        
    sheet_numbers = {}
    seen_numbers = {}
    
    for page_num, tb in pages_title_blocks:
        val = None
        if tb and tb.sheet_number and tb.sheet_number.value:
            val = tb.sheet_number.value.strip().upper()
        
        sheet_numbers[page_num] = val
        if val:
            if val not in seen_numbers:
                seen_numbers[val] = []
            seen_numbers[val].append(page_num)

    duplicates = {s: pages for s, pages in seen_numbers.items() if len(pages) > 1}
    
    has_fails = False
    has_warnings = False
    
    for page_num, tb in pages_title_blocks:
        val = sheet_numbers.get(page_num)
        bbox = tb.sheet_number.bbox if (tb and tb.sheet_number and tb.sheet_number.bbox) else (tb.bbox if tb else None)
        
        page_conds: List[RuleCondition] = []
        
        # Condition R3.1: Presence
        c1_res: ConditionResult = "TRUE" if val else "FALSE"
        page_conds.append(RuleCondition(
            condition_id=f"R3.1-P{page_num}",
            condition_name="Sheet Identifier Presence",
            description=f"Verify sheet identifier exists on Page {page_num}",
            expected="Valid sheet number string",
            actual=val or "MISSING",
            result=c1_res,
            message=f"Sheet {page_num}: Sheet identifier is {'present' if val else 'missing'}.",
            page_number=page_num,
            bbox=bbox
        ))
        
        # Condition R3.2: Uniqueness
        is_dup = val and (val in duplicates)
        c2_res: ConditionResult = "FALSE" if is_dup else ("TRUE" if val else "FALSE")
        page_conds.append(RuleCondition(
            condition_id=f"R3.2-P{page_num}",
            condition_name="Sheet Number Uniqueness",
            description=f"Verify sheet number '{val or 'N/A'}' is unique",
            expected="Unique sheet number within package",
            actual=f"Duplicate on sheets {duplicates[val]}" if is_dup else f"Unique ('{val}')",
            result=c2_res,
            message=f"Sheet {page_num}: Sheet number '{val}' is {'duplicated on pages ' + str(duplicates[val]) if is_dup else 'unique'}.",
            page_number=page_num,
            bbox=bbox
        ))
        
        # Condition R3.3: Format Syntax
        is_fmt_valid = val and bool(SHEET_NUM_FORMAT_REGEX.match(val))
        c3_res: ConditionResult = "TRUE" if is_fmt_valid else ("REVIEW" if val else "FALSE")
        page_conds.append(RuleCondition(
            condition_id=f"R3.3-P{page_num}",
            condition_name="Standard Numbering Syntax",
            description=f"Verify standard format (e.g. 1.10, 6.1, A-101)",
            expected="Standard CAD / Architectural format",
            actual=val or "MISSING",
            result=c3_res,
            message=f"Sheet {page_num}: Format is {'standard' if is_fmt_valid else 'non-standard'}.",
            page_number=page_num,
            bbox=bbox
        ))
        
        all_doc_conditions.extend(page_conds)
        
        if not val:
            has_fails = True
            per_page_results.append(CheckResult(
                rule_id="R3",
                rule_name="Sheet Number Validation",
                status="FAIL",
                message=f"Page {page_num}: Missing sheet number.",
                confidence=1.0,
                page_number=page_num,
                bbox=bbox,
                details={"issue": "missing"},
                conditions=page_conds
            ))
            continue
            
        if is_dup:
            has_fails = True
            other_pages = [p for p in duplicates[val] if p != page_num]
            per_page_results.append(CheckResult(
                rule_id="R3",
                rule_name="Sheet Number Validation",
                status="FAIL",
                message=f"Page {page_num}: Duplicate sheet number '{val}' (also used on sheet {other_pages}).",
                confidence=1.0,
                page_number=page_num,
                bbox=bbox,
                details={"duplicate_of": val, "pages": duplicates[val]},
                conditions=page_conds
            ))
            continue
            
        if not is_fmt_valid:
            has_warnings = True
            per_page_results.append(CheckResult(
                rule_id="R3",
                rule_name="Sheet Number Validation",
                status="WARNING",
                message=f"Page {page_num}: Sheet number '{val}' does not conform to standard naming convention.",
                confidence=0.85,
                page_number=page_num,
                bbox=bbox,
                details={"non_standard_format": val},
                conditions=page_conds
            ))
            continue
            
        per_page_results.append(CheckResult(
            rule_id="R3",
            rule_name="Sheet Number Validation",
            status="PASS",
            message=f"Page {page_num}: Valid unique sheet identifier '{val}'.",
            confidence=1.0,
            page_number=page_num,
            bbox=bbox,
            details={"sheet_number": val},
            conditions=page_conds
        ))

    # Overall Summary
    if duplicates or any(r.status == "FAIL" for r in per_page_results):
        dup_summary = f" Found duplicates: {list(duplicates.keys())}." if duplicates else ""
        overall = CheckResult(
            rule_id="R3",
            rule_name="Sheet Number Validation",
            status="FAIL",
            message=f"Sheet number validation failed.{dup_summary}",
            confidence=1.0,
            details={"duplicates": duplicates},
            conditions=all_doc_conditions
        )
    elif has_warnings:
        overall = CheckResult(
            rule_id="R3",
            rule_name="Sheet Number Validation",
            status="WARNING",
            message="All sheet numbers are unique, but non-standard naming format was detected on some sheets.",
            confidence=0.9,
            conditions=all_doc_conditions
        )
    else:
        overall = CheckResult(
            rule_id="R3",
            rule_name="Sheet Number Validation",
            status="PASS",
            message="All sheets have unique, properly formatted standard sheet numbers.",
            confidence=1.0,
            details={"sheets": list(seen_numbers.keys())},
            conditions=all_doc_conditions
        )
        
    return overall, per_page_results

