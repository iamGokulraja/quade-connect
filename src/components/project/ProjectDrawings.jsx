import { useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { AlertTriangle, ArrowRight, CheckCircle2, ChevronDown, ChevronUp, ExternalLink, FileText, FolderOpen, FolderPlus, Layers, RotateCcw, ShieldCheck, Sparkles, Upload } from "lucide-react";

import { supabase } from "../../lib/supabaseClient";
import { ROLE_BASE } from "../../lib/constants";
import { uploadWithProgress } from "../../lib/upload";
import { PREFLIGHT_ITEMS, PDF_MAX_MB, cleanName, detectPdfPageCount, isPdf, nextRevisionCode } from "../../lib/pdf";
import { REVISION_STATUS_LABEL, REVISION_STATUS_STYLE } from "../../lib/qcFormula";
import { personName, usePeople } from "../../hooks/queries";
import { useQcDrawings, useQcMutations, useQcPdfReviews, useQcPdfs, useQcRevisions } from "../../hooks/qc";
import { Empty, Field, Loading, Modal, btnGhost, btnPrimary, inputCls } from "../ui";
import RevisionTimeline from "../qc/RevisionTimeline";
import ProjectDeliveries from "./ProjectDeliveries";
import toast from "../../lib/toast";

const FILTERS = [
  { key: "all", label: "All" },
  { key: "rework", label: "Needs rework" },
  { key: "waiting", label: "Waiting for QC" },
  { key: "approved", label: "Approved" },
];
const REWORK = ["rework_requested"];
const WAITING = ["pending", "in_progress", "rework_submitted", "re_review", "reviewed"];

// Drawings & PDFs of ONE project, inside the project workspace: no project picker, drag-and-drop upload,
// automatic revision code / page count / owner / QC routing, a 4-tick self-check and an inline rework history.
export default function ProjectDrawings({ project, me, tasks = [], canUpload = true }) {
  const client = useQueryClient();
  const base = ROLE_BASE[me.role] || "";
  const { map: peopleMap = {} } = usePeople();
  const drawingsQ = useQcDrawings(project.id);
  const pdfsQ = useQcPdfs(project.id);
  const revsQ = useQcRevisions();
  const reviewsQ = useQcPdfReviews(project.id);
  const { createDrawing, createPdf, submitRevision } = useQcMutations();

  const drawings = useMemo(() => [...(drawingsQ.data || [])].sort((a, b) => a.name.localeCompare(b.name)), [drawingsQ.data]);
  const allPdfs = useMemo(() => pdfsQ.data || [], [pdfsQ.data]);
  const [folder, setFolder] = useState("all");
  const [filter, setFilter] = useState("all");
  const [openHist, setOpenHist] = useState(null);
  const [newFolder, setNewFolder] = useState(false);
  const [folderName, setFolderName] = useState("");
  const [sheet, setSheet] = useState(null); // { file, pdf? (revision of an existing PDF), drawingId }
  const [dragging, setDragging] = useState(false);
  const fileRef = useRef(null);

  const revsByPdf = useMemo(() => {
    const m = {};
    (revsQ.data || []).filter((r) => r.project_id === project.id).forEach((r) => { (m[r.pdf_id] ||= []).push(r); });
    return m;
  }, [revsQ.data, project.id]);
  const reviewByRev = useMemo(() => new Map((reviewsQ.data || []).map((r) => [r.revision_id, r])), [reviewsQ.data]);

  const counts = useMemo(() => ({
    all: allPdfs.length,
    rework: allPdfs.filter((p) => REWORK.includes(p.latest_status)).length,
    waiting: allPdfs.filter((p) => WAITING.includes(p.latest_status)).length,
    approved: allPdfs.filter((p) => p.latest_status === "approved").length,
  }), [allPdfs]);

  const pdfs = useMemo(() => allPdfs
    .filter((p) => folder === "all" || p.drawing_id === folder)
    .filter((p) => filter === "all" || (filter === "rework" ? REWORK : filter === "approved" ? ["approved"] : WAITING).includes(p.latest_status)),
  [allPdfs, folder, filter]);

  const folderCount = (id) => allPdfs.filter((p) => p.drawing_id === id).length;
  const folderRework = (id) => allPdfs.filter((p) => p.drawing_id === id && REWORK.includes(p.latest_status)).length;

  const addFolder = async (e) => {
    e?.preventDefault();
    const name = folderName.trim();
    if (!name) return;
    try {
      const d = await createDrawing.mutateAsync({ project_id: project.id, name, assigned_engineer_id: me.id, created_by: me.id });
      setFolder(d.id); setFolderName(""); setNewFolder(false);
      toast.success(`Folder "${name}" created.`);
    } catch (err) { toast.error(err.message); }
  };

  const pick = (files) => {
    const list = [...(files || [])];
    if (!list.length) return;
    const f = list.find(isPdf);
    if (!f) return toast.error("Please choose a PDF file.");
    if (f.size > PDF_MAX_MB * 1024 * 1024) return toast.error(`That PDF is larger than ${PDF_MAX_MB} MB.`);
    if (list.length > 1) toast.success("One PDF at a time: using the first PDF.");
    setSheet({ file: f, drawingId: folder !== "all" ? folder : drawings[0]?.id || null });
  };

  const refresh = () => {
    ["qc-pdfs", "qc-revisions", "qc-pdf-reviews", "qc-drawings", "tasks", "project-progress", "chat-conversations", "qc-notifications"].forEach((k) => client.invalidateQueries({ queryKey: [k] }));
  };

  const loading = drawingsQ.isLoading || pdfsQ.isLoading;
  const err = drawingsQ.error || pdfsQ.error;

  return (
    <div className="p-4 sm:p-5"
      onDragOver={(e) => { if (canUpload && e.dataTransfer?.types?.includes("Files")) { e.preventDefault(); setDragging(true); } }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setDragging(false); }}
      onDrop={(e) => { if (!canUpload) return; e.preventDefault(); setDragging(false); pick(e.dataTransfer.files); }}>
      {err && <p className="mb-3 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-200">Drawing data is unavailable. Please contact your administrator. ({err.message})</p>}

      {["team_lead", "project_manager", "admin"].includes(me.role) && <ProjectDeliveries projectId={project.id} me={me} drawings={drawings} allPdfs={allPdfs} />}

      {canUpload && (
        <div className={`mb-5 flex flex-col items-center gap-2 rounded-2xl border-2 border-dashed px-4 py-6 text-center transition ${dragging ? "border-blue-400 bg-blue-500/10" : "border-slate-700 bg-[#0D172A]"}`}>
          <Upload size={30} className={dragging ? "text-blue-300" : "text-slate-500"} />
          <p className="text-sm font-semibold text-white">Drop a PDF here to send it to QC</p>
          <p className="max-w-md text-xs text-slate-400">Pages, revision code (Rev-A1, Rev-A2…), owner and the project's QC Engineer are filled in for you.</p>
          <div className="mt-1 flex flex-wrap justify-center gap-2">
            <button className={btnPrimary} onClick={() => fileRef.current?.click()}><Upload size={15} /> Choose PDF</button>
          </div>
          <input ref={fileRef} type="file" accept="application/pdf,.pdf" hidden onChange={(e) => { pick(e.target.files); e.target.value = ""; }} />
        </div>
      )}

      {loading ? <Loading /> : (
        <div>
          <div className="mb-2 flex items-center justify-between">
            <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Folders</p>
            {canUpload && <button onClick={() => setNewFolder(true)} className="inline-flex items-center gap-1 text-xs font-semibold text-blue-400 hover:text-blue-300"><FolderPlus size={13} /> New folder</button>}
          </div>
          <div className="mb-5 grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
            <FolderCard active={folder === "all"} onClick={() => setFolder("all")} name="All drawings" total={allPdfs.length} approved={counts.approved} rework={counts.rework} all />
            {drawings.map((d) => (
              <FolderCard key={d.id} active={folder === d.id} onClick={() => setFolder(d.id)} name={d.name}
                total={folderCount(d.id)} approved={allPdfs.filter((p) => p.drawing_id === d.id && p.latest_status === "approved").length} rework={folderRework(d.id)} />
            ))}
          </div>
          {!drawings.length && <p className="mb-4 text-xs text-slate-500">No folders yet. {canUpload ? "Dropping a PDF creates one for you." : ""}</p>}

          <section>
            <div className="mb-3 flex flex-wrap gap-2" role="tablist" aria-label="Filter drawings">
              {FILTERS.map((f) => (
                <button key={f.key} role="tab" aria-selected={filter === f.key} onClick={() => setFilter(f.key)}
                  className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold transition ${filter === f.key
                    ? f.key === "rework" ? "border-red-500/50 bg-red-500/20 text-red-200" : "border-blue-500/50 bg-blue-500/20 text-blue-200"
                    : "border-slate-700 text-slate-400 hover:text-white"}`}>
                  {f.key === "rework" && <RotateCcw size={12} />}{f.label}
                  <span className="rounded-full bg-black/30 px-1.5 text-[10px]">{counts[f.key]}</span>
                </button>
              ))}
            </div>

            {pdfs.length === 0 ? (
              <Empty icon={FileText} title={filter === "rework" ? "Nothing needs rework" : "No PDFs here yet"}
                text={filter === "rework" ? "When QC asks for changes, the drawing shows up here with their comments." : canUpload ? "Drag a PDF into the box above to start." : "PDFs uploaded for this project appear here."} />
            ) : (
              <div className="space-y-3">
                {pdfs.map((p) => {
                  const revs = revsByPdf[p.id] || [];
                  const latest = revs[0];
                  const review = latest ? reviewByRev.get(latest.id) : null;
                  const needsRework = REWORK.includes(p.latest_status);
                  const fixReview = needsRework ? review : null;
                  const open = openHist === p.id;
                  const folderName_ = drawings.find((d) => d.id === p.drawing_id)?.name;
                  return (
                    <article key={p.id} className={`rounded-2xl border border-l-4 p-4 ${needsRework ? "border-red-500/40 border-l-red-500 bg-red-500/[0.06]" : p.latest_status === "approved" ? "border-slate-700/70 border-l-emerald-500 bg-[#111C32]" : "border-slate-700/70 border-l-amber-400 bg-[#111C32]"}`}>
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <FileText size={17} className="shrink-0 text-blue-400" />
                            <h3 className="truncate text-sm font-bold text-white">{p.file_name}</h3>
                            {p.latest_revision_code && <span className="rounded-md bg-blue-500/15 px-2 py-0.5 text-xs font-semibold text-blue-300">{p.latest_revision_code}</span>}
                            <span className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${REVISION_STATUS_STYLE[p.latest_status] || "border-slate-600 text-slate-300"}`}>{REVISION_STATUS_LABEL[p.latest_status] || p.latest_status || "Pending QC"}</span>
                          </div>
                          <p className="mt-1.5 text-xs text-slate-400">
                            {folderName_ && <>{folderName_} · </>}{latest?.page_count ?? "—"} pages · {revs.length} revision{revs.length === 1 ? "" : "s"}
                          </p>
                          <p className="mt-1 flex items-center gap-1.5 text-xs text-slate-300">
                            <span className="grid h-5 w-5 place-items-center rounded-full bg-blue-600/30 text-[10px] font-bold text-blue-200">{(personName(peopleMap, latest?.submitted_by || p.created_by) || "?").charAt(0).toUpperCase()}</span>
                            Uploaded by <strong className="font-semibold text-white">{personName(peopleMap, latest?.submitted_by || p.created_by)}</strong>
                            {(latest?.submitted_at || latest?.created_at) && <span className="text-slate-500">· {new Date(latest.submitted_at || latest.created_at).toLocaleDateString(undefined, { day: "numeric", month: "short" })}, {new Date(latest.submitted_at || latest.created_at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</span>}
                          </p>
                        </div>
                      </div>

                      {fixReview && (
                        <div className="mt-3 rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-sm">
                          <p className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-red-300"><AlertTriangle size={13} /> QC comments on {latest?.revision_code}</p>
                          <p className="mt-1 whitespace-pre-wrap text-slate-100">{fixReview.remarks || "QC asked for changes. Open the full review for the marked-up details."}</p>
                        </div>
                      )}

                      <div className="mt-3 flex flex-wrap items-center gap-2">
                        {canUpload && p.latest_status !== "approved" && (
                          <button onClick={() => setSheet({ pdf: p, drawingId: p.drawing_id, revisions: revs })}
                            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold ${needsRework ? "bg-red-600 text-white hover:bg-red-700" : "border border-slate-600 text-slate-200 hover:bg-slate-800"}`}>
                            <Upload size={14} /> Upload {nextRevisionCode(revs)}
                          </button>
                        )}
                        {p.latest_status === "approved" && <span className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/25 bg-emerald-500/10 px-3 py-1.5 text-xs font-medium text-emerald-200"><CheckCircle2 size={14} /> Approved · revisions closed</span>}
                        {latest?.storage_path && <OpenPdf path={latest.storage_path} label={`Original ${latest.revision_code || "PDF"}`} />}
                        {latest?.marked_up_storage_path && <OpenPdf path={latest.marked_up_storage_path} label="QC marked-up copy" marked />}
                        {latest && (
                          <Link to={`${base}/reviews?revision=${latest.id}`} className="inline-flex items-center gap-1 text-xs font-semibold text-blue-400 hover:text-blue-300">
                            Full QC feedback <ArrowRight size={12} />
                          </Link>
                        )}
                        {revs.length > 0 && (
                          <button onClick={() => setOpenHist(open ? null : p.id)} aria-expanded={open} className="ml-auto inline-flex items-center gap-1.5 rounded-lg border border-slate-700 px-2.5 py-1 text-xs font-semibold text-slate-300 hover:bg-slate-800 hover:text-white">
                            <RotateCcw size={12} /> Rework history · {revs.length} {open ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                          </button>
                        )}
                      </div>

                      {open && (
                        <div className="mt-3 border-t border-slate-700/60 pt-3">
                          <p className="mb-2.5 text-[11px] font-bold uppercase tracking-wider text-slate-500">Rework & version history · {p.file_name}</p>
                          <RevisionTimeline revisions={revs} reviewByRev={reviewByRev} peopleMap={peopleMap} />
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      )}

      {newFolder && (
        <Modal title="New drawing folder" subtitle={project.name} onClose={() => setNewFolder(false)}
          footer={<><button type="button" className={btnGhost} onClick={() => setNewFolder(false)}>Cancel</button><button type="submit" form="pw-folder" className={btnPrimary} disabled={createDrawing.isPending}>Create folder</button></>}>
          <form id="pw-folder" onSubmit={addFolder}>
            <Field label="Folder name"><input autoFocus className={inputCls} required placeholder="e.g. Kitchen, Elevations, Bedroom" value={folderName} onChange={(e) => setFolderName(e.target.value)} /></Field>
          </form>
        </Modal>
      )}

      {sheet && (
        <UploadSheet key={sheet.file?.name || sheet.pdf?.id} sheet={sheet} project={project} me={me} drawings={drawings} tasks={tasks} skipChecklist={["qc", "admin"].includes(me.role)}
          createDrawing={createDrawing} createPdf={createPdf} submitRevision={submitRevision}
          onClose={() => setSheet(null)} onDone={(drawingId) => { setSheet(null); if (drawingId && folder !== "all") setFolder(drawingId); refresh(); }} />
      )}
    </div>
  );
}

function FolderCard({ active, onClick, name, total, approved, rework, all }) {
  const pct = total ? Math.round((approved / total) * 100) : 0;
  return (
    <button onClick={onClick} aria-pressed={active}
      className={`group relative flex flex-col rounded-2xl border p-3.5 text-left transition ${active ? "border-blue-500/70 bg-blue-600/15 shadow-[0_0_0_1px_rgba(59,130,246,0.25)]" : "border-slate-700/70 bg-[#0D172A] hover:border-slate-500"}`}>
      <div className="flex items-start justify-between gap-2">
        <span className={`grid h-9 w-9 place-items-center rounded-xl ${active ? "bg-blue-600 text-white" : "bg-slate-800 text-amber-300"}`}>{all ? <Layers size={17} /> : <FolderOpen size={17} />}</span>
        {rework > 0 && <span title="Needs rework" className="rounded-full bg-red-500 px-2 py-0.5 text-[10px] font-bold text-white">{rework} rework</span>}
      </div>
      <p className="mt-3 truncate text-sm font-semibold text-white">{name}</p>
      <p className="text-xs text-slate-400">{total} PDF{total === 1 ? "" : "s"}{total ? ` · ${approved} approved` : ""}</p>
      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-slate-800"><div className="h-full rounded-full bg-emerald-500" style={{ width: `${pct}%` }} /></div>
    </button>
  );
}

function OpenPdf({ path, label = "Open PDF", marked = false }) {
  const [busy, setBusy] = useState(false);
  const open = async () => {
    setBusy(true);
    const { data, error } = await supabase.storage.from("qc-pdfs").createSignedUrl(path, 300);
    setBusy(false);
    if (error || !data?.signedUrl) return toast.error(error?.message || "Could not open the PDF.");
    window.open(data.signedUrl, "_blank", "noopener");
  };
  return <button onClick={open} disabled={busy} className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition disabled:opacity-50 ${marked ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-200 hover:bg-emerald-500/20" : "border-slate-700 bg-slate-900/50 text-slate-200 hover:border-blue-500/40 hover:text-white"}`}><ExternalLink size={13} /> {busy ? "Opening…" : label}</button>;
}

// One small sheet for both "new PDF" and "next revision". Everything is detected; the person only ticks the self-check.
function UploadSheet({ sheet, project, me, drawings, tasks, skipChecklist, createDrawing, createPdf, submitRevision, onClose, onDone }) {
  const revision = !!sheet.pdf;
  const [file, setFile] = useState(sheet.file || null);
  const [pages, setPages] = useState("1");
  const [drawingId, setDrawingId] = useState(sheet.drawingId || "");
  const [newName, setNewName] = useState("");
  const [taskId, setTaskId] = useState("");
  const [notes, setNotes] = useState("");
  const [ticks, setTicks] = useState({});
  const [pct, setPct] = useState(0);
  const [busy, setBusy] = useState(false);
  const [detected, setDetected] = useState(false);
  const code = revision ? nextRevisionCode(sheet.revisions) : "Rev-A1";
  const approvedRevision = revision && sheet.pdf.latest_status === "approved";

  // detect the page count as soon as the file is known
  useEffect(() => {
    if (!file) return;
    let live = true;
    detectPdfPageCount(file).then((n) => { if (live) { setPages(String(n)); setDetected(true); } });
    return () => { live = false; };
  }, [file]);

  const myTasks = tasks.filter((t) => !t.parent_task_id && t.status !== "completed" && (t.assigned_to === me.id || t.created_by === me.id || me.role !== "employee"));
  const ticked = skipChecklist || PREFLIGHT_ITEMS.every((i) => ticks[i.id]);
  const needsFolder = !revision && !drawingId && !drawings.length;

  const submit = async (e) => {
    e.preventDefault();
    if (approvedRevision) return toast.error("This PDF is approved. Start a new PDF if another drawing is needed.");
    if (!file || !ticked) return;
    const n = Number(pages);
    if (!Number.isInteger(n) || n < 1) return toast.error("Pages must be a whole number, 1 or more.");
    setBusy(true);
    try {
      let dId = revision ? sheet.pdf.drawing_id : drawingId;
      if (!revision && !dId) {
        const d = await createDrawing.mutateAsync({ project_id: project.id, name: newName.trim() || "General", assigned_engineer_id: me.id, created_by: me.id });
        dId = d.id;
      }
      const path = `${project.id}/${dId}/${Date.now()}_${cleanName(file.name)}`;
      await uploadWithProgress("qc-pdfs", path, file, (f) => setPct(Math.round(f * 100)));
      let pdfId = sheet.pdf?.id;
      if (!revision) {
        const pdf = await createPdf.mutateAsync({
          project_id: project.id, drawing_id: dId, file_name: file.name, assigned_engineer_id: me.id, created_by: me.id, task_id: taskId || null,
        });
        pdfId = pdf.id;
      }
      await submitRevision.mutateAsync({
        pdf_id: pdfId, revision_code: code, page_count: n, storage_path: path, file_size: file.size,
        rework_notes: notes.trim() || null, assigned_engineer_id: sheet.pdf?.assigned_engineer_id || me.id,
      });
      toast.success(`${code} sent to QC.`);
      onDone(dId);
    } catch (err) {
      toast.error(err.message || "Upload failed.");
      setBusy(false); setPct(0);
    }
  };

  return (
    <Modal title={revision ? `Upload ${code}` : "Send PDF to QC"} subtitle={revision ? sheet.pdf.file_name : project.name} onClose={busy ? () => {} : onClose}
      footer={<><button type="button" className={btnGhost} onClick={onClose} disabled={busy}>Cancel</button>
        <button type="submit" form="pw-upload" className={btnPrimary} disabled={busy || approvedRevision || !file || !ticked}>{busy ? (pct > 0 && pct < 100 ? `Uploading ${pct}%…` : "Sending…") : `Send ${code} to QC`}</button></>}>
      <form id="pw-upload" onSubmit={submit} className="space-y-4">
        <div className="rounded-xl border border-slate-700 bg-[#0D172A] p-3 text-sm">
          {file ? (
            <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-slate-200"><FileText size={15} className="text-blue-400" /><strong>{file.name}</strong>
              <span className="text-xs text-slate-400">{(file.size / 1048576).toFixed(1)} MB</span></p>
          ) : (
            <Field label="Choose the corrected PDF"><input type="file" accept="application/pdf,.pdf" className={inputCls} onChange={(e) => { const f = e.target.files?.[0]; if (f && isPdf(f)) setFile(f); else if (f) toast.error("Please choose a PDF file."); }} /></Field>
          )}
        </div>

        <div className="grid grid-cols-3 gap-3">
          <Field label="Revision"><input className={`${inputCls} cursor-not-allowed opacity-70`} value={code} readOnly /></Field>
          <Field label={detected ? "Pages (auto)" : "Pages"}><input type="number" min="1" step="1" className={inputCls} value={pages} onChange={(e) => setPages(e.target.value)} required /></Field>
          <Field label="Owner"><input className={`${inputCls} cursor-not-allowed opacity-70`} value="You" readOnly /></Field>
        </div>

        {!revision && drawings.length > 0 && (
          <Field label="Drawing folder">
            <select className={inputCls} value={drawingId} onChange={(e) => setDrawingId(e.target.value)} required>
              <option value="" disabled>Choose a folder</option>
              {drawings.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
          </Field>
        )}
        {needsFolder && <Field label="Folder name"><input className={inputCls} placeholder="General" value={newName} onChange={(e) => setNewName(e.target.value)} /></Field>}

        {!revision && myTasks.length > 0 && (
          <Field label="Which task does this deliver? (optional)">
            <select className={inputCls} value={taskId} onChange={(e) => setTaskId(e.target.value)}>
              <option value="">Not linked</option>
              {myTasks.map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}
            </select>
            <p className="mt-1 text-[11px] text-slate-500">Linked tasks move to Blocked on rework and to Done when QC approves.</p>
          </Field>
        )}
        {revision && <Field label="What did you fix? (optional)"><textarea className={inputCls} rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>}

        {!skipChecklist && (
          <fieldset className="space-y-2 rounded-xl border border-amber-500/30 bg-amber-500/5 p-3.5">
            <legend className="flex items-center gap-1.5 px-1 text-xs font-bold uppercase tracking-wider text-amber-300"><ShieldCheck size={14} /> Quick self-check</legend>
            {PREFLIGHT_ITEMS.map((i) => (
              <label key={i.id} className="flex cursor-pointer items-start gap-2 text-xs text-slate-200">
                <input type="checkbox" className="mt-0.5 accent-emerald-500" checked={!!ticks[i.id]} onChange={(e) => setTicks((t) => ({ ...t, [i.id]: e.target.checked }))} />
                <span>{i.text}</span>
              </label>
            ))}
          </fieldset>
        )}
        <p className="flex items-start gap-2 rounded-xl border border-blue-500/25 bg-blue-500/10 p-3 text-xs text-blue-200"><Sparkles size={14} className="mt-0.5 shrink-0 text-blue-400" />
          <span>It goes straight to the project's QC Engineer and a one-line update is posted in the Project Discussion.</span></p>
        {!ticked && !skipChecklist && <p className="flex items-center gap-1 text-[11px] text-slate-500"><CheckCircle2 size={12} /> Tick all four to send.</p>}
      </form>
    </Modal>
  );
}
