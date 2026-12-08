import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarDays, Clock3, Pencil, Plus, Save, X } from "lucide-react";

import { supabase } from "../../lib/supabaseClient";
import toast from "../../lib/toast";
import { Card, inputCls } from "../ui";
import { istDate } from "../../hooks/worklog";

const STATUSES = [
  ["planned", "Planned"],
  ["in_progress", "In progress"],
  ["completed", "Completed"],
  ["blocked", "Blocked"],
];
const STATUS_STYLES = {
  planned: "border-slate-600 bg-slate-700/40 text-slate-300",
  in_progress: "border-blue-500/30 bg-blue-500/10 text-blue-200",
  completed: "border-emerald-500/30 bg-emerald-500/10 text-emerald-200",
  blocked: "border-rose-500/30 bg-rose-500/10 text-rose-200",
};
const blank = (work_date) => ({
  work_date, project_id: "", activity: "", description: "", estimated_hours: "", actual_hours: "0", status: "planned", blockers: "",
});
const dateLabel = (value) => new Date(`${value}T12:00:00`).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric" });
const shiftDate = (value, amount) => {
  const date = new Date(`${value}T12:00:00`);
  date.setDate(date.getDate() + amount);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
};
const mondayOf = (value) => {
  const date = new Date(`${value}T12:00:00`);
  return shiftDate(value, -((date.getDay() + 6) % 7));
};
const hours = (value) => `${Number(value || 0).toFixed(1)} h`;
const field = `${inputCls} w-full`;

export default function ProjectManagerWorklog({ me }) {
  const client = useQueryClient();
  const [view, setView] = useState("day");
  const [selectedDate, setSelectedDate] = useState(istDate());
  const [projectFilter, setProjectFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [form, setForm] = useState(() => blank(istDate()));

  const projectsQ = useQuery({
    queryKey: ["pm-worklog-projects", me.id],
    enabled: !!me.id,
    retry: false,
    queryFn: async () => {
      const { data, error } = await supabase.from("projects").select("id,name,status")
        .eq("project_manager_id", me.id).order("name");
      if (error) throw error;
      return data || [];
    },
  });

  const rangeStart = view === "week" ? mondayOf(selectedDate) : selectedDate;
  const rangeEnd = view === "week" ? shiftDate(rangeStart, 6) : selectedDate;
  const logsQ = useQuery({
    queryKey: ["pm-daily-worklogs", me.id, rangeStart, rangeEnd],
    enabled: !!me.id,
    retry: false,
    queryFn: async () => {
      const { data, error } = await supabase.from("project_manager_worklogs").select("*")
        .eq("user_id", me.id).gte("work_date", rangeStart).lte("work_date", rangeEnd)
        .order("work_date", { ascending: false }).order("created_at", { ascending: false });
      if (error) throw error;
      return data || [];
    },
  });

  const projectsById = useMemo(() => new Map((projectsQ.data || []).map((project) => [project.id, project])), [projectsQ.data]);
  const filtered = (logsQ.data || []).filter((entry) =>
    (projectFilter === "all" || entry.project_id === projectFilter)
    && (statusFilter === "all" || entry.status === statusFilter));
  const totals = filtered.reduce((acc, entry) => ({
    estimated: acc.estimated + Number(entry.estimated_hours || 0),
    actual: acc.actual + Number(entry.actual_hours || 0),
  }), { estimated: 0, actual: 0 });

  const saveMutation = useMutation({
    mutationFn: async () => {
      const payload = {
        work_date: form.work_date,
        user_id: me.id,
        project_id: form.project_id,
        activity: form.activity.trim(),
        description: form.description.trim(),
        estimated_hours: Number(form.estimated_hours),
        actual_hours: Number(form.actual_hours || 0),
        status: form.status,
        blockers: form.blockers.trim() || null,
      };
      const query = editingId
        ? supabase.from("project_manager_worklogs").update(payload).eq("id", editingId).eq("user_id", me.id)
        : supabase.from("project_manager_worklogs").insert(payload);
      const { data, error } = await query.select("id").single();
      if (error) throw error;
      return data;
    },
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ["pm-daily-worklogs", me.id] });
      setFormOpen(false);
      setEditingId(null);
      toast.success(editingId ? "Worklog updated." : "Worklog saved.");
    },
    onError: (error) => toast.error(error.message || "Could not save this worklog."),
  });

  const startNew = () => {
    setEditingId(null);
    setForm(blank(selectedDate));
    setFormOpen(true);
  };
  const startEdit = (entry) => {
    setEditingId(entry.id);
    setForm({
      work_date: entry.work_date,
      project_id: entry.project_id,
      activity: entry.activity,
      description: entry.description,
      estimated_hours: String(entry.estimated_hours),
      actual_hours: String(entry.actual_hours),
      status: entry.status,
      blockers: entry.blockers || "",
    });
    setFormOpen(true);
  };
  const set = (key, value) => setForm((current) => ({ ...current, [key]: value }));
  const submit = (event) => {
    event.preventDefault();
    if (!form.project_id) return toast.error("Choose one of your assigned projects.");
    if (!form.activity.trim() || !form.description.trim()) return toast.error("Add the activity and work description.");
    if (!form.estimated_hours || Number(form.estimated_hours) <= 0 || Number(form.estimated_hours) > 24) return toast.error("Estimated hours must be greater than 0 and no more than 24.");
    if (Number(form.actual_hours) < 0 || Number(form.actual_hours) > 24) return toast.error("Actual hours must be between 0 and 24.");
    saveMutation.mutate();
  };

  return (
    <div className="space-y-5">
      <Card title="My worklog" subtitle="Track your actual project work. You can review and edit entries by day or week.">
        <div className="flex flex-col gap-3 border-b border-slate-700/70 p-4 sm:flex-row sm:flex-wrap sm:items-center">
          <div className="inline-flex rounded-xl border border-slate-700 bg-[#0D172A] p-1">
            {[["day", "Daily"], ["week", "Weekly"]].map(([key, label]) => <button key={key} type="button" onClick={() => setView(key)} aria-pressed={view === key} className={`rounded-lg px-3 py-1.5 text-sm font-medium ${view === key ? "bg-blue-600 text-white" : "text-slate-400 hover:text-white"}`}>{label}</button>)}
          </div>
          <label className="flex items-center gap-2 text-xs text-slate-400">{view === "week" ? "Week of" : "Work date"}<input aria-label={view === "week" ? "Choose week" : "Choose work date"} type="date" value={selectedDate} onChange={(event) => setSelectedDate(event.target.value || istDate())} className={`${field} !w-auto`} /></label>
          <select aria-label="Filter by project" value={projectFilter} onChange={(event) => setProjectFilter(event.target.value)} className={`${field} sm:!w-52`}>
            <option value="all">All assigned projects</option>
            {(projectsQ.data || []).map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
          </select>
          <select aria-label="Filter by work status" value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)} className={`${field} sm:!w-44`}>
            <option value="all">All statuses</option>
            {STATUSES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
          <button type="button" onClick={startNew} disabled={!projectsQ.data?.length} className="inline-flex items-center justify-center gap-2 rounded-xl bg-blue-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-50"><Plus size={16} /> Add worklog</button>
        </div>
        <div className="grid grid-cols-2 gap-3 p-4 sm:grid-cols-3">
          <Summary label="Entries" value={filtered.length} icon={<CalendarDays size={16} />} />
          <Summary label="Estimated" value={hours(totals.estimated)} icon={<Clock3 size={16} />} />
          <Summary label="Actual" value={hours(totals.actual)} icon={<Clock3 size={16} />} />
        </div>
        {projectsQ.error && <p role="alert" className="mx-4 mb-4 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-sm text-rose-200">Assigned projects could not be loaded: {projectsQ.error.message}</p>}
        {formOpen && (
          <form onSubmit={submit} className="mx-4 mb-4 rounded-2xl border border-blue-500/30 bg-[#0D172A] p-4 sm:mx-5 sm:p-5">
            <div className="mb-4 flex items-center justify-between"><div><h3 className="font-semibold text-white">{editingId ? "Edit worklog entry" : "New worklog entry"}</h3><p className="mt-1 text-xs text-slate-400">Only projects assigned to your account are available.</p></div><button type="button" onClick={() => setFormOpen(false)} aria-label="Close worklog form" className="rounded-lg p-2 text-slate-400 hover:bg-white/5 hover:text-white"><X size={17} /></button></div>
            {projectsQ.isLoading ? <p className="text-sm text-slate-400">Loading assigned projects…</p> : projectsQ.error ? <p className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-sm text-rose-200">Could not load assigned projects: {projectsQ.error.message}</p> : projectsQ.data?.length ? (
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Work date"><input required type="date" value={form.work_date} onChange={(event) => set("work_date", event.target.value)} className={field} /></Field>
                <Field label="Assigned project"><select required value={form.project_id} onChange={(event) => set("project_id", event.target.value)} className={field}><option value="">Choose a project</option>{projectsQ.data.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}</select></Field>
                <Field label="Task or activity"><input required maxLength={200} value={form.activity} onChange={(event) => set("activity", event.target.value)} placeholder="e.g. Review drawing package" className={field} /></Field>
                <Field label="Work status"><select value={form.status} onChange={(event) => set("status", event.target.value)} className={field}>{STATUSES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></Field>
                <Field label="Work description" className="sm:col-span-2"><textarea required maxLength={2000} rows={3} value={form.description} onChange={(event) => set("description", event.target.value)} placeholder="Describe the work completed or planned…" className={`${field} resize-y`} /></Field>
                <Field label="Estimated hours"><input required type="number" min="0.1" max="24" step="0.1" value={form.estimated_hours} onChange={(event) => set("estimated_hours", event.target.value)} className={field} /></Field>
                <Field label="Actual hours"><input required type="number" min="0" max="24" step="0.1" value={form.actual_hours} onChange={(event) => set("actual_hours", event.target.value)} className={field} /></Field>
                <Field label="Challenges or blockers" className="sm:col-span-2"><textarea maxLength={1000} rows={2} value={form.blockers} onChange={(event) => set("blockers", event.target.value)} placeholder="Optional" className={`${field} resize-y`} /></Field>
                <div className="flex justify-end gap-2 sm:col-span-2"><button type="button" onClick={() => setFormOpen(false)} className="rounded-xl border border-slate-700 px-4 py-2 text-sm text-slate-300 hover:bg-white/5">Cancel</button><button type="submit" disabled={saveMutation.isPending} className="inline-flex items-center gap-2 rounded-xl bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-500 disabled:opacity-50"><Save size={15} />{saveMutation.isPending ? "Saving…" : editingId ? "Save changes" : "Save worklog"}</button></div>
              </div>
            ) : <p className="rounded-xl border border-dashed border-slate-700 p-5 text-center text-sm text-slate-400">No projects are currently assigned to you, so a project worklog cannot be added.</p>}
          </form>
        )}
        {projectsQ.data?.length === 0 && !projectsQ.isLoading && <p className="mx-4 mb-4 rounded-xl border border-dashed border-slate-700 p-4 text-sm text-slate-400">No assigned projects were found for this account.</p>}
        <div className="space-y-3 px-4 pb-5 sm:px-5">
          {logsQ.isLoading ? <p className="py-8 text-center text-sm text-slate-400">Loading your worklog…</p>
            : logsQ.error ? <p className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-200">Worklogs could not be loaded: {logsQ.error.message}</p>
            : filtered.length === 0 ? <p className="rounded-xl border border-dashed border-slate-700 p-7 text-center text-sm text-slate-400">No entries match this {view === "week" ? "week and filters" : "date and filters"}. Add a worklog entry to get started.</p>
            : filtered.map((entry) => <article key={entry.id} className="rounded-xl border border-slate-700/80 bg-[#0D172A] p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0"><p className="text-xs text-slate-400">{dateLabel(entry.work_date)} · {projectsById.get(entry.project_id)?.name || "Assigned project"}</p><h3 className="mt-1 font-semibold text-white">{entry.activity}</h3></div>
                <div className="flex items-center gap-2"><span className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold ${STATUS_STYLES[entry.status]}`}>{STATUSES.find(([value]) => value === entry.status)?.[1] || entry.status}</span><button type="button" onClick={() => startEdit(entry)} aria-label={`Edit ${entry.activity}`} className="rounded-lg border border-slate-700 p-2 text-slate-300 hover:border-blue-500/50 hover:text-white"><Pencil size={14} /></button></div>
              </div>
              <p className="mt-3 whitespace-pre-wrap text-sm leading-6 text-slate-300">{entry.description}</p>
              <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-xs text-slate-400"><span>Estimated: <strong className="text-slate-200">{hours(entry.estimated_hours)}</strong></span><span>Actual: <strong className="text-slate-200">{hours(entry.actual_hours)}</strong></span></div>
              {entry.blockers && <p className="mt-3 rounded-lg border border-amber-500/20 bg-amber-500/5 px-3 py-2 text-xs text-amber-200"><strong>Blockers:</strong> {entry.blockers}</p>}
            </article>)}
        </div>
      </Card>
    </div>
  );
}

function Field({ label, className = "", children }) {
  return <label className={`block space-y-1.5 text-xs font-medium text-slate-300 ${className}`}><span>{label}</span>{children}</label>;
}

function Summary({ label, value, icon }) {
  return <div className="rounded-xl border border-slate-700/70 bg-[#0D172A] p-3"><div className="flex items-center gap-2 text-slate-400">{icon}<span className="text-[11px] uppercase tracking-wide">{label}</span></div><p className="mt-2 text-xl font-semibold text-white">{value}</p></div>;
}
