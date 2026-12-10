import os
import tempfile
from typing import List, Dict, Any, Optional
import logging

logger = logging.getLogger(__name__)


class OCREngine:
    """OCR engine using PaddleOCR with fallback for environments without PaddleOCR"""
    
    _instance = None
    
    def __new__(cls):
        if cls._instance is None:
            cls._instance = super(OCREngine, cls).__new__(cls)
            cls._instance._ocr = None
            cls._instance._initialized = False
            cls._instance._init_engine()
        return cls._instance
    
    def _init_engine(self):
        """Initialize PaddleOCR if available"""
        try:
            from paddleocr import PaddleOCR
            self._ocr = PaddleOCR(
                use_angle_cls=True,
                lang='en',
                show_log=False
            )
            self._initialized = True
            logger.info("PaddleOCR engine initialized successfully.")
        except Exception as e:
            logger.warning(f"PaddleOCR not available or failed to initialize: {e}. Running in text-extraction fallback mode.")
            self._ocr = None
            self._initialized = False
    
    def is_available(self) -> bool:
        """Check if OCR is available"""
        return self._initialized and self._ocr is not None
    
    def extract_text_from_image(self, image_path: str) -> List[Dict[str, Any]]:
        """Extract text from an image using OCR"""
        if not self.is_available():
            return []
        
        try:
            result = self._ocr.ocr(image_path, cls=True)
            blocks = []
            
            if result and result[0]:
                for line in result[0]:
                    bbox, (text, confidence) = line
                    # Convert polygon bbox to [x0, y0, x1, y1] format
                    x0 = float(min(p[0] for p in bbox))
                    y0 = float(min(p[1] for p in bbox))
                    x1 = float(max(p[0] for p in bbox))
                    y1 = float(max(p[1] for p in bbox))
                    
                    blocks.append({
                        "text": text.strip(),
                        "bbox": [x0, y0, x1, y1],
                        "confidence": float(confidence),
                        "source": "ocr"
                    })
            
            return blocks
            
        except Exception as e:
            logger.error(f"OCR error on image {image_path}: {e}")
            return []
    
    def extract_text_from_pixmap(self, pixmap) -> List[Dict[str, Any]]:
        """Extract text from a PyMuPDF pixmap"""
        if not self.is_available():
            return []
        
        tmp_path = None
        try:
            with tempfile.NamedTemporaryFile(suffix='.png', delete=False) as tmp:
                tmp_path = tmp.name
                pixmap.save(tmp_path)
            
            return self.extract_text_from_image(tmp_path)
            
        except Exception as e:
            logger.error(f"OCR from pixmap error: {e}")
            return []
        finally:
            if tmp_path and os.path.exists(tmp_path):
                try:
                    os.unlink(tmp_path)
                except Exception:
                    pass
