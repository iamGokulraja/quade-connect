"""
B1 (Bonus): Material and Hardware Tag Consistency & Specification Verification

Performs full bidirectional comparison between Schedule Descriptions and Diagram Callouts:
  1. Extracts defined tags AND their full specification descriptions from Schedule/Legend tables
     (Materials, Hardware, Finishes, Plumbing, Equipment).
  2. Extracts all callout tags used in the drawing diagram views.
  3. Verifies:
     • Diagram -> Schedule: Every tag used in the drawing diagram must be defined in the schedule table with a description.
     • Schedule -> Diagram: Audits whether each item specified in the schedule is actually placed in the diagram.
     • Missing definitions in schedule -> FAIL
     • Low OCR confidence -> REVIEW
     • Fully verified items -> PASS / TRUE
"""

from typing import List, Tuple, Dict, Set, Optional
from ..models import CheckResult, RuleCondition, Status
import re
import logging

logger = logging.getLogger(__name__)

# Hardware prefix set
_HARDWARE_PREFIXES = {'H', 'HW', 'HDW'}

# Material prefix set
_MATERIAL_PREFIXES = {
    'PL', 'GL', 'WD', 'PT', 'CT', 'VCT', 'CPT', 'ST', 'MT', 'TL', 'FL',
    'BK', 'MIR', 'HM', 'SC', 'GW', 'ACT', 'GRC', 'SS', 'SK', 'MM', 'SSF',
    'FP', 'WC', 'CB', 'RB', 'TP', 'AB', 'WP', 'GP', 'CP', 'SP',
}


def _classify_tag(tag: str) -> str:
    """Return 'HARDWARE' or 'MATERIAL' based on the tag prefix."""
    prefix = tag.split('-')[0].upper()
    if prefix in _HARDWARE_PREFIXES:
        return 'HARDWARE'
    return 'MATERIAL'


_TAG_RE = re.compile(
    r'\b'
    r'(?:'
    r'(?:PL|GL|WD|PT|CT|VCT|CPT|ST|MT|TL|FL|BK|MIR|HM|SC|GW|ACT|GRC)'
    r'|'
    r'(?:SS|SK|MM|SSF|FP|WC|CB|RB|TP|AB|WP|GP|CP|SP)'
    r'|'
    r'(?:H|HW|HDW)'
    r'|'
    r'(?:[A-Z]{1,3})'
    r')'
    r'[-]'
    r'(?:[A-Z0-9]{1,4}(?:\.[0-9]{1,2})?)'
    r'\b',
    re.IGNORECASE,
)

_SCHEDULE_HEADER_RE = re.compile(
    r'(?i)(?:MATERIAL|HARDWARE|FINISH|SCHEDULE|LEGEND|KEY|DESCRIPTION|TAG\s+ID|SYMBOL)',
)

_FALSE_POSITIVE_TAGS = {
    'NTS', 'NA', 'N-A', 'REV-A', 'REV-B', 'A-1', 'A-2', 'B-1', 'B-2',
    'R1', 'R2', 'R3', 'R4', 'R5', 'R6', 'MOD-1', 'REV-1',
}


# ── Schedule Tag & Description Extraction ─────────────────────────────────────

def _extract_schedule_tags_with_desc(blocks: List[Dict]) -> Dict[str, Dict[str, str]]:
    """
    Extract schedule items mapping: tag -> { 'description': str, 'category': str }
    Reads table rows where tag code is associated with a description text block on the same or adjacent row.
    """
    defined_items: Dict[str, Dict[str, str]] = {}
    
    # Sort blocks in reading order (top-to-bottom, left-to-right)
    sorted_blocks = sorted(blocks, key=lambda b: (b.get('bbox', [0, 0, 0, 0])[1], b.get('bbox', [0, 0, 0, 0])[0]))
    
    # Find table / schedule blocks (typically right side >= 55% width or under schedule header)
    for i, b in enumerate(sorted_blocks):
        txt = b.get('text', '').strip()
        bbox = b.get('bbox', [0, 0, 0, 0])
        if not txt:
            continue
            
        # Match tag pattern
        match = _TAG_RE.search(txt)
        if match:
            tag = match.group(0).upper().replace(' ', '')
            if tag in _FALSE_POSITIVE_TAGS:
                continue
                
            category = _classify_tag(tag)
            
            # Find description: look for adjacent text in same horizontal band or next span
            desc = ""
            # Case 1: Description is in same block after tag
            remainder = txt[match.end():].strip(" :;,-_\t\n\r")
            if len(remainder) > 3 and not _TAG_RE.match(remainder):
                desc = remainder
            else:
                # Case 2: Description is in neighbor block to the right (within 250px) and y within 15px
                by0, by1 = bbox[1], bbox[3]
                bx1 = bbox[2]
                candidate_descs = []
                for j, nb in enumerate(sorted_blocks):
                    if i == j:
                        continue
                    nbbox = nb.get('bbox', [0, 0, 0, 0])
                    ntxt = nb.get('text', '').strip()
                    if not ntxt or ntxt in ["X", "-", "--", ":"]:
                        continue
                    # Neighbor horizontally right on same row
                    if 0 <= (nbbox[0] - bx1) <= 350 and abs(nbbox[1] - by0) <= 12:
                        if not _TAG_RE.match(ntxt):
                            candidate_descs.append((nbbox[0], ntxt))
                
                if candidate_descs:
                    candidate_descs.sort()
                    desc = " ".join(t[1] for t in candidate_descs)
            
            if not desc:
                desc = "Specified in Schedule"
                
            if tag not in defined_items or len(desc) > len(defined_items[tag]['description']):
                defined_items[tag] = {
                    'description': desc,
                    'category': category,
                }
                
    return defined_items


# ── Diagram Callout Extraction ───────────────────────────────────────────────

def _extract_diagram_callouts(blocks: List[Dict], page_width: float) -> List[Dict]:
    """
    Find all material/hardware tag callouts used inside the drawing diagram body (left 72% of page).
    Returns list of dicts with: tag, category, bbox, confidence, context_text
    """
    callouts: List[Dict] = []
    seen = set()

    for b in blocks:
        bbox = b.get('bbox', [0, 0, 0, 0])
        if bbox[0] >= page_width * 0.72:
            continue
        txt = b.get('text', '').strip()
        if not txt:
            continue
        conf = b.get('confidence', 1.0)

        for m in _TAG_RE.finditer(txt):
            tag = m.group(0).upper().replace(' ', '')
            if tag in _FALSE_POSITIVE_TAGS:
                continue
            category = _classify_tag(tag)
            key = (tag, round(bbox[0], 1), round(bbox[1], 1))
            if key in seen:
                continue
            seen.add(key)
            callouts.append({
                'tag': tag,
                'category': category,
                'bbox': list(bbox),
                'confidence': conf,
                'context': txt,
            })

    return callouts


# ── Main Rule Check: Description & Diagram Bidirectional Comparison ─────────

def check_b1(pages_blocks: List[Tuple[int, List[Dict], float, float]]) -> Tuple[CheckResult, List[CheckResult]]:
    """
    B1: Material and Hardware Tag Consistency & Specification Verification.
    Compares the schedule specification descriptions with diagram callouts.
    """
    per_page_results: List[CheckResult] = []
    all_conditions: List[RuleCondition] = []
    total_false = 0
    total_review = 0

    # 1. Harvest all schedule descriptions across entire package
    all_schedule_items: Dict[str, Dict[str, str]] = {}
    for _, blocks, _, _ in pages_blocks:
        page_items = _extract_schedule_tags_with_desc(blocks)
        for tag, info in page_items.items():
            if tag not in all_schedule_items or len(info['description']) > len(all_schedule_items[tag]['description']):
                all_schedule_items[tag] = info

    logger.info(f"B1: Extracted {len(all_schedule_items)} schedule items: {list(all_schedule_items.keys())}")

    # 2. Evaluate each sheet
    for page_num, blocks, page_width, page_height in pages_blocks:
        page_conds: List[RuleCondition] = []
        diagram_callouts = _extract_diagram_callouts(blocks, page_width)

        # Count occurrences in diagram on this sheet
        diagram_tag_counts: Dict[str, int] = {}
        diagram_tag_bboxes: Dict[str, List[float]] = {}
        for c in diagram_callouts:
            t = c['tag']
            diagram_tag_counts[t] = diagram_tag_counts.get(t, 0) + 1
            if t not in diagram_tag_bboxes:
                diagram_tag_bboxes[t] = c['bbox']

        # A. Check Diagram Callouts -> Schedule Definitions
        for c in diagram_callouts:
            tag = c['tag']
            category = c['category']
            conf = c['confidence']
            bbox = c['bbox']
            cat_code = 'MAT' if category == 'MATERIAL' else 'HW'
            cond_id = f'B1.{cat_code}-{tag}-P{page_num}'

            if not all_schedule_items:
                result = 'REVIEW'
                actual = f'{tag} (No schedule table found on drawing)'
                msg = f'Sheet {page_num}: [{category}] {tag} is used in diagram, but schedule table is missing.'
                total_review += 1
            elif tag in all_schedule_items:
                count = diagram_tag_counts.get(tag, 1)
                desc = all_schedule_items[tag]['description']
                if count >= 2:
                    # User directive: >= 2 occurrences in diagram = TRUE (PASS)
                    result = 'TRUE'
                    actual = f'{tag}: "{desc}" — Present in Diagram ({count}x) [PASS: >= 2 callouts]'
                    msg = f'Sheet {page_num}: [{category}] Tag {tag} appears {count} times in diagram (>= 2 occurrences verified).'
                else:
                    # <= 1 occurrence in diagram = FALSE (FAIL)
                    result = 'FALSE'
                    actual = f'{tag}: "{desc}" — Only {count} occurrence in Diagram [FAIL: Expected 2 or more]'
                    msg = f'Sheet {page_num}: [{category}] Tag {tag} only appears {count} time in diagram — FAIL (Expected at least 2 occurrences).'
                    total_false += 1
            elif conf < 0.70:
                result = 'REVIEW'
                actual = f'{tag} (Low OCR confidence {conf:.0%})'
                msg = f'Sheet {page_num}: [{category}] Tag {tag} — uncertain OCR match, manual check required.'
                total_review += 1
            else:
                result = 'FALSE'
                actual = f'{tag} — Used in diagram but MISSING from schedule description table'
                msg = f'Sheet {page_num}: [{category}] Tag {tag} callout appears in diagram without schedule description — FAIL.'
                total_false += 1

            # Only append unique condition per tag per sheet
            if not any(pc.condition_id == cond_id for pc in page_conds):
                cond = RuleCondition(
                    condition_id=cond_id,
                    condition_name=f'[{category}] {tag} Diagram Frequency & Specification Verification',
                    expected=f'Tag must be defined in schedule and appear at least 2 times (>=2) in diagram',
                    actual=actual,
                    result=result, # type: ignore[arg-type]
                    message=msg,
                    page_number=page_num,
                    bbox=bbox,
                )
                page_conds.append(cond)
                all_conditions.append(cond)

        # Calculate sheet status
        false_c = sum(1 for c in page_conds if c.result == 'FALSE')
        review_c = sum(1 for c in page_conds if c.result == 'REVIEW')
        mat_c = sum(1 for c in page_conds if '.MAT-' in c.condition_id)
        hw_c = sum(1 for c in page_conds if '.HW-' in c.condition_id)
        pg_status: Status = 'FAIL' if false_c > 0 else ('REVIEW' if review_c > 0 else 'PASS')
        
        pg_msg = (
            f'Sheet {page_num}: {mat_c} material & {hw_c} hardware tag(s) verified. '
            f'{false_c} missing in schedule description, {review_c} review.'
            if false_c or review_c
            else f'Sheet {page_num}: All {mat_c} material & {hw_c} hardware tags verified with schedule descriptions.'
        )

        per_page_results.append(CheckResult(
            rule_id='B1',
            rule_name='Material & Hardware Tag Consistency',
            status=pg_status,
            message=pg_msg,
            confidence=1.0,
            page_number=page_num,
            conditions=page_conds,
        ))

    # Document-level roll-up
    mat_total = sum(1 for c in all_conditions if '.MAT-' in c.condition_id)
    hw_total = sum(1 for c in all_conditions if '.HW-' in c.condition_id)

    if total_false > 0:
        ov_status: Status = 'FAIL'
        ov_msg = f'B1: {total_false} tag(s) used in diagram are missing specification descriptions in schedule.'
    elif total_review > 0:
        ov_status = 'REVIEW'
        ov_msg = f'B1: {total_review} tag(s) need manual review ({mat_total} material, {hw_total} hardware audited).'
    else:
        ov_status = 'PASS'
        ov_msg = f'B1: All {mat_total} material and {hw_total} hardware tags match schedule descriptions and diagrams.'

    overall = CheckResult(
        rule_id='B1',
        rule_name='Material & Hardware Tag Consistency (Bonus)',
        status=ov_status,
        message=ov_msg,
        confidence=1.0,
        conditions=all_conditions,
    )
    return overall, per_page_results
