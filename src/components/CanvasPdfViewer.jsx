import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, ExternalLink, FileText, RotateCcw, ZoomIn, ZoomOut } from "lucide-react";

const PDFJS_CDN = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js";
const PDFJS_WORKER_CDN = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";

function loadPdfJs() {
  if (typeof window === "undefined") return Promise.reject(new Error("No window"));
  if (window.pdfjsLib) return Promise.resolve(window.pdfjsLib);
  return new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[src="${PDFJS_CDN}"]`);
    if (existing) {
      existing.addEventListener("load", () => resolve(window.pdfjsLib));
      existing.addEventListener("error", () => reject(new Error("pdf.js failed to load")));
      return;
    }
    const script = document.createElement("script");
    script.src = PDFJS_CDN;
    script.async = true;
    script.onload = () => {
      if (window.pdfjsLib) {
        window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_CDN;
        resolve(window.pdfjsLib);
      } else {
        reject(new Error("pdfjsLib unavailable"));
      }
    };
    script.onerror = () => reject(new Error("Could not load pdf.js"));
    document.head.appendChild(script);
  });
}

export default function CanvasPdfViewer({ url, fileName = "Document.pdf", mimeType = "application/pdf", heightClass = "h-[70vh]" }) {
  const canvasRef = useRef(null);
  const [zoom, setZoom] = useState(100);
  const [pageNumber, setPageNumber] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [pdfDoc, setPdfDoc] = useState(null);
  const [loading, setLoading] = useState(false);
  const [fallbackIframe, setFallbackIframe] = useState(false);

  const isImage = /^image\//i.test(mimeType) || /\.(png|jpe?g|webp|gif)$/i.test(fileName);
  const isPdf = !isImage && (mimeType.includes("pdf") || /\.pdf$/i.test(fileName));

  useEffect(() => {
    if (!url || !isPdf) {
      setPdfDoc(null);
      setFallbackIframe(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setFallbackIframe(false);
    setPageNumber(1);

    (async () => {
      try {
        const [pdfjsLib, res] = await Promise.all([loadPdfJs(), fetch(url)]);
        if (!res.ok) throw new Error("Fetch failed");
        const buffer = await res.arrayBuffer();
        if (cancelled) return;
        const doc = await pdfjsLib.getDocument({ data: buffer }).promise;
        if (cancelled) return;
        setPdfDoc(doc);
        setTotalPages(doc.numPages || 1);
      } catch {
        if (!cancelled) setFallbackIframe(true);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [url, isPdf]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !pdfDoc) return;
    let cancelled = false;
    const scale = 1.3 * (zoom / 100);
    pdfDoc
      .getPage(pageNumber)
      .then((page) => {
        if (cancelled) return;
        const viewport = page.getViewport({ scale });
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        return page.render({ canvasContext: ctx, viewport }).promise;
      })
      .catch(() => {
        if (!cancelled) setFallbackIframe(true);
      });
    return () => {
      cancelled = true;
    };
  }, [pdfDoc, pageNumber, zoom]);

  return (
    <div className={`flex flex-col overflow-hidden rounded-xl border border-slate-700/80 bg-[#0B1120] ${heightClass}`}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-[#111C32] px-4 py-2.5 text-xs">
        <div className="flex min-w-0 items-center gap-2">
          <FileText size={15} className="shrink-0 text-blue-400" />
          <span className="truncate font-semibold text-white">{fileName}</span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {!fallbackIframe && (
            <>
              <button type="button" onClick={() => setZoom((z) => Math.max(50, z - 20))} className="rounded-lg border border-slate-700 bg-[#0D172A] p-1.5 text-slate-300 hover:text-white" title="Zoom out">
                <ZoomOut size={14} />
              </button>
              <span className="min-w-[42px] text-center font-mono text-slate-200">{zoom}%</span>
              <button type="button" onClick={() => setZoom((z) => Math.min(220, z + 20))} className="rounded-lg border border-slate-700 bg-[#0D172A] p-1.5 text-slate-300 hover:text-white" title="Zoom in">
                <ZoomIn size={14} />
              </button>
              <button type="button" onClick={() => setZoom(100)} className="rounded-lg border border-slate-700 bg-[#0D172A] p-1.5 text-slate-300 hover:text-white" title="Reset zoom">
                <RotateCcw size={14} />
              </button>
            </>
          )}

          {isPdf && !fallbackIframe && totalPages > 1 && (
            <>
              <span className="mx-1 h-4 w-px bg-slate-700" />
              <button type="button" disabled={pageNumber <= 1} onClick={() => setPageNumber((p) => Math.max(1, p - 1))} className="rounded-lg border border-slate-700 bg-[#0D172A] p-1.5 text-slate-300 hover:text-white disabled:opacity-40">
                <ChevronLeft size={14} />
              </button>
              <span className="font-mono text-slate-300">Page {pageNumber}/{totalPages}</span>
              <button type="button" disabled={pageNumber >= totalPages} onClick={() => setPageNumber((p) => Math.min(totalPages, p + 1))} className="rounded-lg border border-slate-700 bg-[#0D172A] p-1.5 text-slate-300 hover:text-white disabled:opacity-40">
                <ChevronRight size={14} />
              </button>
            </>
          )}

          {url && (
            <a href={url} target="_blank" rel="noreferrer" className="ml-1 inline-flex items-center gap-1 rounded-lg bg-blue-600 px-2.5 py-1.5 font-semibold text-white hover:bg-blue-500">
              <ExternalLink size={12} /> Open
            </a>
          )}
        </div>
      </div>

      <div className="flex flex-1 items-center justify-center overflow-auto bg-[#070B14] p-4">
        {!url ? (
          <p className="text-sm text-slate-400">No file selected.</p>
        ) : loading ? (
          <p className="text-sm text-slate-400">Rendering preview…</p>
        ) : isImage ? (
          <img src={url} alt={fileName} style={{ transform: `scale(${zoom / 100})`, transformOrigin: "center" }} className="max-h-full max-w-full rounded-lg object-contain shadow-xl transition-transform" />
        ) : fallbackIframe ? (
          <iframe src={url} title={fileName} className="h-full w-full rounded-lg border border-slate-800 bg-white" />
        ) : (
          <canvas ref={canvasRef} className="rounded-lg bg-white shadow-2xl" />
        )}
      </div>
    </div>
  );
}
