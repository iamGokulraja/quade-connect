import { useEffect, useMemo, useState } from "react";
import { useLocation } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { CalendarDays, Check, CheckCircle2, Clock3, FolderKanban, Pencil, Plus, Search, Send, Trash2, UserRound } from "lucide-react";

import { supabase } from "../../lib/supabaseClient";
import { fmtDate } from "../../lib/utils";
import { useMe } from "../../hooks/queries";
import { dueText, daysUntil, overviewById, useClientOverview, useClientRequests } from "../../hooks/client";
import { Badge, ErrorBox, Field, Loading, Modal, Page, Priority, btnGhost, btnPrimary, inputCls } from "../../components/ui";
import ProjectDeliveries from "../../components/project/ProjectDeliveries";
import ClientRequestFiles from "../../components/client/ClientRequestFiles";

const EMPTY = { name: "", description: "", priority: "medium", start_date: "", due_date: "" };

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

  const openNew = () => { setForm(EMPTY); setError(""); setModal("new"); };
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
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) { setSaving(false); return setError("Please log in again."); }
    const values = { name: form.name.trim(), description: form.description.trim(), priority: form.priority, start_date: form.start_date || null, due_date: form.due_date || null };
    const { error: err } = modal === "new"
      ? await supabase.from("client_project_requests").insert({ ...values, status: "submitted", created_by: user.id })
      : await supabase.from("client_project_requests").update(values).eq("id", modal.id);
    setSaving(false);
    if (err) return setError(err.message);
    setModal(null);
    load();
  };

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
        <Modal title={modal === "new" ? "Submit a new project" : "Edit project"} subtitle={modal === "new" ? "Our team reviews every submission." : "Changes are shared with the team working on it."} onClose={() => setModal(null)}
          footer={<><button className={btnGhost} onClick={() => setModal(null)}>Cancel</button><button className={btnPrimary} disabled={saving} onClick={save}>{saving ? "Saving..." : modal === "new" ? "Submit project" : "Save changes"}</button></>}>
          <ErrorBox error={error} />
          <Field label="Project name"><input autoFocus className={inputCls} value={form.name} onChange={set("name")} placeholder="e.g. Customer portal redesign" /></Field>
          <Field label="Description"><textarea rows={4} className={inputCls} value={form.description} onChange={set("description")} placeholder="What do you need built, and why?" /></Field>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Priority">
              <select className={inputCls} value={form.priority} onChange={set("priority")}>
                <option value="low">Low</option><option value="medium">Normal</option><option value="high">High</option><option value="urgent">Urgent</option>
              </select>
            </Field>
            <Field label="Start date"><input type="date" className={inputCls} value={form.start_date} onChange={set("start_date")} /></Field>
            <Field label="Due date"><input type="date" className={inputCls} value={form.due_date} onChange={set("due_date")} /></Field>
          </div>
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
