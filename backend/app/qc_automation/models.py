from pydantic import BaseModel, Field
from typing import Optional, List, Literal, Dict, Any

Status = Literal["PASS", "FAIL", "REVIEW", "WARNING"]
ConditionResult = Literal["TRUE", "FALSE", "REVIEW"]


class RuleCondition(BaseModel):
    """A specific test case condition evaluated for a rule"""
    condition_id: str  # e.g., "R1.1", "R1.2", "R2.1", etc.
    condition_name: str  # e.g., "Job Number Present & Valid"
    description: str = ""
    expected: str = ""
    actual: str = ""
    result: ConditionResult  # "TRUE" (Pass), "FALSE" (Fail), "REVIEW"
    message: str = ""
    page_number: Optional[int] = None
    bbox: Optional[List[float]] = None


class TextBlock(BaseModel):
    """Represents extracted text with position and confidence"""
    text: str
    bbox: List[float]  # [x0, y0, x1, y1] in PDF coordinates
    confidence: float = 1.0
    source: str = "pdf"  # "pdf" or "ocr"


class TitleField(BaseModel):
    """A field extracted from the title block"""
    value: Optional[str] = None
    confidence: float = 0.0
    bbox: Optional[List[float]] = None
    status: Status = "REVIEW"


class TitleBlock(BaseModel):
    """Complete title block data for a page"""
    job_number: TitleField = Field(default_factory=TitleField)
    module_number: TitleField = Field(default_factory=TitleField)
    project_name: TitleField = Field(default_factory=TitleField)
    room_name: TitleField = Field(default_factory=TitleField)
    site_address: TitleField = Field(default_factory=TitleField)
    sheet_number: TitleField = Field(default_factory=TitleField)
    issue_date: TitleField = Field(default_factory=TitleField)
    description: TitleField = Field(default_factory=TitleField)
    revision: TitleField = Field(default_factory=TitleField)
    bbox: Optional[List[float]] = None


class DrawingView(BaseModel):
    """A drawing view/panel on a page"""
    view_id: str
    bbox: List[float]
    drawing_id: Optional[str] = None
    drawing_title: Optional[str] = None
    scale: Optional[str] = None
    arch_ref: Optional[str] = None
    confidence: float = 1.0


class PageData(BaseModel):
    """All data extracted from a single page"""
    page_number: int
    width: float
    height: float
    text_blocks: List[TextBlock] = []
    title_block: Optional[TitleBlock] = None
    drawing_views: List[DrawingView] = []
    raw_text: str = ""


class CheckResult(BaseModel):
    """Result of a single rule check, containing granular test conditions"""
    rule_id: str
    rule_name: Optional[str] = None
    status: Status
    message: str
    confidence: float = 1.0
    page_number: Optional[int] = None
    bbox: Optional[List[float]] = None
    details: Optional[Dict[str, Any]] = None
    conditions: List[RuleCondition] = Field(default_factory=list)


class PageReport(BaseModel):
    """Report for a single page"""
    page: int
    sheet_number: Optional[str] = None
    width: float = 1000.0
    height: float = 800.0
    checks: List[CheckResult] = []
    title_block: Optional[TitleBlock] = None
    drawing_views: List[DrawingView] = []


class QualityReport(BaseModel):
    """Complete quality report for the document"""
    file: str
    report_id: Optional[str] = None
    overall_status: Status
    pages: List[PageReport]
    document_checks: List[CheckResult] = []
    all_conditions: List[RuleCondition] = Field(default_factory=list)
    condition_summary: Dict[str, int] = Field(default_factory=lambda: {
        "total_conditions": 0,
        "true_count": 0,
        "false_count": 0,
        "review_count": 0
    })
    summary: Dict[str, int] = Field(default_factory=lambda: {
        "total_pages": 0,
        "total_checks": 0,
        "pass_count": 0,
        "fail_count": 0,
        "review_count": 0,
        "warning_count": 0
    })
    generated_at: str = ""

