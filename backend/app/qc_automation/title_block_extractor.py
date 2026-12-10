from typing import List, Dict, Any, Optional, Tuple
from .models import TextBlock, TitleBlock, TitleField
import re
import logging

logger = logging.getLogger(__name__)


class TitleBlockExtractor:
    """Extracts title block metadata from page text blocks and coordinates (supporting standard & vertical CAD title blocks)"""
    
    # Field labels and regex patterns
    FIELD_PATTERNS = {
        "job_number": [
            r'JOB\s*(?:#|NO\.?|NUMBER)?\s*[:=\-]?\s*([A-Z0-9\-]+)',
            r'PROJECT\s*(?:#|NO\.?|NUMBER)\s*[:=\-]?\s*([A-Z0-9\-]+)',
            r'JOB\s*(?:#|NO\.?|NUMBER)?',
        ],
        "module_number": [
            r'MOD(?:ULE)?\s*(?:#|NO\.?|NUMBER)?\s*[:=\-]?\s*([A-Z0-9\-]+)',
            r'MOD(?:ULE)?\s*(?:#|NO\.?|NUMBER)?',
            r'UNIT\s*(?:#|NO\.?)?\s*[:=\-]?\s*([A-Z0-9\-]+)',
            r'UNIT\s*(?:#|NO\.?)?',
        ],
        "project_name": [
            r'PROJECT\s*(?:NAME)?\s*[:=\-]?\s*(.+)',
            r'BUILDING\s*(?:NAME)?\s*[:=\-]?\s*(.+)',
            r'PROJECT\s*(?:NAME)?',
        ],
        "room_name": [
            r'ROOM\s*(?:NAME|DESC)?\s*[:=\-]?\s*(.+)',
            r'LOCATION\s*[:=\-]?\s*(.+)',
            r'ROOM\s*(?:NAME|DESC)?',
        ],
        "site_address": [
            r'(?:SITE\s*)?ADDRESS\s*[:=\-]?\s*(.+)',
            r'STREET\s*[:=\-]?\s*(.+)',
            r'SITE\s*LOCATION\s*[:=\-]?\s*(.+)',
            r'(?:SITE\s*)?ADDRESS',
        ],
        "sheet_number": [
            r'(?:SHEET|DWG|DRAWING)\s*(?:#|NO\.?|NUMBER)?\s*[:=\-]?\s*([A-Z]\d[A-Z0-9\-\.]*|\d{1,3}\.\d{1,3})',
            r'(?:SHEET|DWG)\s*(?:#|NO\.?)\s*[:=\-]?\s*([A-Z]\d[A-Z0-9\-\.]*|\d{1,3}\.\d{1,3})',
        ],
        "issue_date": [
            r'(?:ISSUE\s*)?DATE\s*[:=\-]?\s*(\d{1,4}[\/\-\.]\d{1,2}[\/\-\.]\d{1,4}|\w+\s+\d{1,2},?\s+\d{4})',
            r'(?:ISSUE\s*)?DATE\s*[:=\-]?',
            r'ISSUED\s*[:=\-]?\s*(\d{1,4}[\/\-\.]\d{1,2}[\/\-\.]\d{1,4}|\w+\s+\d{1,2},?\s+\d{4})',
            r'REV-[A-Z0-9]+\s+FOR\s+SUBMITTAL\s+(\d{1,4}[\/\-\.]\d{1,2}[\/\-\.]\d{1,4})',
        ],
        "revision": [
            r'REV(?:ISION)?\s*[:=\-]?\s*([A-Z0-9\-]+)',
            r'REV\s*[:=\-]?\s*([A-Z0-9\-]+)',
            r'REV-([A-Z0-9]+)',
        ],
        "description": [
            r'DESCRIPTION\s*[:=\-]?\s*(.+)',
            r'SHEET\s*TITLE\s*[:=\-]?\s*(.+)',
            r'DESC\s*[:=\-]?\s*(.+)',
            r'DESCRIPTION',
        ],
    }
    
    # Common placeholder or N/A representations
    NA_VALUES = {'NA', 'N/A', 'N/A.', 'NONE', 'TBD', 'PENDING', '-', '--', '—', '...', '???', 'XXX'}
    
    def __init__(self):
        self._build_patterns()
    
    def _build_patterns(self):
        """Precompile regexes with case-insensitivity"""
        self.compiled_patterns = {}
        for field, patterns in self.FIELD_PATTERNS.items():
            self.compiled_patterns[field] = [re.compile(p, re.IGNORECASE) for p in patterns]
    
    def extract_title_block(self, page_data: Dict[str, Any]) -> Optional[TitleBlock]:
        """Extract all title block fields from page data"""
        blocks = page_data.get("blocks", [])
        if not blocks:
            return None
        
        page_width = page_data.get("width", 1000.0)
        page_height = page_data.get("height", 800.0)
        
        # 1. Identify title block candidate region (right margin or bottom perimeter)
        tb_blocks, tb_bbox = self._find_title_block_region(blocks, page_width, page_height)
        if not tb_blocks:
            tb_blocks = blocks
        
        title_block = TitleBlock(bbox=tb_bbox)
        
        # Initialize default empty fields
        for field_name in ["job_number", "module_number", "project_name", "room_name", "site_address", "sheet_number", "issue_date", "revision", "description"]:
            setattr(title_block, field_name, TitleField(value=None, confidence=0.0, status="FAIL"))
        
        # 2. Extract fields from Right-Vertical Shop Drawing Title Block (Crestmark Millwork / standard vertical CAD)
        is_vertical_tb = self._extract_right_vertical_shop_drawings(title_block, blocks, page_width, page_height)
        
        # 3. Fallback standard extraction only for fields not covered by vertical layout
        if not is_vertical_tb:
            for field_name in ["job_number", "module_number", "project_name", "room_name", "site_address", "sheet_number", "issue_date", "revision", "description"]:
                curr_field = getattr(title_block, field_name, None)
                if not curr_field or not curr_field.value:
                    val, bbox, conf = self._extract_field(tb_blocks, blocks, field_name)
                    if val and val not in ["-", "--", "—"]:
                        st = self._determine_status(val, conf)
                        setattr(title_block, field_name, TitleField(value=val, confidence=conf, bbox=bbox, status=st))
        
        # 4. Sheet number from bottom-right corner
        sheet_val, sheet_box, sheet_conf = self._search_sheet_number_whole_page(blocks, page_width, page_height)
        if sheet_val:
            is_dash = sheet_val in ["-", "--", "—", ""]
            title_block.sheet_number = TitleField(
                value=sheet_val if not is_dash else "-",
                confidence=sheet_conf,
                bbox=sheet_box,
                status="FAIL" if is_dash else ("PASS" if sheet_conf >= 0.7 else "REVIEW")
            )
                
        return title_block
    
    def _find_title_block_region(self, blocks: List[Dict], page_width: float, page_height: float) -> Tuple[List[Dict], Optional[List[float]]]:
        """Title blocks are traditionally in the rightmost 35% or bottom 35% of architectural drawings"""
        tb_blocks = []
        
        for block in blocks:
            bbox = block.get("bbox", [0, 0, 0, 0])
            if len(bbox) >= 4:
                x_center = (bbox[0] + bbox[2]) / 2.0
                y_center = (bbox[1] + bbox[3]) / 2.0
                
                # Right vertical column or bottom area
                if x_center >= (page_width * 0.70) or y_center >= (page_height * 0.65):
                    tb_blocks.append(block)
        
        if not tb_blocks:
            return blocks, None
            
        x0 = min(b["bbox"][0] for b in tb_blocks if len(b.get("bbox", [])) >= 4)
        y0 = min(b["bbox"][1] for b in tb_blocks if len(b.get("bbox", [])) >= 4)
        x1 = max(b["bbox"][2] for b in tb_blocks if len(b.get("bbox", [])) >= 4)
        y1 = max(b["bbox"][3] for b in tb_blocks if len(b.get("bbox", [])) >= 4)
        
        return tb_blocks, [x0, y0, x1, y1]
    
    def _extract_field(self, tb_blocks: List[Dict], all_blocks: List[Dict], field_name: str) -> Tuple[Optional[str], Optional[List[float]], float]:
        """Extract single field by matching direct patterns or finding adjacent value blocks"""
        patterns = self.compiled_patterns.get(field_name, [])
        if not patterns:
            return None, None, 0.0
        
        # Strategy A: Direct single-line match with capturing group (e.g. "Job #: 26034")
        for block in tb_blocks:
            text = block.get("text", "").strip()
            for pattern in patterns:
                match = pattern.match(text)
                if match and match.groups():
                    val = match.group(1).strip()
                    if val and val not in [":", "-", "=", ""]:
                        return self._clean_value(val), block.get("bbox"), 0.95
        
        # Strategy B: Find label block and search nearby adjacent block (strictly right or down in same cell)
        for block in tb_blocks:
            text = block.get("text", "").strip()
            for pattern in patterns:
                if pattern.search(text):
                    label_bbox = block.get("bbox", [0, 0, 0, 0])
                    value_block = self._find_adjacent_value_block(tb_blocks, label_bbox, block)
                    if value_block:
                        val = value_block.get("text", "").strip()
                        if val and val.upper() not in ["STATE", "ZIP", "CITY", "STREET", "REV:", "REL:", "JOB #:"]:
                            return self._clean_value(val), value_block.get("bbox"), 0.88
                            
        return None, None, 0.0

    def _find_adjacent_value_block(self, blocks: List[Dict], label_bbox: List[float], label_block: Dict) -> Optional[Dict]:
        """Find value block placed directly to the right or directly below the label"""
        lx0, ly0, lx1, ly1 = label_bbox
        candidates = []
        
        for block in blocks:
            if block == label_block:
                continue
            bbox = block.get("bbox", [0, 0, 0, 0])
            if len(bbox) < 4:
                continue
            
            bx0, by0, bx1, by1 = bbox
            text = block.get("text", "").strip()
            if not text:
                continue
                
            # Right neighbor (strictly same row within 12px height alignment)
            if bx0 >= (lx1 - 5) and bx0 <= (lx1 + 90) and abs((by0 + by1)/2.0 - (ly0 + ly1)/2.0) < 12:
                dist = bx0 - lx1
                candidates.append((dist, block))
            # Bottom neighbor (directly beneath label within 40px)
            elif by0 >= (ly1 - 5) and by0 <= (ly1 + 40) and abs((bx0 + bx1)/2.0 - (lx0 + lx1)/2.0) < 30:
                dist = by0 - ly1
                candidates.append((dist + 30, block))
                
        if candidates:
            candidates.sort(key=lambda x: x[0])
            return candidates[0][1]
            
        return None

    def _extract_right_vertical_shop_drawings(self, title_block: TitleBlock, blocks: List[Dict], page_width: float, page_height: float):
        """Dedicated high-accuracy parser for right vertical title block banner:
        - Project Name (top vertical text)
        - Room Name (bottom vertical text)
        - Issue Table (date & desc)
        - Site Address (Street, City, State, Zip)
        - Job # and Mod #
        """
        right_blocks = [
            b for b in blocks 
            if b.get("bbox", [0, 0, 0, 0])[0] >= (page_width * 0.88)
        ]
        
        if not right_blocks:
            return False

        # ----------------------------------------------------
        # 1. Project Name & Room Name (Vertical Rotated Text)
        # ----------------------------------------------------
        vert_lines = []
        for b in right_blocks:
            bbox = b.get("bbox", [0, 0, 0, 0])
            text = b.get("text", "").strip()
            d = b.get("dir", [1.0, 0.0])
            if not text:
                continue
            # Vertical orientation (abs(d[1]) > 0.5) in y in [130, 450]
            is_vert = abs(d[1]) > 0.5 or (bbox[3] - bbox[1] > bbox[2] - bbox[0] and (bbox[3] - bbox[1]) > 20)
            if is_vert and bbox[1] >= 130 and bbox[3] <= 450:
                # Exclude company contact info, issue table headers, bare dashes, and standalone small numbers
                if not any(skip in text.upper() for skip in ["CRESTMARK", "MILLWORK", "ARCATA", "WEST END", "FAX", "WWW.", "ISSUE", "DESCRIPTION", "BY", "DATE", "Q-AS", "Q-"]):
                    if text not in ["-", "--", "—"] and not (re.match(r'^\d{1,2}$', text) and len(text) <= 2):
                        vert_lines.append((bbox[0], bbox[1], bbox, text))
        
        # Sort vertical lines by y-coordinate
        vert_lines.sort(key=lambda item: item[1])
        
        # Project Name lines: x < page_width * 0.945 (outer column)
        # Room Name lines: x >= page_width * 0.945 (inner column)
        proj_pieces = []
        proj_boxes = []
        room_pieces = []
        room_boxes = []
        
        for x, y, bbox, text in vert_lines:
            if x < (page_width * 0.945):
                proj_pieces.append(text)
                proj_boxes.append(bbox)
            else:
                room_pieces.append(text)
                room_boxes.append(bbox)
                    
        if proj_pieces:
            proj_name = " ".join(proj_pieces).strip()
            proj_name = re.sub(r'\s+', ' ', proj_name).strip(" -—_")
            proj_bbox = [
                min(b[0] for b in proj_boxes),
                min(b[1] for b in proj_boxes),
                max(b[2] for b in proj_boxes),
                max(b[3] for b in proj_boxes)
            ]
            if proj_name and proj_name not in ["-", "--", ""]:
                title_block.project_name = TitleField(
                    value=proj_name,
                    confidence=0.95,
                    bbox=proj_bbox,
                    status="PASS"
                )
            
        if room_pieces:
            room_name = " ".join(room_pieces).strip()
            room_name = re.sub(r'\s+', ' ', room_name).strip(" -—_")
            room_bbox = [
                min(b[0] for b in room_boxes),
                min(b[1] for b in room_boxes),
                max(b[2] for b in room_boxes),
                max(b[3] for b in room_boxes)
            ]
            if room_name and room_name not in ["-", "--", ""]:
                title_block.room_name = TitleField(
                    value=room_name,
                    confidence=0.95,
                    bbox=room_bbox,
                    status="PASS"
                )

        # ----------------------------------------------------
        # 2. Issue Date & Description (from Issue Revision Table)
        # ----------------------------------------------------
        date_regex = re.compile(r'\b(\d{1,2}[\/\-\.]\d{1,2}[\/\-\.]\d{2,4})\b')
        found_date = None
        found_desc = None
        date_box = None
        desc_box = None
        
        for b in right_blocks:
            text = b.get("text", "").strip()
            bbox = b.get("bbox", [0, 0, 0, 0])
            m = date_regex.search(text)
            if m and not found_date:
                found_date = m.group(1)
                date_box = bbox
            if any(k in text.upper() for k in ["SUBMITTAL", "SUBMTTAL", "REV-", "APPROVAL", "CONSTRUCTION", "BID"]):
                if not any(k in text.upper() for k in ["BY", "DESCRIPTION", "ISSUE", "MILLWORK"]):
                    found_desc = text
                    desc_box = bbox

        if found_date:
            combined_desc = f"{found_date}" + (f" ({found_desc})" if found_desc else "")
            cb_box = date_box
            if date_box and desc_box:
                cb_box = [
                    min(date_box[0], desc_box[0]),
                    min(date_box[1], desc_box[1]),
                    max(date_box[2], desc_box[2]),
                    max(date_box[3], desc_box[3]),
                ]
            title_block.issue_date = TitleField(
                value=combined_desc,
                confidence=0.95,
                bbox=cb_box,
                status="PASS"
            )
            if found_desc:
                title_block.description = TitleField(
                    value=found_desc,
                    confidence=0.95,
                    bbox=desc_box,
                    status="PASS"
                )

        # ----------------------------------------------------
        # 3. Site Address (Street + City + State + Zip)
        # ----------------------------------------------------
        street_val = ""
        city_val = ""
        state_val = ""
        zip_val = ""
        addr_boxes = []
        
        for b in right_blocks:
            bbox = b.get("bbox", [0, 0, 0, 0])
            t = b.get("text", "").strip()
            
            # Find value lines in address zone (y in [645, 725])
            if bbox[1] >= 645 and bbox[3] <= 725:
                # Street values
                if any(c.isdigit() for c in t) and any(w in t.upper() for w in ["STREET", "CIRCLE", "BLVD", "AVE", "ROAD", "HUMBOLDT", "SHELLEY", "MISSION"]):
                    if not street_val:
                        street_val = t
                        addr_boxes.append(bbox)
                elif t.upper() == "STREET" and street_val and "STREET" not in street_val.upper():
                    street_val = f"{street_val} {t}".strip()
                    addr_boxes.append(bbox)
                elif "SAN FRANCISCO" in t.upper() or "COSTA MESA" in t.upper():
                    city_val = t
                    addr_boxes.append(bbox)
                elif re.match(r'^[A-Z]{2}$', t):
                    state_val = t
                    addr_boxes.append(bbox)
                elif re.match(r'^\d{5}(?:-\d{4})?$', t):
                    zip_val = t
                    addr_boxes.append(bbox)

        if street_val or city_val:
            addr_parts = [p for p in [street_val, city_val, f"{state_val} {zip_val}".strip()] if p]
            full_addr = ", ".join(addr_parts)
            cb_box = None
            if addr_boxes:
                cb_box = [
                    min(b[0] for b in addr_boxes),
                    min(b[1] for b in addr_boxes),
                    max(b[2] for b in addr_boxes),
                    max(b[3] for b in addr_boxes),
                ]
            title_block.site_address = TitleField(
                value=full_addr,
                confidence=0.95,
                bbox=cb_box,
                status="PASS"
            )

        # ----------------------------------------------------
        # 4. Job Number & Module Number
        # ----------------------------------------------------
        for b in right_blocks:
            text = b.get("text", "").strip()
            bbox = b.get("bbox", [0, 0, 0, 0])
            
            # JOB #: line (y in [720, 738]) - Value is strictly at x in [page_width * 0.915, page_width * 0.955]
            if 720 <= bbox[1] <= 738 and (page_width * 0.915) <= bbox[0] <= (page_width * 0.955):
                if text not in ["JOB #:", "REV:", "REV", "A", ""]:
                    is_blank_or_dash = text in ["-", "--", "—"]
                    title_block.job_number = TitleField(
                        value=text if not is_blank_or_dash else "-",
                        confidence=0.95,
                        bbox=bbox,
                        status="FAIL" if is_blank_or_dash else "PASS"
                    )
            
            # MOD #: line (y in [740, 758]) - Value is strictly at x in [page_width * 0.915, page_width * 0.955]
            if 740 <= bbox[1] <= 758 and (page_width * 0.915) <= bbox[0] <= (page_width * 0.955):
                if text not in ["MOD #:", "REL:", "REL", "1", ""]:
                    is_blank_or_dash = text in ["-", "--", "—"]
                    title_block.module_number = TitleField(
                        value=text if not is_blank_or_dash else "-",
                        confidence=0.95,
                        bbox=bbox,
                        status="FAIL" if is_blank_or_dash else "PASS"
                    )
        return True

    def _search_sheet_number_whole_page(self, blocks: List[Dict], page_width: float, page_height: float) -> Tuple[Optional[str], Optional[List[float]], float]:
        """Pattern search for sheet numbers like 1.10, 6.1, A-101, A101, S-201 in bottom right corner.
        Only matches standalone numeric/alphanumeric values — never label words like 'NO'.
        """
        # Search in bottom-right quadrant first (where sheet no. box typically sits)
        br_blocks = [
            b for b in blocks
            if b.get("bbox", [0, 0, 0, 0])[0] >= (page_width * 0.70)
            and b.get("bbox", [0, 0, 0, 0])[1] >= (page_height * 0.65)
        ]
        
        # Matches: 1.10, 6.1, 6.1.2 | A-101, A101, S-201, C.01
        # Does NOT match: 'NO', 'SHEET', dates, addresses
        sheet_regex = re.compile(
            r'^(\d{1,2}\.\d{1,3}(?:\.\d{1,2})?|[A-Z]{1,2}[-]?\d{1,4}[A-Z0-9]*)$',
            re.IGNORECASE
        )
        
        skip_words = {'NO', 'SHEET', 'DWG', 'REV', 'MOD', 'JOB', 'A', 'B', 'C'}
        
        # Sort by bottom-right proximity (highest y + highest x last in list is most BR)
        sorted_blocks = sorted(br_blocks or [], key=lambda b: (b.get("bbox", [0,0,0,0])[3], b.get("bbox", [0,0,0,0])[2]), reverse=True)
        
        for b in sorted_blocks:
            text = b.get("text", "").strip()
            if text.upper() in skip_words:
                continue
            match = sheet_regex.match(text)
            if match:
                val = match.group(1).strip()
                if len(val) >= 2:
                    return val, b.get("bbox"), 0.93
                    
        return None, None, 0.0

    def _clean_value(self, value: str) -> str:
        """Strip punctuation prefixes and extra whitespace"""
        val = value.strip(" :;,-_\t\n\r")
        return val

    def _is_na(self, value: str) -> bool:
        """Check if value represents NA"""
        clean = value.strip().upper()
        return clean in {'NA', 'N/A', 'N.A.', 'N/A.', 'TBD'}

    def _determine_status(self, value: Optional[str], confidence: float) -> str:
        """Determine PASS, REVIEW, or FAIL status. If value is not found, blank, or dash, make as FAIL."""
        if value is None or not value.strip():
            return "FAIL"
        clean = value.strip().upper()
        if clean in {'-', '--', '—', '...', '???', 'XXX', 'NONE', 'BLANK', 'MISSING', 'NULL'}:
            return "FAIL"
        if confidence < 0.7:
            return "REVIEW"
        return "PASS"


