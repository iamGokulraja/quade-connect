import csv
import io
import json
from typing import Dict, Any
from .models import QualityReport


class ReportExporter:
    """Exports QualityReport to multiple standard formats"""
    
    @staticmethod
    def to_json(report: QualityReport, indent: int = 2) -> str:
        """Export report to formatted JSON string"""
        return report.model_dump_json(indent=indent)

    @staticmethod
    def to_csv(report: QualityReport) -> str:
        """Export all document-level and page-level findings to CSV format"""
        output = io.StringIO()
        writer = csv.writer(output)
        
        # Header
        writer.writerow([
            "File",
            "Page",
            "Sheet Number",
            "Rule ID",
            "Rule Name",
            "Status",
            "Message",
            "Confidence"
        ])
        
        # Document-level checks
        for doc_check in report.document_checks:
            writer.writerow([
                report.file,
                "ALL",
                "N/A",
                doc_check.rule_id,
                doc_check.rule_name or "",
                doc_check.status,
                doc_check.message,
                f"{doc_check.confidence:.2f}"
            ])
            
        # Page-level checks
        for page_report in report.pages:
            for check in page_report.checks:
                writer.writerow([
                    report.file,
                    f"Page {page_report.page}",
                    page_report.sheet_number or "N/A",
                    check.rule_id,
                    check.rule_name or "",
                    check.status,
                    check.message,
                    f"{check.confidence:.2f}"
                ])
                
        return output.getvalue()

    @staticmethod
    def to_markdown_summary(report: QualityReport) -> str:
        """Generate high-level markdown summary of the quality audit"""
        lines = [
            f"# Drawing Quality Audit Report: {report.file}",
            f"**Overall Status**: {report.overall_status}",
            f"**Generated**: {report.generated_at}",
            "",
            "## Summary Metrics",
            f"- **Total Sheets**: {report.summary.get('total_pages', 0)}",
            f"- **Total Rule Checks**: {report.summary.get('total_checks', 0)}",
            f"- **PASS**: {report.summary.get('pass_count', 0)}",
            f"- **FAIL**: {report.summary.get('fail_count', 0)}",
            f"- **REVIEW**: {report.summary.get('review_count', 0)}",
            f"- **WARNING**: {report.summary.get('warning_count', 0)}",
            "",
            "## Document Rule Evaluations",
            "| Rule | Status | Description |",
            "| --- | --- | --- |"
        ]
        
        for c in report.document_checks:
            lines.append(f"| {c.rule_id} - {c.rule_name} | **{c.status}** | {c.message} |")
            
        lines.append("")
        lines.append("## Detailed Page Breakdown")
        
        for p in report.pages:
            lines.append(f"### Page {p.page} (Sheet: {p.sheet_number or 'N/A'})")
            for c in p.checks:
                lines.append(f"- `[{c.status}]` **{c.rule_id}**: {c.message}")
            lines.append("")
            
        return "\n".join(lines)

    @staticmethod
    def to_pdf(report: QualityReport) -> bytes:
        """Generate a complete, professionally formatted PDF Quality Assurance Audit Report"""
        from reportlab.lib.pagesizes import letter
        from reportlab.lib import colors
        from reportlab.platypus import (
            SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle, PageBreak, KeepTogether, HRFlowable
        )
        from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
        from reportlab.lib.units import inch

        buffer = io.BytesIO()
        doc = SimpleDocTemplate(
            buffer,
            pagesize=letter,
            leftMargin=36,
            rightMargin=36,
            topMargin=36,
            bottomMargin=36
        )

        styles = getSampleStyleSheet()
        
        # Custom Typography
        title_style = ParagraphStyle(
            'DocTitle',
            parent=styles['Heading1'],
            fontName='Helvetica-Bold',
            fontSize=18,
            leading=22,
            textColor=colors.HexColor('#0f172a'),
            spaceAfter=4
        )
        sub_style = ParagraphStyle(
            'DocSub',
            parent=styles['Normal'],
            fontName='Helvetica',
            fontSize=9,
            leading=12,
            textColor=colors.HexColor('#64748b'),
            spaceAfter=12
        )
        h2_style = ParagraphStyle(
            'SecH2',
            parent=styles['Heading2'],
            fontName='Helvetica-Bold',
            fontSize=12,
            leading=16,
            textColor=colors.HexColor('#1e293b'),
            spaceBefore=10,
            spaceAfter=6
        )
        cell_bold = ParagraphStyle(
            'CellBold',
            fontName='Helvetica-Bold',
            fontSize=8,
            leading=10,
            textColor=colors.HexColor('#1e293b')
        )
        cell_normal = ParagraphStyle(
            'CellNorm',
            fontName='Helvetica',
            fontSize=7.5,
            leading=9.5,
            textColor=colors.HexColor('#334155')
        )
        cell_pass = ParagraphStyle(
            'CellPass',
            fontName='Helvetica-Bold',
            fontSize=8,
            leading=10,
            textColor=colors.HexColor('#16a34a')
        )
        cell_fail = ParagraphStyle(
            'CellFail',
            fontName='Helvetica-Bold',
            fontSize=8,
            leading=10,
            textColor=colors.HexColor('#dc2626')
        )
        cell_review = ParagraphStyle(
            'CellRev',
            fontName='Helvetica-Bold',
            fontSize=8,
            leading=10,
            textColor=colors.HexColor('#d97706')
        )

        elements = []

        # 1. Header Banner
        header_data = [
            [
                Paragraph("<b>DRAWING QUALITY REVIEW AUDIT REPORT</b>", title_style),
                Paragraph(
                    f"<font color='{'#16a34a' if report.overall_status == 'PASS' else '#dc2626' if report.overall_status == 'FAIL' else '#d97706'}'><b>OVERALL STATUS: {report.overall_status}</b></font>",
                    ParagraphStyle('HStatus', fontName='Helvetica-Bold', fontSize=12, leading=14, alignment=2)
                )
            ],
            [
                Paragraph(f"Drawing Package: <b>{report.file}</b> | Generated: {report.generated_at[:19]} UTC", sub_style),
                Paragraph(f"Total Sheets: {report.summary.get('total_pages', 0)} | Rules Evaluated: 6", ParagraphStyle('HSubR', fontName='Helvetica', fontSize=8, leading=10, textColor=colors.HexColor('#64748b'), alignment=2))
            ]
        ]
        t_header = Table(header_data, colWidths=[360, 180])
        t_header.setStyle(TableStyle([
            ('VALIGN', (0,0), (-1,-1), 'MIDDLE'),
            ('BOTTOMPADDING', (0,0), (-1,-1), 2),
            ('TOPPADDING', (0,0), (-1,-1), 2),
        ]))
        elements.append(t_header)
        elements.append(HRFlowable(width="100%", thickness=1.5, color=colors.HexColor("#0284c7"), spaceAfter=10))

        # 2. Executive Scorecard
        cs = report.condition_summary or {}
        score_data = [
            [
                Paragraph("<b>Total Sheets</b>", cell_bold),
                Paragraph("<b>Test Conditions</b>", cell_bold),
                Paragraph("<b>TRUE (Passed)</b>", cell_bold),
                Paragraph("<b>FALSE (Failed)</b>", cell_bold),
                Paragraph("<b>REVIEW Needed</b>", cell_bold),
            ],
            [
                Paragraph(str(report.summary.get('total_pages', len(report.pages))), cell_normal),
                Paragraph(str(cs.get('total_conditions', len(report.all_conditions))), cell_normal),
                Paragraph(f"<font color='#16a34a'><b>{cs.get('true_count', 0)}</b></font>", cell_normal),
                Paragraph(f"<font color='#dc2626'><b>{cs.get('false_count', 0)}</b></font>", cell_normal),
                Paragraph(f"<font color='#d97706'><b>{cs.get('review_count', 0)}</b></font>", cell_normal),
            ]
        ]
        t_score = Table(score_data, colWidths=[108, 108, 108, 108, 108])
        t_score.setStyle(TableStyle([
            ('BACKGROUND', (0,0), (-1,0), colors.HexColor('#f1f5f9')),
            ('ALIGN', (0,0), (-1,-1), 'CENTER'),
            ('VALIGN', (0,0), (-1,-1), 'MIDDLE'),
            ('GRID', (0,0), (-1,-1), 0.5, colors.HexColor('#cbd5e1')),
            ('TOPPADDING', (0,0), (-1,-1), 5),
            ('BOTTOMPADDING', (0,0), (-1,-1), 5),
        ]))
        elements.append(t_score)
        elements.append(Spacer(1, 12))

        # 3. Core QA Rules Summary (R1 - R6)
        elements.append(Paragraph("<b>1. Core QA Rules Scorecard (R1 – R6)</b>", h2_style))
        rule_rows = [
            [
                Paragraph("<b>Rule ID</b>", cell_bold),
                Paragraph("<b>Rule Name</b>", cell_bold),
                Paragraph("<b>Status</b>", cell_bold),
                Paragraph("<b>Audit Findings & Details</b>", cell_bold)
            ]
        ]
        for dc in report.document_checks:
            st_p = Paragraph(f"<font color='{'#16a34a' if dc.status == 'PASS' else '#dc2626' if dc.status == 'FAIL' else '#d97706'}'><b>{dc.status}</b></font>", cell_bold)
            rule_rows.append([
                Paragraph(f"<b>{dc.rule_id}</b>", cell_bold),
                Paragraph(dc.rule_name or "", cell_normal),
                st_p,
                Paragraph(dc.message or "", cell_normal)
            ])
        t_rules = Table(rule_rows, colWidths=[55, 145, 60, 280])
        t_rules.setStyle(TableStyle([
            ('BACKGROUND', (0,0), (-1,0), colors.HexColor('#0f172a')),
            ('TEXTCOLOR', (0,0), (-1,0), colors.white),
            ('VALIGN', (0,0), (-1,-1), 'TOP'),
            ('GRID', (0,0), (-1,-1), 0.5, colors.HexColor('#e2e8f0')),
            ('TOPPADDING', (0,0), (-1,-1), 4),
            ('BOTTOMPADDING', (0,0), (-1,-1), 4),
        ]))
        elements.append(t_rules)
        elements.append(Spacer(1, 14))

        # 4. Sheet Metadata & Title Block Inventory
        elements.append(Paragraph("<b>2. Title Block Metadata per Sheet</b>", h2_style))
        tb_rows = [
            [
                Paragraph("<b>Page / Sheet</b>", cell_bold),
                Paragraph("<b>Project Name</b>", cell_bold),
                Paragraph("<b>Room Name</b>", cell_bold),
                Paragraph("<b>Job #</b>", cell_bold),
                Paragraph("<b>Mod #</b>", cell_bold),
                Paragraph("<b>Issue Date & Desc</b>", cell_bold),
                Paragraph("<b>Site Address</b>", cell_bold),
            ]
        ]
        for p in report.pages:
            tb = p.title_block
            sheet_str = f"Page {p.page} ({p.sheet_number or 'N/A'})"
            proj_str = (tb.project_name.value if tb and tb.project_name and tb.project_name.value else "MISSING")
            room_str = (tb.room_name.value if tb and tb.room_name and tb.room_name.value else "MISSING")
            job_str = (tb.job_number.value if tb and tb.job_number and tb.job_number.value else "MISSING")
            mod_str = (tb.module_number.value if tb and tb.module_number and tb.module_number.value else "MISSING")
            date_str = (tb.issue_date.value if tb and tb.issue_date and tb.issue_date.value else "MISSING")
            addr_str = (tb.site_address.value if tb and tb.site_address and tb.site_address.value else "MISSING")
            
            tb_rows.append([
                Paragraph(f"<b>{sheet_str}</b>", cell_bold),
                Paragraph(f"<font color='{'#dc2626' if proj_str in ['MISSING', '-'] else '#0f172a'}'>{proj_str}</font>", cell_normal),
                Paragraph(f"<font color='{'#dc2626' if room_str in ['MISSING', '-'] else '#0f172a'}'>{room_str}</font>", cell_normal),
                Paragraph(f"<font color='{'#dc2626' if job_str in ['MISSING', '-'] else '#0f172a'}'>{job_str}</font>", cell_normal),
                Paragraph(f"<font color='{'#dc2626' if mod_str in ['MISSING', '-'] else '#0f172a'}'>{mod_str}</font>", cell_normal),
                Paragraph(f"<font color='{'#dc2626' if date_str in ['MISSING', '-'] else '#0f172a'}'>{date_str}</font>", cell_normal),
                Paragraph(addr_str, cell_normal),
            ])
        t_tb = Table(tb_rows, colWidths=[65, 85, 85, 45, 40, 95, 125])
        t_tb.setStyle(TableStyle([
            ('BACKGROUND', (0,0), (-1,0), colors.HexColor('#334155')),
            ('TEXTCOLOR', (0,0), (-1,0), colors.white),
            ('VALIGN', (0,0), (-1,-1), 'TOP'),
            ('GRID', (0,0), (-1,-1), 0.5, colors.HexColor('#e2e8f0')),
            ('TOPPADDING', (0,0), (-1,-1), 4),
            ('BOTTOMPADDING', (0,0), (-1,-1), 4),
        ]))
        elements.append(t_tb)
        elements.append(Spacer(1, 14))

        # 5. Drawing Views & Callouts Inventory
        elements.append(Paragraph("<b>3. Drawing Views & Detail Callouts Inventory</b>", h2_style))
        view_rows = [
            [
                Paragraph("<b>Sheet</b>", cell_bold),
                Paragraph("<b>View ID</b>", cell_bold),
                Paragraph("<b>Drawing Title</b>", cell_bold),
                Paragraph("<b>Scale Annotation</b>", cell_bold),
                Paragraph("<b>Arch Ref Callout</b>", cell_bold),
                Paragraph("<b>Status</b>", cell_bold)
            ]
        ]
        has_views = False
        for p in report.pages:
            sheet_str = f"Page {p.page} ({p.sheet_number or 'N/A'})"
            for v in p.drawing_views:
                has_views = True
                scale_txt = v.scale or "MISSING"
                scale_color = '#dc2626' if not v.scale else '#0f172a'
                ref_txt = v.arch_ref or "None / Self-contained"
                status_txt = "<font color='#16a34a'><b>PASS</b></font>" if v.scale and v.drawing_id else "<font color='#d97706'><b>REVIEW</b></font>"
                
                view_rows.append([
                    Paragraph(sheet_str, cell_normal),
                    Paragraph(f"<b>[{v.drawing_id or '?'}]</b>", cell_bold),
                    Paragraph(v.drawing_title or "UNTITLED", cell_normal),
                    Paragraph(f"<font color='{scale_color}'>{scale_txt}</font>", cell_normal),
                    Paragraph(ref_txt, cell_normal),
                    Paragraph(status_txt, cell_normal),
                ])
        if not has_views:
            view_rows.append([
                Paragraph("All Sheets", cell_normal),
                Paragraph("-", cell_normal),
                Paragraph("No drawing views detected in package", cell_normal),
                Paragraph("-", cell_normal),
                Paragraph("-", cell_normal),
                Paragraph("<font color='#16a34a'><b>PASS</b></font>", cell_normal),
            ])
        t_views = Table(view_rows, colWidths=[65, 45, 170, 110, 100, 50])
        t_views.setStyle(TableStyle([
            ('BACKGROUND', (0,0), (-1,0), colors.HexColor('#334155')),
            ('TEXTCOLOR', (0,0), (-1,0), colors.white),
            ('VALIGN', (0,0), (-1,-1), 'TOP'),
            ('GRID', (0,0), (-1,-1), 0.5, colors.HexColor('#e2e8f0')),
            ('TOPPADDING', (0,0), (-1,-1), 4),
            ('BOTTOMPADDING', (0,0), (-1,-1), 4),
        ]))
        elements.append(t_views)
        elements.append(Spacer(1, 14))

        # 6. Detailed Test Conditions Checklist (R1 to R6)
        elements.append(Paragraph("<b>4. Complete Test Case Condition Audit (R1–R6)</b>", h2_style))
        cond_rows = [
            [
                Paragraph("<b>Result</b>", cell_bold),
                Paragraph("<b>Condition ID</b>", cell_bold),
                Paragraph("<b>Condition Name</b>", cell_bold),
                Paragraph("<b>Actual Value Found</b>", cell_bold),
                Paragraph("<b>Expected Requirement</b>", cell_bold),
            ]
        ]
        for c in report.all_conditions:
            res_style = cell_pass if c.result == "TRUE" else cell_fail if c.result == "FALSE" else cell_review
            cond_rows.append([
                Paragraph(f"<b>{c.result}</b>", res_style),
                Paragraph(f"<code>{c.condition_id}</code>", cell_normal),
                Paragraph(c.condition_name, cell_bold),
                Paragraph(c.actual or "—", cell_normal),
                Paragraph(c.expected or "—", cell_normal),
            ])
        t_cond = Table(cond_rows, colWidths=[50, 75, 145, 140, 130])
        t_cond.setStyle(TableStyle([
            ('BACKGROUND', (0,0), (-1,0), colors.HexColor('#0f172a')),
            ('TEXTCOLOR', (0,0), (-1,0), colors.white),
            ('VALIGN', (0,0), (-1,-1), 'TOP'),
            ('GRID', (0,0), (-1,-1), 0.5, colors.HexColor('#e2e8f0')),
            ('TOPPADDING', (0,0), (-1,-1), 3),
            ('BOTTOMPADDING', (0,0), (-1,-1), 3),
        ]))
        elements.append(t_cond)

        # Build document
        doc.build(elements)
        return buffer.getvalue()
