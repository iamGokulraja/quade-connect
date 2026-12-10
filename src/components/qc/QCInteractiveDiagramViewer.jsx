import { useEffect, useState } from "react";
import { Layers, Loader2, Maximize2, Minimize2, RotateCcw, ZoomIn, ZoomOut } from "lucide-react";
import { fetchQcPageImageUrl } from "../../lib/qcAutomationApi";

export const RULE_COLORS = {
  ALL: { hex: "#6366f1", bg: "bg-indigo-500/15", border: "border-indigo-500/40", text: "text-indigo-300", label: "All Overlays" },
  R1: { hex: "#38bdf8", bg: "bg-sky-500/15", border: "border-sky-500/40", text: "text-sky-300", label: "R1 Title Block" },
  R2: { hex: "#a855f7", bg: "bg-purple-500/15", border: "border-purple-500/40", text: "text-purple-300", label: "R2 Cross-Sheet" },
  R3: { hex: "#06b6d4", bg: "bg-cyan-500/15", border: "border-cyan-500/40", text: "text-cyan-300", label: "R3 Sheet Seq" },
  R4: { hex: "#10b981", bg: "bg-emerald-500/15", border: "border-emerald-500/40", text: "text-emerald-300", label: "R4 View IDs" },
  R5: { hex: "#f59e0b", bg: "bg-amber-500/15", border: "border-amber-500/40", text: "text-amber-300", label: "R5 Scales" },
  R6: { hex: "#0ea5e9", bg: "bg-sky-500/15", border: "border-sky-500/40", text: "text-sky-300", label: "R6 Arch Refs" },
  B1: { hex: "#ec4899", bg: "bg-pink-500/15", border: "border-pink-500/40", text: "text-pink-300", label: "B1 Material/HW" },
};

export default function QCInteractiveDiagramViewer({
  reportId,
  fileName,
  pages = [],
  selectedPage,
  onSelectPage,
  activeRule,
  onSelectRule,
  focusedBbox,
}) {
  const [pageImgUrl, setPageImgUrl] = useState(null);
  const [loadingPageImg, setLoadingPageImg] = useState(false);
  const [zoom, setZoom] = useState(100);
  const [showOverlays, setShowOverlays] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [tooltip, setTooltip] = useState(null);

  const currentPage = pages.find((p) => p.page === selectedPage) || pages[0] || null;
  const pageWidth = currentPage?.width || 1224;
  const pageHeight = currentPage?.height || 792;

  useEffect(() => {
    if (!reportId) return undefined;
    let cancelled = false;
    let activeUrl = null;
    setLoadingPageImg(true);
    setPageImgUrl(null);

    fetchQcPageImageUrl(reportId, selectedPage, 150)
      .then((url) => {
        if (cancelled) {
          URL.revokeObjectURL(url);
          return;
        }
        activeUrl = url;
        setPageImgUrl(url);
      })
      .catch(() => {
        if (!cancelled) setPageImgUrl(null);
      })
      .finally(() => {
        if (!cancelled) setLoadingPageImg(false);
      });

    return () => {
      cancelled = true;
      if (activeUrl) URL.revokeObjectURL(activeUrl);
    };
  }, [reportId, selectedPage]);

  useEffect(() => {
    if (!isFullscreen) return undefined;
    const onKey = (e) => {
      if (e.key === "Escape") setIsFullscreen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isFullscreen]);

  const toRect = (bbox) => {
    const [x0, y0, x1, y1] = bbox;
    return { x: x0, y: y0, width: Math.max(8, x1 - x0), height: Math.max(8, y1 - y0) };
  };
  const isRuleActive = (rule) => activeRule === "ALL" || activeRule === rule;

  const tb = currentPage?.title_block;
  const tbFields = tb
    ? [
        { label: "Project Name", field: tb.project_name, color: "#38bdf8" },
        { label: "Room Name", field: tb.room_name, color: "#a855f7" },
        { label: "Job Number", field: tb.job_number, color: "#3b82f6" },
        { label: "Module Number", field: tb.module_number, color: "#ec4899" },
        { label: "Street / Address", field: tb.site_address, color: "#10b981" },
        { label: "Issue Date", field: tb.issue_date, color: "#f59e0b" },
        { label: "Sheet Number", field: tb.sheet_number, color: "#06b6d4" },
      ].filter((f) => f.field && f.field.bbox)
    : [];

  const b1Boxes = (currentPage?.checks || [])
    .filter((c) => c.rule_id === "B1")
    .flatMap((c) => c.conditions || [])
    .filter((cond) => cond.bbox);

  return (
    <div
      className={
        isFullscreen
          ? "fixed inset-0 z-50 flex flex-col bg-[#070B14]"
          : "flex flex-col overflow-hidden rounded-2xl border border-slate-700/70 bg-[#111C32]"
      }
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-700/70 bg-[#0D172A] px-4 py-2.5 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <span className="max-w-[200px] truncate font-semibold text-white" title={fileName}>
            Sheet: <span className="font-mono text-sky-300">{currentPage?.sheet_number || `P${selectedPage}`}</span>
          </span>
          <div className="h-4 w-px bg-slate-700" />
          <div className="flex flex-wrap items-center gap-1">
            {pages.map((p) => {
              const hasFail = (p.checks || []).some((c) => c.status === "FAIL");
              const active = selectedPage === p.page;
              return (
                <button
                  key={p.page}
                  type="button"
                  onClick={() => onSelectPage(p.page)}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-2 py-1 font-mono text-[11px] transition ${
                    active ? "bg-blue-600 font-semibold text-white" : "border border-slate-700 bg-[#111C32] text-slate-300 hover:text-white"
                  }`}
                >
                  <span>{p.sheet_number || `P${p.page}`}</span>
                  {hasFail && <span className="h-1.5 w-1.5 rounded-full bg-red-400" />}
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {["ALL", "R1", "R2", "R3", "R4", "R5", "R6", "B1"].map((r) => {
            const meta = RULE_COLORS[r];
            const active = activeRule === r;
            return (
              <button
                key={r}
                type="button"
                onClick={() => onSelectRule(r)}
                className={`rounded-lg border px-2 py-1 font-mono text-[11px] font-semibold transition ${
                  active ? `${meta.bg} ${meta.border} ${meta.text}` : "border-slate-700 bg-[#111C32] text-slate-400 hover:text-white"
                }`}
              >
                {r}
              </button>
            );
          })}

          <div className="mx-1 h-4 w-px bg-slate-700" />

          <button
            type="button"
            onClick={() => setShowOverlays((v) => !v)}
            className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium ${
              showOverlays ? "border-sky-500/40 bg-sky-500/15 text-sky-300" : "border-slate-700 bg-[#111C32] text-slate-400"
            }`}
          >
            <Layers size={13} />
            <span>{showOverlays ? "Overlays On" : "Overlays Off"}</span>
          </button>

          <button type="button" onClick={() => setZoom((z) => Math.max(50, z - 20))} className="rounded-lg border border-slate-700 bg-[#111C32] p-1.5 text-slate-300 hover:text-white" title="Zoom out">
            <ZoomOut size={13} />
          </button>
          <span className="min-w-[40px] text-center font-mono text-[11px] text-white">{zoom}%</span>
          <button type="button" onClick={() => setZoom((z) => Math.min(220, z + 20))} className="rounded-lg border border-slate-700 bg-[#111C32] p-1.5 text-slate-300 hover:text-white" title="Zoom in">
            <ZoomIn size={13} />
          </button>
          <button type="button" onClick={() => setZoom(100)} className="rounded-lg border border-slate-700 bg-[#111C32] p-1.5 text-slate-300 hover:text-white" title="Reset zoom">
            <RotateCcw size={13} />
          </button>
          <button type="button" onClick={() => setIsFullscreen((f) => !f)} className="rounded-lg border border-slate-700 bg-[#111C32] p-1.5 text-slate-300 hover:text-white" title="Toggle fullscreen">
            {isFullscreen ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
          </button>
        </div>
      </div>

      <div className={`relative flex-1 overflow-auto bg-[#070B14] p-4 ${isFullscreen ? "" : "min-h-[480px] max-h-[70vh]"}`}>
        {loadingPageImg ? (
          <div className="flex h-[420px] items-center justify-center gap-2 text-xs text-slate-400">
            <Loader2 size={16} className="animate-spin text-blue-400" />
            <span>Rendering PDF sheet {selectedPage}…</span>
          </div>
        ) : !pageImgUrl ? (
          <div className="flex h-[420px] items-center justify-center text-xs text-slate-400">
            Could not render preview image for sheet {selectedPage}.
          </div>
        ) : (
          <div className="relative mx-auto inline-block shadow-2xl" style={{ width: `${zoom}%`, minWidth: "560px" }}>
            <img src={pageImgUrl} alt={`${fileName} page ${selectedPage}`} className="block h-auto w-full select-none rounded bg-white" />
            {showOverlays && (
              <svg
                viewBox={`0 0 ${pageWidth} ${pageHeight}`}
                className="pointer-events-auto absolute inset-0 h-full w-full"
                onMouseLeave={() => setTooltip(null)}
              >
                {isRuleActive("R1") &&
                  tbFields.map((item, idx) => {
                    const r = toRect(item.field.bbox);
                    return (
                      <rect
                        key={`tb-${idx}`}
                        x={r.x}
                        y={r.y}
                        width={r.width}
                        height={r.height}
                        fill={`${item.color}22`}
                        stroke={item.color}
                        strokeWidth={2}
                        rx={3}
                        onMouseMove={(e) => setTooltip({ x: e.clientX, y: e.clientY, title: item.label, subtitle: String(item.field.value || "") })}
                      />
                    );
                  })}

                {(isRuleActive("R4") || isRuleActive("R5") || isRuleActive("R6")) &&
                  (currentPage?.drawing_views || []).map((v, idx) => {
                    if (!v.bbox) return null;
                    const r = toRect(v.bbox);
                    const color = v.scale ? "#10b981" : "#f59e0b";
                    return (
                      <rect
                        key={`vw-${idx}`}
                        x={r.x}
                        y={r.y}
                        width={r.width}
                        height={r.height}
                        fill={`${color}18`}
                        stroke={color}
                        strokeWidth={2}
                        strokeDasharray="6 3"
                        rx={3}
                        onMouseMove={(e) => setTooltip({ x: e.clientX, y: e.clientY, title: v.view_id || "Drawing View", subtitle: `Scale: ${v.scale || "Missing"} · Ref: ${v.arch_ref || "None"}` })}
                      />
                    );
                  })}

                {isRuleActive("B1") &&
                  b1Boxes.map((cond, idx) => {
                    const r = toRect(cond.bbox);
                    const color = cond.result === "FALSE" ? "#ef4444" : "#ec4899";
                    return (
                      <rect
                        key={`b1-${idx}`}
                        x={r.x}
                        y={r.y}
                        width={r.width}
                        height={r.height}
                        fill={`${color}20`}
                        stroke={color}
                        strokeWidth={2}
                        rx={3}
                        onMouseMove={(e) => setTooltip({ x: e.clientX, y: e.clientY, title: cond.condition_name, subtitle: cond.message })}
                      />
                    );
                  })}

                {focusedBbox && (() => {
                  const r = toRect(focusedBbox);
                  return (
                    <rect
                      x={r.x - 4}
                      y={r.y - 4}
                      width={r.width + 8}
                      height={r.height + 8}
                      fill="#facc1525"
                      stroke="#facc15"
                      strokeWidth={3.5}
                      rx={4}
                    />
                  );
                })()}
              </svg>
            )}
          </div>
        )}

        {tooltip && (
          <div
            className="pointer-events-none fixed z-[80] max-w-xs rounded-lg border border-slate-600 bg-[#0D172A] px-3 py-2 text-xs shadow-2xl"
            style={{ left: tooltip.x + 14, top: tooltip.y + 14 }}
          >
            <p className="font-semibold text-white">{tooltip.title}</p>
            <p className="mt-0.5 text-[11px] text-slate-300">{tooltip.subtitle}</p>
          </div>
        )}
      </div>
    </div>
  );
}
