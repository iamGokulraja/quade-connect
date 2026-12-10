import { useEffect, useMemo, useState } from "react";
import { useLocation } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, ArrowRight, CalendarDays, Check, CheckCircle2, Clock3, FileText, FolderKanban, Paperclip, Pencil, Plus, Search, Send, Trash2, UserRound, X } from "lucide-react";

import { supabase } from "../../lib/supabaseClient";
import { fmtDate } from "../../lib/utils";
import { useMe } from "../../hooks/queries";
import { dueText, daysUntil, overviewById, useClientOverview, useClientRequests } from "../../hooks/client";
import { Badge, ErrorBox, Field, Loading, Modal, Page, Priority, btnGhost, btnPrimary, inputCls } from "../../components/ui";
import ProjectDeliveries from "../../components/project/ProjectDeliveries";
import ClientRequestFiles from "../../components/client/ClientRequestFiles";
import { CLIENT_PROJECT_FILE_MAX_BYTES, uploadClientProjectFiles } from "../../lib/clientProjectFiles";
import toast from "../../lib/toast";

const EMPTY = { name: "", description: "", priority: "medium", start_date: "", due_date: "" };
const PROJECT_FILE_SLOTS = [
  { id: "architecture", label: "1. Architecture PDF", description: "Master plans and elevations for project review", accept: ".pdf,application/pdf", mandatory: true },
  { id: "cad", label: "2. CAD File", description: "AutoCAD drawings or fabrication cut sheets", accept: ".dwg,.dxf,.cad,.pdf", mandatory: false },
  { id: "pmwb", label: "3. PMWB Excel", description: "Project workbook and room or block schedule", accept: ".xlsx,.xls,.csv", mandatory: true },
  { id: "cta", label: "4. CTA PDF", description: "Contract technical attachment or compliance sheet", accept: ".pdf,application/pdf", mandatory: true },
];

// Client dashboard: your projects at a glance, with create / edit / delete.
export default function Projects({ startNew = false }) {
  const location = useLocation();
  const focusRequestId = location.state?.focusRequestId;
  const { data: me } = useMe();
  const requestsQ = useClientRequests();
  const projects = requestsQ.data || [];
  const loading = requestsQ.isLoading;
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [modal, setModal] = useState(null); // null | "new" | project being edited
  const [form, setForm] = useState(EMPTY);
  const [submissionStep, setSubmissionStep] = useState(1);
  const [selectedFiles, setSelectedFiles] = useState({});
  const [filter, setFilter] = useState("all");
  const [search, setSearch] = useState("");

  const overviewQ = useClientOverview();
  const live = useMemo(() => overviewById(overviewQ.data), [overviewQ.data]);
  const projectIds = useMemo(() => [...new Set((overviewQ.data || []).map((row) => row.project_id).filter(Boolean))], [overviewQ.data]);
  const deliveriesQ = useQuery({
    queryKey: ["client-project-workflow", projectIds],
    enabled: projectIds.length > 0,
    refetchInterval: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.from("project_deliveries").select("project_id,status,updated_at").in("project_id", projectIds);
      if (error) throw error;
      return data || [];
    },
  });
  const deliveriesByProject = useMemo(() => (deliveriesQ.data || []).reduce((grouped, delivery) => {
    (grouped[delivery.project_id] ||= []).push(delivery);
    return grouped;
  }, {}), [deliveriesQ.data]);
  const load = () => requestsQ.refetch();

  useEffect(() => {
    if (!focusRequestId || loading) return;
    const card = document.getElementById(`client-project-${focusRequestId}`);
    if (!card) return;
    card.scrollIntoView({ behavior: "smooth", block: "center" });
    card.focus({ preventScroll: true });
  }, [focusRequestId, loading, requestsQ.data]);

  const stats = useMemo(() => {
    const open = projects.filter((p) => p.status !== "rejected");
    return {
      total: projects.length,
      waiting: projects.filter((p) => p.status === "submitted").length,
      active: projects.filter((p) => p.status && !["submitted", "rejected", "completed"].includes(p.status)).length,
      soon: open.filter((p) => { const n = daysUntil(p.due_date); return n !== null && n >= 0 && n <= 14; }).length,
    };
  }, [projects]);

  const statuses = [...new Set(projects.map((p) => p.status).filter(Boolean))];
  const shown = projects.filter((p) => (filter === "all" || p.status === filter) && (!search.trim() || p.name.toLowerCase().includes(search.trim().toLowerCase())));
  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));

  const openNew = () => { setForm(EMPTY); setError(""); setSubmissionStep(1); setSelectedFiles({}); setModal("new"); };
  useEffect(() => { if (startNew) openNew(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const openEdit = (p) => {
    setForm({ name: p.name || "", description: p.description || "", priority: p.priority || "medium", start_date: p.start_date || "", due_date: p.due_date || "" });
    setError(""); setModal(p);
  };

  const save = async () => {
    setError("");
    if (!form.name.trim()) return setError("Please enter a project name.");
    if (form.start_date && form.due_date && form.due_date < form.start_date) return setError("Due date cannot be before the start date.");
    setSaving(true);
    try {
      const { data: { user }, error: authError } = await supabase.auth.getUser();
      if (authError || !user) throw new Error("Please log in again.");
      const values = { name: form.name.trim(), description: form.description.trim(), priority: form.priority, start_date: form.start_date || null, due_date: form.due_date || null };
      if (modal === "new") {
        const { data: created, error: createError } = await supabase.from("client_project_requests")
          .insert({ ...values, status: "submitted", created_by: user.id }).select("id").single();
        if (createError) throw createError;
        let fileUploadError = null;
        const attachments = Object.values(selectedFiles).filter(Boolean);
        if (attachments.length) {
          try { await uploadClientProjectFiles(created.id, user.id, attachments); }
          catch (uploadError) { fileUploadError = uploadError; }
        }
        setModal(null);
        setForm(EMPTY);
        setSelectedFiles({});
        setSubmissionStep(1);
        await load();
        toast.success("Project request submitted for review.");
        if (fileUploadError) {
          const uploaded = fileUploadError.uploadedCount || 0;
          toast.error(`Request was submitted, but ${uploaded ? `${uploaded} file(s) uploaded; ` : ""}some files could not be uploaded. Add the remaining files from My Projects.`);
        }
        return;
      }
      const { error: updateError } = await supabase.from("client_project_requests").update(values).eq("id", modal.id);
      if (updateError) throw updateError;
      setModal(null);
      await load();
      toast.success("Project request updated.");
    } catch (saveError) {
      setError(saveError.message || "Could not save this project request.");
    } finally {
      setSaving(false);
    }
  };

  const continueToReview = () => {
    setError("");
    if (!form.name.trim()) return setError("Please enter a project name.");
    if (form.start_date && form.due_date && form.due_date < form.start_date) return setError("Due date cannot be before the start date.");
    setSubmissionStep(2);
  };

  const addSlotFile = (slot, file) => {
    if (!file) return;
    if (file.size > CLIENT_PROJECT_FILE_MAX_BYTES) return setError(`${file.name} is larger than the 25 MB limit.`);
    const extension = file.name.split(".").pop()?.toLowerCase();
    const allowed = slot.accept.split(",").map((type) => type.replace(/^./, "").toLowerCase()).filter((type) => !type.includes("/"));
    if (!allowed.includes(extension)) return setError(`${file.name} is not a supported file for ${slot.label}.`);
    setError("");
    setSelectedFiles((current) => ({ ...current, [slot.id]: file }));
  };

  const hasRequiredFiles = PROJECT_FILE_SLOTS.filter((slot) => slot.mandatory).every((slot) => selectedFiles[slot.id]);
  const selectedFileCount = Object.values(selectedFiles).filter(Boolean).length;

  const remove = async (p) => {
    if (!window.confirm(`Delete "${p.name}"? If it was accepted, its boards, tasks and team assignments are deleted too.`)) return;
    const { data: attachedFiles, error: filesError } = await supabase.from("client_project_request_files").select("storage_path").eq("request_id", p.id);
    const uploadsNotInstalled = ["42P01", "PGRST205"].includes(filesError?.code);
    if (filesError && !uploadsNotInstalled) return setError(filesError.message);
    if (attachedFiles?.length) {
      const { error: storageError } = await supabase.storage.from("client-project-files").remove(attachedFiles.map((file) => file.storage_path));
      if (storageError) return setError(`Could not remove this project's uploaded files: ${storageError.message}`);
      const { error: metadataError } = await supabase.from("client_project_request_files").delete().eq("request_id", p.id);
      if (metadataError) return setError(`Uploaded file records could not be removed: ${metadataError.message}`);
    }
    const { error: err } = await supabase.from("client_project_requests").delete().eq("id", p.id);
    if (err) return setError(err.message);
    load();
  };

  const first = (me?.full_name || "").split(" ")[0];

  return (
    <Page
      eyebrow="Client workspace"
      title={first ? `Welcome back, ${first}` : "My Projects"}
      subtitle="Submit new projects and follow where each one stands."
      actions={<button className={btnPrimary} onClick={openNew}><Plus size={17} /> New project</button>}
    >
      {!modal && <ErrorBox error={error || requestsQ.error} />}

      <section className="mb-8 grid grid-cols-2 gap-4 xl:grid-cols-4">
        <Tile icon={FolderKanban} label="Projects" value={stats.total} tone="text-blue-300 bg-blue-500/10" loading={loading} />
        <Tile icon={Send} label="Waiting for review" value={stats.waiting} tone="text-amber-300 bg-amber-500/10" loading={loading} />
        <Tile icon={CheckCircle2} label="Accepted / active" value={stats.active} tone="text-emerald-300 bg-emerald-500/10" loading={loading} />
        <Tile icon={Clock3} label="Due in 14 days" value={stats.soon} tone="text-rose-300 bg-rose-500/10" loading={loading} />
      </section>

      <div className="mb-5 flex flex-wrap items-center gap-3">
        <div className="flex flex-wrap gap-1 rounded-lg bg-[#0D172A] p-1">
          {["all", ...statuses].map((s) => (
            <button key={s} onClick={() => setFilter(s)} className={`rounded-md px-3.5 py-1.5 text-sm capitalize ${filter === s ? "bg-blue-600 text-white" : "text-slate-400 hover:text-white"}`}>{s.replace(/_/g, " ")}</button>
          ))}
        </div>
        <div className="relative ml-auto w-full sm:w-64">
          <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search projects" className={`${inputCls} !pl-9`} />
        </div>
      </div>

      {loading ? <Loading text="Loading projects..." /> : projects.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-700 bg-[#111C32] px-6 py-16 text-center">
          <FolderKanban size={40} className="mx-auto text-slate-500" />
          <p className="mt-4 text-lg font-semibold text-white">No projects yet</p>
          <p className="mx-auto mt-1 max-w-sm text-sm text-slate-400">Describe your first project and our team will review it and get started.</p>
          <button className={`${btnPrimary} mt-6`} onClick={openNew}><Plus size={16} /> Submit your first project</button>
        </div>
      ) : shown.length === 0 ? (
        <p className="py-12 text-center text-sm text-slate-500">No project matches your filter.</p>
      ) : (
        <div className="grid gap-5 md:grid-cols-2 2xl:grid-cols-3">
          {shown.map((p) => {
            const n = daysUntil(p.due_date);
            const late = n !== null && n < 0;
            return (
              <article id={`client-project-${p.id}`} key={p.id} tabIndex={-1} aria-label={`Project ${p.name}`} className={`flex flex-col rounded-2xl border bg-[#111C32] p-5 transition duration-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 ${focusRequestId === p.id ? "border-blue-400/80 shadow-lg shadow-blue-950/30" : "border-slate-700/70 hover:border-blue-500/50"}`}>
                <div className="flex items-start justify-between gap-3">
                  <h3 className="min-w-0 text-lg font-semibold leading-snug text-white">{p.name}</h3>
                  <Badge status={p.status} label={p.status?.replace(/_/g, " ")} />
                </div>
                <p className="mt-2 line-clamp-3 min-h-[3.75rem] text-sm text-slate-400">{p.description || "No description added."}</p>
                <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
                  <span className="flex items-center gap-1.5 text-slate-300"><CalendarDays size={13} className="text-slate-500" />{p.start_date ? `${fmtDate(p.start_date)} → ` : ""}{fmtDate(p.due_date)}</span>
                  <span className={`rounded-full px-2.5 py-0.5 font-semibold ${late ? "bg-red-500/15 text-red-300" : n !== null && n <= 7 ? "bg-amber-500/15 text-amber-300" : "bg-slate-700/60 text-slate-300"}`}>{dueText(p.due_date)}</span>
                  <span className="ml-auto text-slate-400">Priority <Priority value={p.priority} /></span>
                </div>
                <Journey status={p.status} live={live[p.id]} deliveries={deliveriesByProject[live[p.id]?.project_id] || []} deliveriesLoading={deliveriesQ.isLoading} />
                {live[p.id]?.project_id && <ProjectDeliveries projectId={live[p.id].project_id} me={me} clientView />}
                <ClientRequestFiles requestId={p.id} />
                <div className="mt-5 flex gap-2 border-t border-slate-700/60 pt-4">
                  <button onClick={() => openEdit(p)} className={`${btnGhost} !px-3 !py-2 text-xs`}><Pencil size={13} /> Edit</button>
                  <button onClick={() => remove(p)} className="inline-flex items-center gap-2 rounded-lg border border-red-500/40 px-3 py-2 text-xs font-semibold text-red-300 hover:bg-red-500/10"><Trash2 size={13} /> Delete</button>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {modal && (
        <Modal wide={modal === "new"} title={modal === "new" ? "Submit a new project" : "Edit project"} subtitle={modal === "new" ? "Share the project details and files our team needs to review your request." : "Changes are shared with the team working on it."} onClose={() => !saving && setModal(null)}
          footer={modal === "new" ? <>
            <div className="mr-auto flex gap-2">
              {submissionStep > 1 && <button type="button" className={btnGhost} disabled={saving} onClick={() => { setError(""); setSubmissionStep((step) => step - 1); }}><ArrowLeft size={15} /> Back</button>}
              <button type="button" className={btnGhost} disabled={saving} onClick={() => setModal(null)}>Cancel</button>
            </div>
            {submissionStep < 3
              ? <button type="button" className={btnPrimary} disabled={submissionStep === 1 && !hasRequiredFiles} onClick={() => submissionStep === 1 ? setSubmissionStep(2) : continueToReview()}><span>{submissionStep === 1 ? "Continue to details" : "Review request"}</span><ArrowRight size={15} /></button>
              : <button type="button" className={btnPrimary} disabled={saving} onClick={save}>{saving ? "Submitting…" : <><CheckCircle2 size={16} /> Submit project</>}</button>}
          </> : <><button type="button" className={btnGhost} disabled={saving} onClick={() => setModal(null)}>Cancel</button><button type="button" className={btnPrimary} disabled={saving} onClick={save}>{saving ? "Saving..." : "Save changes"}</button></>}>
          <ErrorBox error={error} />
          {modal === "new" && <ol className="grid grid-cols-3 gap-2" aria-label="Project submission steps">
            {["Upload files", "Project details", "Review & submit"].map((label, index) => {
              const number = index + 1;
              const active = submissionStep === number;
              const complete = submissionStep > number;
              return <li key={label} aria-current={active ? "step" : undefined} className={`flex min-w-0 items-center gap-2 rounded-xl border px-2.5 py-2 text-xs sm:px-3 ${active ? "border-blue-500/50 bg-blue-500/10 text-white" : complete ? "border-emerald-500/30 bg-emerald-500/[0.06] text-emerald-200" : "border-slate-700 bg-[#0D172A] text-slate-500"}`}>
                <span className={`grid h-6 w-6 shrink-0 place-items-center rounded-full text-[10px] font-bold ${active ? "bg-blue-500 text-white" : complete ? "bg-emerald-500 text-white" : "bg-slate-800 text-slate-400"}`}>{complete ? <Check size={13} /> : number}</span>
                <span className="truncate">{label}</span>
              </li>;
            })}
          </ol>}

          {modal !== "new" || submissionStep === 2 ? <>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Project name"><input autoFocus className={inputCls} value={form.name} onChange={set("name")} placeholder="e.g. Customer portal redesign" /></Field>
              <Field label="Priority">
                <select className={inputCls} value={form.priority} onChange={set("priority")}>
                  <option value="low">Low</option><option value="medium">Normal</option><option value="high">High</option><option value="urgent">Urgent</option>
                </select>
              </Field>
            </div>
            <Field label="Project description"><textarea rows={4} className={inputCls} value={form.description} onChange={set("description")} placeholder="Describe the work, requirements, and expected outcome." /></Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Start date"><input type="date" className={inputCls} value={form.start_date} onChange={set("start_date")} /></Field>
              <Field label="Target due date"><input type="date" className={inputCls} value={form.due_date} onChange={set("due_date")} /></Field>
            </div>
          </> : null}

          {modal === "new" && submissionStep === 1 && <section className="space-y-3" aria-label="Upload project documents">
            <div className="flex items-start gap-3 rounded-xl border border-indigo-500/25 bg-indigo-500/[0.08] p-3 text-xs text-slate-300">
              <Paperclip size={17} className="mt-0.5 shrink-0 text-indigo-300" />
              <div className="min-w-0 flex-1"><p className="font-medium text-slate-100">Add the documents for your project. You’ll enter the project details in the next step.</p><p className="mt-1 text-slate-400"><span className="text-rose-300">Architecture PDF, PMWB Excel and CTA PDF are required.</span> CAD is optional. Maximum 25 MB per file.</p></div>
            </div>
            {PROJECT_FILE_SLOTS.map((slot) => {
              const file = selectedFiles[slot.id];
              return <div key={slot.id} onDragOver={(event) => event.preventDefault()} onDrop={(event) => { event.preventDefault(); addSlotFile(slot, event.dataTransfer.files?.[0]); }} className={`rounded-xl border p-3 transition-colors ${file ? "border-emerald-500/30 bg-emerald-500/[0.04]" : "border-slate-700/80 bg-[#0D172A] hover:border-slate-600"}`}>
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex min-w-0 items-start gap-3"><span className={`mt-0.5 shrink-0 ${slot.id === "pmwb" ? "text-emerald-300" : slot.id === "cad" ? "text-amber-300" : "text-indigo-300"}`}><FileText size={18} /></span><div className="min-w-0"><p className="flex flex-wrap items-center gap-2 text-sm font-semibold text-slate-100">{slot.label}{slot.mandatory ? <span className="text-rose-300" aria-label="Required">*</span> : <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-normal text-slate-400">Optional</span>}</p><p className="mt-0.5 text-xs text-slate-400">{slot.description} · {slot.accept.split(",").filter((type) => !type.includes("/")).join(", ")}</p>{file && <p className="mt-1 flex min-w-0 items-center gap-1.5 text-xs text-emerald-300"><CheckCircle2 size={13} className="shrink-0" /><span className="truncate">{file.name}</span><span className="shrink-0 text-slate-500">{file.size < 1024 * 1024 ? `${Math.max(1, Math.round(file.size / 1024))} KB` : `${(file.size / 1024 / 1024).toFixed(1)} MB`}</span></p>}</div></div>
                  <div className="flex shrink-0 items-center gap-2 sm:justify-end">
                    {file && <button type="button" onClick={() => setSelectedFiles((current) => ({ ...current, [slot.id]: null }))} className="rounded-lg p-2 text-slate-400 hover:bg-slate-800 hover:text-white" aria-label={`Remove ${file.name}`}><X size={15} /></button>}
                    <label className="inline-flex cursor-pointer items-center justify-center gap-2 rounded-lg border border-slate-600 bg-slate-800 px-3 py-2 text-xs font-semibold text-slate-100 transition hover:border-indigo-400/50 hover:bg-slate-700">{file ? "Change file" : "Select / Drop file"}<input type="file" accept={slot.accept} className="sr-only" onChange={(event) => { addSlotFile(slot, event.target.files?.[0]); event.target.value = ""; }} aria-label={`Select ${slot.label}`} /></label>
                  </div>
                </div>
              </div>;
            })}
            <p className="text-[11px] text-slate-500">Files are attached to this request in your private project storage. Project details are entered manually in the next step.</p>
          </section>}

          {modal === "new" && submissionStep === 3 && <section className="space-y-4" aria-label="Review project submission">
            <div className="rounded-2xl border border-slate-700 bg-[#0D172A] p-4 sm:p-5">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-700/70 pb-4"><div><p className="text-xs font-semibold uppercase tracking-wider text-slate-500">Project name</p><h3 className="mt-1 text-lg font-bold text-white">{form.name}</h3></div><Badge status="submitted" label="Pending review" /></div>
              <dl className="mt-4 grid gap-4 sm:grid-cols-3"><ReviewValue label="Priority" value={form.priority} /><ReviewValue label="Start date" value={form.start_date ? fmtDate(form.start_date) : "Not specified"} /><ReviewValue label="Target due date" value={form.due_date ? fmtDate(form.due_date) : "Not specified"} /></dl>
              <div className="mt-4"><p className="text-xs font-semibold uppercase tracking-wider text-slate-500">Project description</p><p className="mt-1 whitespace-pre-wrap text-sm text-slate-300">{form.description || "No description provided."}</p></div>
            </div>
            <div className="rounded-xl border border-slate-700/70 bg-[#0D172A]/70 p-4"><div className="flex items-center gap-2 text-sm font-semibold text-slate-200"><Paperclip size={15} className="text-sky-300" /> Attachments <span className="text-xs font-normal text-slate-500">({selectedFileCount})</span></div><ul className="mt-2 space-y-1.5">{PROJECT_FILE_SLOTS.filter((slot) => slot.mandatory || selectedFiles[slot.id]).map((slot) => <li key={slot.id} className="flex min-w-0 items-center gap-2 text-xs"><span className="shrink-0 text-slate-500">{slot.label.replace(/^\d+\. /, "")}</span><span className="min-w-0 truncate text-slate-300">{selectedFiles[slot.id]?.name || "Required · missing"}</span></li>)}</ul></div>
            <p className="text-xs text-slate-500">Submitting sends this request to the QUADE team for review.</p>
          </section>}
        </Modal>
      )}
    </Page>
  );
}

const CLIENT_FLOW_STAGES = [
  { label: "Client intake", short: "Intake" },
  { label: "Admin review", short: "Review" },
  { label: "Team assigned", short: "Team" },
  { label: "Engineering", short: "Work" },
  { label: "QC check", short: "QC" },
  { label: "Client review", short: "Client" },
  { label: "Client sign-off", short: "Released" },
];

function workflowState(status, live, deliveries) {
  if (status === "rejected") return { index: -1, detail: "Request not accepted" };
  if (deliveries.some((delivery) => delivery.status === "client_approved")) return { index: 6, detail: "Client approved the submitted folder" };
  if (deliveries.some((delivery) => delivery.status === "submitted_to_client")) return { index: 5, detail: "Folder is waiting for your review" };
  if (deliveries.some((delivery) => delivery.status === "client_rework_requested")) return { index: 3, detail: "Changes requested · the team is updating the folder" };
  if (live && live.drawings_total > 0 && live.drawings_approved >= live.drawings_total) return { index: 4, detail: "QC approved · awaiting Project Manager submission" };
  if (live && (live.tasks_done > 0 || live.stage === "Completed")) return { index: 3, detail: live.stage === "Completed" ? "Project work is complete · folder is not yet submitted for client review" : "Engineering work is in progress" };
  if (live?.manager) return { index: 2, detail: `Team assigned${live.manager ? ` · ${live.manager}` : ""}` };
  if (live || status === "accepted") return { index: 1, detail: "Request accepted · project setup" };
  if (status === "under_review") return { index: 0, detail: "Request is under admin review" };
  return { index: 0, detail: "Request submitted · waiting for admin review" };
}

// Where the project stands, plus real progress once the team has started
function Journey({ status, live, deliveries, deliveriesLoading }) {
  const state = workflowState(status, live, deliveries);
  const at = state.index;
  if (at === -1) return <p className="mt-4 rounded-lg bg-red-500/10 px-3 py-2 text-xs text-red-300">This request was not accepted. Please contact the team if you have questions.</p>;
  return (
    <div className="mt-4 space-y-3">
      <ol className="grid grid-cols-7" aria-label={`Project workflow. Current stage: ${state.detail}`}>
        {CLIENT_FLOW_STAGES.map(({ label, short }, n) => (
          <li key={label} className="min-w-0 text-center" title={label}>
            <span className="flex items-center">
              <span className={`grid h-6 w-6 shrink-0 place-items-center rounded-full text-[10px] font-bold ${n < at ? "bg-emerald-500 text-white" : n === at ? "bg-blue-600 text-white ring-4 ring-blue-500/25" : "bg-slate-700 text-slate-400"}`}>{n < at ? <Check size={12} /> : n + 1}</span>
              {n < CLIENT_FLOW_STAGES.length - 1 && <span className={`mx-1 h-0.5 flex-1 ${n < at ? "bg-emerald-500" : "bg-slate-700"}`} />}
            </span>
            <span className={`mt-1 block truncate text-[9px] sm:text-[10px] ${n === at ? "font-semibold text-blue-200" : n < at ? "text-emerald-300" : "text-slate-500"}`}>{short}</span>
          </li>
        ))}
      </ol>
      <p className="text-xs font-semibold text-blue-200">{deliveriesLoading && live ? "Syncing folder review status…" : state.detail}</p>
      {live && (
        <div className="space-y-3 rounded-xl bg-[#0D172A] p-3.5">
          <div>
            <div className="flex items-center justify-between text-xs"><span className="text-slate-400">Overall progress</span><span className="font-bold text-white">{live.percent}%</span></div>
            <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-slate-800"><div className="h-full rounded-full bg-emerald-500 transition-all" style={{ width: `${live.percent}%` }} /></div>
          </div>
          <div className="grid grid-cols-2 gap-2 text-center text-xs">
            <div className="rounded-lg bg-[#111C32] py-2"><p className="text-base font-bold text-white">{live.tasks_done}/{live.tasks_total}</p><p className="text-slate-500">Tasks done</p></div>
            <div className="rounded-lg bg-[#111C32] py-2"><p className="text-base font-bold text-white">{live.drawings_approved}/{live.drawings_total}</p><p className="text-slate-500">Drawings approved</p></div>
          </div>
          {live.manager && <p className="flex items-center gap-1.5 text-xs text-slate-300"><UserRound size={13} className="text-slate-500" /> Project Manager: <strong className="text-white">{live.manager}</strong></p>}
        </div>
      )}
    </div>
  );
}

function Tile({ icon: Icon, label, value, tone, loading }) {
  return (
    <div className="flex items-center gap-4 rounded-2xl border border-slate-700/70 bg-[#111C32] p-5">
      <span className={`grid h-12 w-12 shrink-0 place-items-center rounded-xl ${tone}`}><Icon size={22} /></span>
      <div><p className="text-sm text-slate-400">{label}</p><p className="mt-0.5 text-3xl font-bold text-white">{loading ? "…" : value}</p></div>
    </div>
  );
}

function ReviewValue({ label, value }) {
  return <div className="min-w-0"><dt className="text-xs font-medium text-slate-500">{label}</dt><dd className="mt-1 truncate text-sm font-semibold capitalize text-slate-200">{value}</dd></div>;
}
