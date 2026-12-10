from typing import List, Dict, Any, Optional, Tuple
from .models import DrawingView
import re
import logging

logger = logging.getLogger(__name__)


class DrawingViewDetector:
    """Detects architectural drawing views, detail titles, scale notations, and architectural references"""
    
    # Patterns for view identifier symbols or callouts (e.g. 1, 2, 3, A, B, C)
    ID_PATTERNS = [
        r'^(?:DETAIL|VIEW|SECTION|ELEVATION)?\s*([0-9]{1,3}|[A-Z]{1,2}[0-9]?|[①-⑳])$',
        r'^\(?([0-9]{1,2}|[A-Z])\)?$',
    ]
    
    # Common view titles (e.g. ELEVATION NORTH - RECEPTION, PLAN - LARGE EXAM, KEY PLAN)
    TITLE_PATTERNS = [
        r'(?i)^(?:ELEVATION|PLAN|SECTION|DETAIL|KEY\s+PLAN)\s*[-:]?\s*.*',
        r'(?i)^(?:OVERALL\s+)?(?:FLOOR|ROOF|CEILING|FOUNDATION|SITE|REFLECTED\s+CEILING)\s+PLAN.*',
        r'(?i)^(?:NORTH|SOUTH|EAST|WEST|FRONT|REAR|SIDE|EXTERIOR|INTERIOR)\s+ELEVATION.*',
        r'(?i)^(?:BUILDING|WALL|TRANSVERSE|LONGITUDINAL|CROSS)\s+SECTION.*',
        r'(?i)^(?:DOOR|WINDOW|STAIR|ROOF|WALL|JAMB|SILL|HEAD|CALLOUT)\s+DETAIL.*',
        r'(?i)^(?:PLAN\s+SECTION\s+BASE|KEY\s+PLAN|SCHEDULE|DIAGRAM)\s*[-:]?\s*.*',
    ]
    
    # Scale notations (e.g., SCALE 1:32 (3/8" = 1'-0"), SCALE: NTS, SCALE 1:24 (1/2" = 1'-0"))
    SCALE_PATTERNS = [
        r'(?i)SCALE\s*[:=\-]?\s*(NTS|N\.T\.S\.?|NOT\s+TO\s+SCALE|AS\s+NOTED|NONE)',
        r'(?i)SCALE\s*[:=\-]?\s*(\d+\s*:\s*\d+\s*(?:\([^)]+\))?)',
        r'(?i)SCALE\s*[:=\-]?\s*(\d+\s*[\/:]\s*\d+\s*["\']?\s*=\s*\d+[\'"](?:\s*-\s*\d+[\'"]*)?)',
        r'(?i)^(NTS|N\.T\.S\.?|NOT\s+TO\s+SCALE)$',
        r'^(\d+\/\d+"\s*=\s*\d+[\'"](?:-\d+[\'"]*)?)$',
        r'^(\d+\s*:\s*\d+)$',
    ]
    
    # Architectural reference annotations (e.g., ARCH REF: 3/AE500, ARCH REF: SEE SCHEDULE, ARCH REF: NA)
    ARCH_REF_PATTERNS = [
        r'(?i)ARCH(?:ITECTURAL)?\s*REF(?:ERENCE)?\.?\s*[:=\-]?\s*([A-Z0-9\.\-\/\s\(\)]+)',
        r'(?i)REF(?:ERENCE)?\s*(?:DWG|DRAWING|SHEET)?\.?\s*[:=\-]?\s*([A-Z0-9\.\-\/\s]+)',
        r'(?i)REFER\s+TO\s+DWG\.?\s*[:=\-]?\s*([A-Z0-9\.\-\/\s]+)',
        r'(?i)SEE\s+(?:SHEET|SCHEDULE)\s*[:=\-]?\s*([A-Z0-9\.\-\/\s]*)',
    ]
    
    def __init__(self):
        self.id_patterns = [re.compile(p, re.IGNORECASE) for p in self.ID_PATTERNS]
        self.title_patterns = [re.compile(p) for p in self.TITLE_PATTERNS]
        self.scale_patterns = [re.compile(p, re.IGNORECASE) for p in self.SCALE_PATTERNS]
        self.arch_ref_patterns = [re.compile(p, re.IGNORECASE) for p in self.ARCH_REF_PATTERNS]
    
    def detect_drawing_views(self, page_data: Dict[str, Any]) -> List[DrawingView]:
        """Detect drawing views and their metadata on a page"""
        blocks = page_data.get("blocks", [])
        if not blocks:
            return []
        
        page_width = page_data.get("width", 1000.0)
        page_height = page_data.get("height", 800.0)
        
        # Exclude right-margin vertical title block column from view detection
        view_candidate_blocks = [
            b for b in blocks 
            if not (b.get("bbox", [0, 0, 0, 0])[0] >= page_width * 0.85)
        ]
        
        views = []
        visited_block_indices = set()
        
        # 1. Match View Titles
        for i, block in enumerate(view_candidate_blocks):
            if i in visited_block_indices:
                continue
                
            text = block.get("text", "").strip()
            if not text or len(text) < 3:
                continue
            
            tu = text.upper()
            
            # Avoid matching standard notes, schedules, or table headers as views
            if any(skip in tu for skip in [
                "NOTE", "GENERAL NOTE", "MATERIAL", "HARDWARE", "EQUIPMENT SCHEDULE",
                "PLUMBING SCHEDULE", "PLAN REF", "ELEVATION REF", "DOOR WIDTH",
                "ARCHITECT NOTE", "STRONG SIDE", "IN-WALL STUD"
            ]):
                continue
                
            if tu.endswith("ELEVATION.") or tu.endswith("PLAN.") or len(text) < 4:
                continue
                
            is_title = any(p.match(text) for p in self.title_patterns)
            
            if is_title:
                visited_block_indices.add(i)
                title_bbox = block.get("bbox", [0, 0, 0, 0])
                
                # Check for nearby ID, Scale, and Arch Ref
                view_id, id_bbox = self._find_nearby_view_id(view_candidate_blocks, title_bbox, visited_block_indices)
                scale, scale_bbox = self._find_nearby_scale(view_candidate_blocks, title_bbox, visited_block_indices)
                arch_ref, arch_ref_bbox = self._find_nearby_arch_ref(view_candidate_blocks, title_bbox, visited_block_indices)
                
                composite_bbox = self._calc_composite_bbox(title_bbox, [id_bbox, scale_bbox, arch_ref_bbox])
                view_name_id = view_id if view_id else f"{len(views) + 1}"
                
                views.append(DrawingView(
                    view_id=str(view_name_id),
                    bbox=composite_bbox,
                    drawing_id=view_id,
                    drawing_title=text,
                    scale=scale,
                    arch_ref=arch_ref,
                    confidence=0.95 if view_id and scale else 0.85
                ))
        
        # 2. Look for standalone scale blocks or detail headers if no views found yet
        if not views:
            for i, block in enumerate(view_candidate_blocks):
                text = block.get("text", "").strip()
                for sp in self.scale_patterns:
                    m = sp.search(text)
                    if m:
                        scale_val = m.group(1) if m.groups() else text
                        views.append(DrawingView(
                            view_id=f"{len(views) + 1}",
                            bbox=block.get("bbox", [0, 0, 0, 0]),
                            drawing_id=f"{len(views) + 1}",
                            drawing_title=f"Drawing View {len(views) + 1}",
                            scale=scale_val,
                            arch_ref=None,
                            confidence=0.75
                        ))
                        break
                        
        return views

    def _find_nearby_view_id(self, blocks: List[Dict], title_bbox: List[float], visited: set) -> Tuple[Optional[str], Optional[List[float]]]:
        """Look for view ID bubble directly to left, above, or near title area"""
        tx0, ty0, tx1, ty1 = title_bbox
        candidates = []
        
        for idx, block in enumerate(blocks):
            if idx in visited:
                continue
            text = block.get("text", "").strip()
            bbox = block.get("bbox", [0, 0, 0, 0])
            if len(bbox) < 4:
                continue
            
            bx0, by0, bx1, by1 = bbox
            
            # View bubble is a single identifier: 1, 2, 3, 4, A, B
            if re.match(r'^(?:[1-9][0-9]?|[A-Z])$', text):
                # Strictly to the left of the title (within 70px) and same vertical band (within 25px)
                if 0 <= (tx0 - bx0) <= 75 and abs(by0 - ty0) <= 25:
                    dist = (tx0 - bx1) + abs(by0 - ty0)
                    candidates.append((dist, idx, text, bbox))
                # Or directly above the title (within 55px)
                elif abs(bx0 - tx0) <= 35 and 0 <= (ty0 - by0) <= 55:
                    dist = 40 + (ty0 - by0)
                    candidates.append((dist, idx, text, bbox))
                    
        if candidates:
            candidates.sort(key=lambda x: x[0])
            best = candidates[0]
            visited.add(best[1])
            return best[2], best[3]
                        
        return None, None

    def _find_nearby_scale(self, blocks: List[Dict], title_bbox: List[float], visited: set) -> Tuple[Optional[str], Optional[List[float]]]:
        """Look for scale definition directly below or adjacent to title"""
        tx0, ty0, tx1, ty1 = title_bbox
        
        for idx, block in enumerate(blocks):
            if idx in visited:
                continue
            text = block.get("text", "").strip()
            bbox = block.get("bbox", [0, 0, 0, 0])
            if len(bbox) < 4:
                continue
            
            bx0, by0, bx1, by1 = bbox
            # Directly below title (within 35px vertical and 80px horizontal)
            if 0 <= (by0 - ty1) <= 35 and abs(bx0 - tx0) <= 80:
                if "SCALE" in text.upper() or any(p.search(text) for p in self.scale_patterns):
                    for sp in self.scale_patterns:
                        match = sp.search(text)
                        if match:
                            visited.add(idx)
                            return text.strip(), bbox
                        
        return None, None

    def _find_nearby_arch_ref(self, blocks: List[Dict], title_bbox: List[float], visited: set) -> Tuple[Optional[str], Optional[List[float]]]:
        """Look for ARCH REF annotation near the view title / scale area"""
        tx0, ty0, tx1, ty1 = title_bbox
        
        for idx, block in enumerate(blocks):
            if idx in visited:
                continue
            text = block.get("text", "").strip()
            bbox = block.get("bbox", [0, 0, 0, 0])
            if len(bbox) < 4:
                continue
            
            bx0, by0, bx1, by1 = bbox
            # Beneath title / scale (within 50px vertical and 80px horizontal)
            if 0 <= (by0 - ty1) <= 50 and abs(bx0 - tx0) <= 80:
                for ap in self.arch_ref_patterns:
                    match = ap.search(text)
                    if match:
                        visited.add(idx)
                        ref_text = match.group(1) if match.groups() else text
                        return ref_text.strip(), bbox
                        
        return None, None

    def _calc_composite_bbox(self, primary_bbox: List[float], other_bboxes: List[Optional[List[float]]]) -> List[float]:
        """Calculate encompassing bounding box for view callout"""
        valid_boxes = [primary_bbox] + [b for b in other_bboxes if b and len(b) >= 4]
        x0 = min(b[0] for b in valid_boxes)
        y0 = min(b[1] for b in valid_boxes)
        x1 = max(b[2] for b in valid_boxes)
        y1 = max(b[3] for b in valid_boxes)
        return [max(0.0, x0 - 4.0), max(0.0, y0 - 4.0), x1 + 4.0, y1 + 4.0]

