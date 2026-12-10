import os
import io
from typing import List, Dict, Any, Optional
import logging

logger = logging.getLogger(__name__)


class PDFProcessor:
    """Handles PDF text extraction, layout bounding boxes, and page rendering"""
    
    def __init__(self, pdf_path: str):
        self.pdf_path = pdf_path
        if not os.path.exists(self.pdf_path):
            raise FileNotFoundError(f"PDF file not found at: {self.pdf_path}")
            
    def get_page_count(self) -> int:
        """Return total page count"""
        try:
            import fitz
            doc = fitz.open(self.pdf_path)
            cnt = len(doc)
            doc.close()
            return cnt
        except Exception:
            import pypdfium2 as pdfium
            pdf = pdfium.PdfDocument(self.pdf_path)
            cnt = len(pdf)
            pdf.close()
            return cnt

    def extract_pages(self) -> List[Dict[str, Any]]:
        """Extract all pages with positioned text blocks and metadata"""
        # Try PyMuPDF first
        try:
            import fitz
            doc = fitz.open(self.pdf_path)
            pages = []
            for page_num, page in enumerate(doc, start=1):
                rect = page.rect
                width = float(rect.width)
                height = float(rect.height)
                text_dict = page.get_text("dict")
                blocks = []
                for block in text_dict.get("blocks", []):
                    if block.get("type") == 0:
                        for line in block.get("lines", []):
                            line_text = "".join(span.get("text", "") for span in line.get("spans", [])).strip()
                            if line_text:
                                bbox = line.get("bbox", [0, 0, 0, 0])
                                font_size = line.get("spans", [{}])[0].get("size", 10.0) if line.get("spans") else 10.0
                                dir_vec = [float(d) for d in line.get("dir", [1.0, 0.0])]
                                blocks.append({
                                    "text": line_text,
                                    "bbox": [float(b) for b in bbox],
                                    "confidence": 1.0,
                                    "source": "pdf",
                                    "font_size": font_size,
                                    "dir": dir_vec,
                                })
                raw_text = page.get_text()
                pages.append({
                    "page": page_num,
                    "width": width,
                    "height": height,
                    "blocks": blocks,
                    "raw_text": raw_text
                })
            doc.close()
            return pages
        except Exception as e:
            logger.info(f"Using pdfplumber/pypdf fallback engine: {e}")
            try:
                return self._extract_with_pdfplumber()
            except Exception as e2:
                logger.info(f"Using pypdf text extraction fallback: {e2}")
                return self._extract_with_pypdf()

    def _extract_with_pypdf(self) -> List[Dict[str, Any]]:
        """Extract text lines and page geometry using pypdf (zero native binary deps)."""
        from pypdf import PdfReader

        reader = PdfReader(self.pdf_path)
        pages: List[Dict[str, Any]] = []
        for page_num, page in enumerate(reader.pages, start=1):
            box = page.mediabox
            width = float(box.width) if box and box.width else 1224.0
            height = float(box.height) if box and box.height else 792.0
            raw_text = page.extract_text() or ""
            lines = [ln.strip() for ln in raw_text.splitlines() if ln.strip()]
            blocks: List[Dict[str, Any]] = []
            step_y = max(14.0, (height - 80.0) / max(len(lines), 1))
            for idx, ln in enumerate(lines):
                y0 = min(height - 20.0, 30.0 + idx * step_y)
                y1 = min(height - 6.0, y0 + 12.0)
                blocks.append(
                    {
                        "text": ln,
                        "bbox": [36.0, round(y0, 2), min(width - 36.0, 36.0 + len(ln) * 6.5), round(y1, 2)],
                        "confidence": 1.0,
                        "source": "pdf",
                        "font_size": 10.0,
                        "dir": [1.0, 0.0],
                    }
                )
            pages.append(
                {
                    "page": page_num,
                    "width": width,
                    "height": height,
                    "blocks": blocks,
                    "raw_text": raw_text,
                }
            )
        return pages

    def _extract_with_pdfplumber(self) -> List[Dict[str, Any]]:
        """Extract text blocks using pdfplumber"""
        import pdfplumber
        pages = []
        with pdfplumber.open(self.pdf_path) as pdf:
            for page_num, page in enumerate(pdf.pages, start=1):
                width = float(page.width)
                height = float(page.height)
                raw_text = page.extract_text() or ""
                words = page.extract_words(keep_blank_chars=False)
                
                # Group adjacent words on same line into cohesive text spans
                blocks = []
                current_line = []
                last_top = None
                
                for w in words:
                    top = float(w['top'])
                    bottom = float(w['bottom'])
                    x0 = float(w['x0'])
                    x1 = float(w['x1'])
                    text = w['text']
                    
                    if last_top is None or abs(top - last_top) < 6:
                        current_line.append((x0, top, x1, bottom, text))
                        last_top = top
                    else:
                        if current_line:
                            line_text = " ".join([c[4] for c in current_line])
                            lx0 = min(c[0] for c in current_line)
                            ly0 = min(c[1] for c in current_line)
                            lx1 = max(c[2] for c in current_line)
                            ly1 = max(c[3] for c in current_line)
                            blocks.append({
                                "text": line_text,
                                "bbox": [lx0, ly0, lx1, ly1],
                                "confidence": 1.0,
                                "source": "pdf",
                                "font_size": ly1 - ly0
                            })
                        current_line = [(x0, top, x1, bottom, text)]
                        last_top = top
                        
                if current_line:
                    line_text = " ".join([c[4] for c in current_line])
                    lx0 = min(c[0] for c in current_line)
                    ly0 = min(c[1] for c in current_line)
                    lx1 = max(c[2] for c in current_line)
                    ly1 = max(c[3] for c in current_line)
                    blocks.append({
                        "text": line_text,
                        "bbox": [lx0, ly0, lx1, ly1],
                        "confidence": 1.0,
                        "source": "pdf",
                        "font_size": ly1 - ly0
                    })
                    
                pages.append({
                    "page": page_num,
                    "width": width,
                    "height": height,
                    "blocks": blocks,
                    "raw_text": raw_text
                })
        return pages
    
    def render_page_image(self, page_num: int, dpi: int = 150) -> bytes:
        """Render a single page to PNG bytes for frontend display and OCR"""
        try:
            import fitz
            doc = fitz.open(self.pdf_path)
            if page_num < 1 or page_num > len(doc):
                doc.close()
                raise ValueError(f"Page number {page_num} out of bounds")
            page = doc[page_num - 1]
            zoom = dpi / 72.0
            mat = fitz.Matrix(zoom, zoom)
            pix = page.get_pixmap(matrix=mat, alpha=False)
            img_bytes = pix.tobytes("png")
            doc.close()
            return img_bytes
        except Exception:
            import pypdfium2 as pdfium
            pdf = pdfium.PdfDocument(self.pdf_path)
            if page_num < 1 or page_num > len(pdf):
                pdf.close()
                raise ValueError(f"Page number {page_num} out of bounds")
            page = pdf[page_num - 1]
            scale = dpi / 72.0
            bitmap = page.render(scale=scale)
            pil_image = bitmap.to_pil()
            output = io.BytesIO()
            pil_image.save(output, format="PNG")
            img_bytes = output.getvalue()
            pdf.close()
            return img_bytes
