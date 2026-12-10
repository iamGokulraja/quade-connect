import os
from datetime import datetime
from typing import List, Dict, Any, Optional
import logging

from .models import (
    PageData, TitleBlock, DrawingView, CheckResult,
    PageReport, QualityReport, Status, TextBlock
)
from .pdf_processor import PDFProcessor
from .ocr_engine import OCREngine
from .title_block_extractor import TitleBlockExtractor
from .drawing_view_detector import DrawingViewDetector
from .rules import check_r1, check_r2, check_r3, check_r4, check_r5, check_r6, check_b1

logger = logging.getLogger(__name__)


class ReviewPipeline:
    """End-to-end Drawing Quality Review Pipeline"""
    
    def __init__(self):
        self.ocr_engine = OCREngine()
        self.title_extractor = TitleBlockExtractor()
        self.view_detector = DrawingViewDetector()
        
    def process_pdf(self, pdf_path: str) -> QualityReport:
        """Process a PDF drawing package and execute all quality rules"""
        if not os.path.exists(pdf_path):
            raise FileNotFoundError(f"File not found: {pdf_path}")
            
        processor = PDFProcessor(pdf_path)
        extracted_pages = processor.extract_pages()
        
        pages_data: List[PageData] = []
        
        # 1. Process each page: Text Extraction + OCR fallback + TitleBlock + DrawingViews
        for p_info in extracted_pages:
            page_num = p_info["page"]
            blocks = p_info["blocks"]
            width = p_info["width"]
            height = p_info["height"]
            
            # Scanned fallback: If text blocks are insufficient (< 5 blocks), run OCR if available
            if len(blocks) < 5 and self.ocr_engine.is_available():
                logger.info(f"Page {page_num} has minimal vector text ({len(blocks)} blocks). Running OCR...")
                try:
                    pixmap_img = processor.render_page_image(page_num, dpi=150)
                    # Temporary save or direct pixmap OCR
                    ocr_blocks = self.ocr_engine.extract_text_from_image(pixmap_img)
                    if ocr_blocks:
                        blocks.extend(ocr_blocks)
                except Exception as e:
                    logger.warning(f"OCR execution skipped for page {page_num}: {e}")
                    
            p_data = PageData(
                page_number=page_num,
                width=width,
                height=height,
                text_blocks=[TextBlock(**b) for b in blocks if "text" in b and "bbox" in b],
                raw_text=p_info.get("raw_text", "")
            )
            
            # Extract Title Block
            p_data.title_block = self.title_extractor.extract_title_block(p_info)
            
            # Extract Drawing Views
            p_data.drawing_views = self.view_detector.detect_drawing_views(p_info)
            
            pages_data.append(p_data)
            
        # 2. Prepare structured collections for rule evaluations
        pages_title_blocks = [(p.page_number, p.title_block) for p in pages_data]
        pages_views = [(p.page_number, p.drawing_views) for p in pages_data]
        
        all_sheet_numbers = set()
        for p in pages_data:
            if p.title_block and p.title_block.sheet_number and p.title_block.sheet_number.value:
                all_sheet_numbers.add(p.title_block.sheet_number.value.strip())
                
        # 3. Execute all 6 Core Quality Rules
        r1_overall, r1_pages = check_r1(pages_title_blocks)
        r2_overall, r2_pages = check_r2(pages_title_blocks)
        r3_overall, r3_pages = check_r3(pages_title_blocks)
        r4_overall, r4_pages = check_r4(pages_views)
        r5_overall, r5_pages = check_r5(pages_views)
        r6_overall, r6_pages = check_r6(pages_views, all_sheet_numbers)

        # 3b. Execute Bonus Rule B1: Material & Hardware Tag Consistency
        pages_blocks = [
            (p.page_number,
             [{'text': tb.text, 'bbox': tb.bbox, 'confidence': tb.confidence} for tb in p.text_blocks],
             p.width,
             p.height)
            for p in pages_data
        ]
        b1_overall, b1_pages = check_b1(pages_blocks)

        document_checks = [r1_overall, r2_overall, r3_overall, r4_overall, r5_overall, r6_overall, b1_overall]
        
        # 4. Map checks to PageReports
        page_checks_map: Dict[int, List[CheckResult]] = {p.page_number: [] for p in pages_data}
        
        for rule_results in [r1_pages, r2_pages, r3_pages, r4_pages, r5_pages, r6_pages, b1_pages]:
            for r in rule_results:
                if r.page_number and r.page_number in page_checks_map:
                    page_checks_map[r.page_number].append(r)
                    
        page_reports: List[PageReport] = []
        for p in pages_data:
            sheet_num = None
            if p.title_block and p.title_block.sheet_number:
                sheet_num = p.title_block.sheet_number.value
                
            page_reports.append(PageReport(
                page=p.page_number,
                sheet_number=sheet_num,
                width=p.width,
                height=p.height,
                checks=page_checks_map.get(p.page_number, []),
                title_block=p.title_block,
                drawing_views=p.drawing_views
            ))
            
        # 5. Compute overall document summary, test conditions, and status
        all_checks = document_checks + [c for checks in page_checks_map.values() for c in checks]
        
        # Aggregate unique conditions
        all_conditions = []
        seen_cond_ids = set()
        for chk in all_checks:
            for cond in chk.conditions:
                if cond.condition_id not in seen_cond_ids:
                    seen_cond_ids.add(cond.condition_id)
                    all_conditions.append(cond)
                    
        true_cond_count = sum(1 for c in all_conditions if c.result == "TRUE")
        false_cond_count = sum(1 for c in all_conditions if c.result == "FALSE")
        review_cond_count = sum(1 for c in all_conditions if c.result == "REVIEW")
        
        pass_count = sum(1 for c in all_checks if c.status == "PASS")
        fail_count = sum(1 for c in all_checks if c.status == "FAIL")
        review_count = sum(1 for c in all_checks if c.status == "REVIEW")
        warning_count = sum(1 for c in all_checks if c.status == "WARNING")
        
        if false_cond_count > 0 or fail_count > 0:
            overall_status: Status = "FAIL"
        elif review_cond_count > 0 or review_count > 0:
            overall_status = "REVIEW"
        elif warning_count > 0:
            overall_status = "WARNING"
        else:
            overall_status = "PASS"
            
        summary = {
            "total_pages": len(pages_data),
            "total_checks": len(all_checks),
            "pass_count": pass_count,
            "fail_count": fail_count,
            "review_count": review_count,
            "warning_count": warning_count
        }
        
        condition_summary = {
            "total_conditions": len(all_conditions),
            "true_count": true_cond_count,
            "false_count": false_cond_count,
            "review_count": review_cond_count
        }
        
        return QualityReport(
            file=os.path.basename(pdf_path),
            overall_status=overall_status,
            pages=page_reports,
            document_checks=document_checks,
            all_conditions=all_conditions,
            condition_summary=condition_summary,
            summary=summary,
            generated_at=datetime.utcnow().isoformat() + "Z"
        )
