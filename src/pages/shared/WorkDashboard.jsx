import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertOctagon,
  ArrowRight,
  FolderKanban,
  HelpCircle,
  MessageSquare,
  Play,
  Plus,
  Send,
  Square,
  X,
} from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { taskOwnerIds } from "../../lib/board";
import { supabase } from "../../lib/supabaseClient";
import { ROLE_BASE } from "../../lib/constants";
import { fmtDate, groupBy, isOverdue, taskStats, topLevel } from "../../lib/utils";
import { personName, useMe, useWorkData } from "../../hooks/queries";
import { useMyTimer } from "../../hooks/boards";
import { useScope } from "../../hooks/scope";
import { useTechnicalQuestions } from "../../hooks/mergedFeatures";
import {
  Badge,
  Card,
  Empty,
  ErrorBox,
  Field,
  Loading,
  Modal,
  Page,
  StatCard,
  StatGrid,
  btnGhost,
  btnPrimary,
  inputCls,
} from "../../components/ui";
import toast from "../../lib/toast";

const COPY = {
  project_manager: ["Project Management", "Project Manager Dashboard", "Monitor the projects assigned to you and the teams working on them."],
  team_lead: ["Team Lead Workspace", "Team Lead Dashboard", "Track your team's projects, tasks and workload."],
  employee: ["Employee Workspace", "My Dashboard", "Your assigned work, live focus timers, QC alerts and deadlines."],
};

const clock = (s) =>
  [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60]
    .map((n) => String(n).padStart(2, "0"))
    .join(":");

export default function WorkDashboard() {
  const client = useQueryClient();
  const { data: me } = useMe();
  const d = useWorkData();
  const scope = useScope(me, d);
  const { data: timer } = useMyTimer();
  const techQ = useTechnicalQuestions(me?.id);

  const [now, setNow] = useState(Date.now());
  const [timerBusy, setTimerBusy] = useState(false);
  const [askOpen, setAskOpen] = useState(false);
  const [qTitle, setQTitle] = useState("");
  const [qDesc, setQDesc] = useState("");
  const [qProj, setQProj] = useState("");
  const [qBlocking, setQBlocking] = useState(false);
  const [replyOpen, setReplyOpen] = useState(null);
  const [replyMsg, setReplyMsg] = useState("");

  useEffect(() => {
    if (!timer || timer.paused_at) return undefined;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [timer]);

  const reworkQ = useQuery({
    queryKey: ["my-qc-rework", me?.id],
    enabled: !!me?.id && me.role === "employee",
    staleTime: 30_000,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("qc_pdfs")
        .select("id,project_id,file_name,latest_status")
        .eq("assigned_engineer_id", me.id)
        .eq("latest_status", "rework_requested");
      if (error) return [];
      return data || [];
    },
  });

  const base = ROLE_BASE[me.role];
  const [eyebrow, title, subtitle] = COPY[me.role];

  const stats = taskStats(scope.own);
  const open = topLevel(scope.own).filter((t) => t.status !== "completed");
  const week = new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10);
  const attention = open
    .filter((t) => isOverdue(t) || (t.due_date && t.due_date <= week))
    .sort((a, b) => (a.due_date || "").localeCompare(b.due_date || ""))
    .slice(0, 8);

  const workload = Object.entries(groupBy(open.flatMap((t) => taskOwnerIds(t).map((id) => ({ ...t, owner: id }))), "owner"))
    .map(([id, list]) => ({
      id,
      name: personName(d.people, id),
      open: list.length,
      overdue: list.filter(isOverdue).length,
    }))
    .sort((a, b) => b.open - a.open);

  const projectStats = (id) => taskStats(scope.own.filter((t) => t.project_id === id));

  const runTimer = async (fn, args) => {
    setTimerBusy(true);
    const { error } = await supabase.rpc(fn, args);
    setTimerBusy(false);
    if (error) return toast.error(error.message);
    ["my-timer", "tasks", "task-worklogs"].forEach((k) => client.invalidateQueries({ queryKey: [k] }));
  };

  const handleAsk = async (e) => {
    e.preventDefault();
    if (!qTitle.trim()) return;
    try {
      await techQ.createQuestion.mutateAsync({
        projectId: qProj || scope.projects[0]?.id || null,
        askedBy: me.id,
        askedByName: me.full_name || me.email,
        title: qTitle.trim(),
        description: qDesc.trim(),
        isBlocking: qBlocking,
      });
      setAskOpen(false);
      setQTitle("");
      setQDesc("");
      setQBlocking(false);
      toast.success("Technical question posted.");
    } catch (err) {
      toast.error(err.message || "Could not post question.");
    }
  };

  const handleReply = async (e) => {
    e.preventDefault();
    if (!replyOpen || !replyMsg.trim()) return;
    try {
      const updated = await techQ.addReply.mutateAsync({
        question: replyOpen,
        authorName: me.full_name || me.email,
        message: replyMsg.trim(),
      });
      setReplyOpen(updated);
      setReplyMsg("");
      toast.success("Reply added.");
    } catch (err) {
      toast.error(err.message || "Could not add reply.");
    }
  };

  const reworkItems = reworkQ.data || [];
  const questions = techQ.data || [];

  return (
    <Page
      eyebrow={eyebrow}
      title={title}
      subtitle={subtitle}
      actions={
        <div className="flex flex-wrap gap-2">
          {me.role === "employee" && (
            <button type="button" onClick={() => setAskOpen(true)} className={btnGhost}>
              <HelpCircle size={15} /> Ask Technical Question
            </button>
          )}
          <Link to={`${base}/learning`} className={btnPrimary}>
            Learning Center <ArrowRight size={15} />
          </Link>
        </div>
      }
    >
      <ErrorBox error={d.error} />

      {/* Prominent QC Rework Alert Banner for Employees (from P2 EngineerDashboard UX) */}
      {me.role === "employee" && reworkItems.length > 0 && (
        <Link
          to={`${base}/projects/${reworkItems[0].project_id}?tab=drawings`}
          className="mb-6 flex items-center justify-between gap-4 rounded-2xl border border-red-500/40 bg-red-500/10 p-4 transition hover:bg-red-500/15"
        >
          <div className="flex items-center gap-3">
            <AlertOctagon size={22} className="shrink-0 text-red-400" />
            <div>
              <p className="text-sm font-semibold text-red-200">
                You have {reworkItems.length} drawing{reworkItems.length === 1 ? "" : "s"} flagged for QC rework. Click to fix.
              </p>
              <p className="mt-0.5 text-xs text-red-300/80">
                Latest: {reworkItems[0].file_name}
              </p>
            </div>
          </div>
          <ArrowRight size={16} className="shrink-0 text-red-300" />
        </Link>
      )}

      <StatGrid>
        <StatCard label="Projects" value={scope.projects.length} loading={d.isLoading} />
        <StatCard label="Total tasks" value={stats.total} loading={d.isLoading} tone="slate" />
        <StatCard label="Done" value={stats.completed} loading={d.isLoading} tone="green" />
        <StatCard label="Not started" value={stats.pending} hint={`${stats.inProgress} working / in review`} loading={d.isLoading} tone="amber" />
        <StatCard label="Overdue" value={stats.overdue} loading={d.isLoading} tone="red" />
      </StatGrid>

      <div className="grid gap-6 xl:grid-cols-2">
        {/* Today's Focus / My Day with Live Task Timer (for Employees) */}
        {me.role === "employee" && (
          <Card
            title="My Day — Live Focus Timer"
            subtitle="Start a timer on any open task to log hours automatically."
            className="xl:col-span-2"
          >
            {d.isLoading ? (
              <Loading />
            ) : open.length === 0 ? (
              <Empty title="All caught up!" text="No open tasks assigned to you right now." />
            ) : (
              <div className="divide-y divide-slate-700/50">
                {open.slice(0, 8).map((t) => {
                  const isRunning = timer && timer.task_id === t.id;
                  const elapsed = isRunning
                    ? timer.accumulated_seconds + (timer.paused_at ? 0 : Math.max(Math.floor((now - new Date(timer.started_at).getTime()) / 1000), 0))
                    : 0;
                  return (
                    <div key={t.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 hover:bg-white/[0.02]">
                      <div className="min-w-0 flex-1">
                        <Link to={`${base}/projects/${t.project_id}`} className="block truncate text-sm font-semibold text-white hover:text-blue-300">
                          {t.title}
                        </Link>
                        <p className="mt-0.5 text-xs text-slate-400">
                          {scope.projects.find((p) => p.id === t.project_id)?.name || "Project"} · Logged {Number(t.actual_hours || 0).toFixed(1)}h · Due {fmtDate(t.due_date)}
                        </p>
                      </div>
                      <div className="flex items-center gap-2.5">
                        {isRunning && (
                          <span className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 font-mono text-xs font-bold text-emerald-300">
                            {clock(elapsed)}
                          </span>
                        )}
                        {isRunning ? (
                          <button
                            type="button"
                            disabled={timerBusy}
                            onClick={() => runTimer("timer_stop", { p_note: "" })}
                            className="inline-flex items-center gap-1.5 rounded-lg bg-red-600/20 px-3 py-1.5 text-xs font-semibold text-red-300 hover:bg-red-600 hover:text-white"
                          >
                            <Square size={12} /> Stop &amp; Save
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={timerBusy || !!timer}
                            title={timer ? "Stop your running timer first" : "Start task timer"}
                            onClick={() => runTimer("timer_start", { p_task: t.id })}
                            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600/20 px-3 py-1.5 text-xs font-semibold text-blue-300 hover:bg-blue-600 hover:text-white disabled:opacity-40"
                          >
                            <Play size={12} /> Start Timer
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </Card>
        )}

        <Card title="Projects" subtitle="Open a project to see its boards, tasks, drawings and work orders.">
          {d.isLoading ? (
            <Loading />
          ) : scope.projects.length === 0 ? (
            <Empty icon={FolderKanban} title="No projects yet" text="Projects appear here once a team is assigned." />
          ) : (
            <ul className="divide-y divide-slate-700/50">
              {scope.projects.map((p) => (
                <li key={p.id} className="flex flex-wrap items-center gap-4 p-4">
                  <div className="min-w-0 flex-1">
                    <Link to={`${base}/projects/${p.id}`} className="font-semibold text-white hover:text-blue-300">
                      {p.name}
                    </Link>
                    {scope.legacyIds.has(p.id) && (
                      <span className="ml-2 rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-amber-300">
                        Previous team
                      </span>
                    )}
                    <p className="mt-1 text-xs text-slate-500">Due {fmtDate(p.due_date)}</p>
                  </div>
                  <Badge status={p.status} />
                  <span className="text-xs text-slate-400">
                    {projectStats(p.id).completed}/{projectStats(p.id).total} done
                    {projectStats(p.id).onHold ? ` · ${projectStats(p.id).onHold} blocked` : ""}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card title="Needs attention" subtitle="Overdue or due within 7 days.">
          {attention.length === 0 ? (
            <Empty title="Nothing urgent" text="No overdue tasks or deadlines this week." />
          ) : (
            <ul className="divide-y divide-slate-700/50">
              {attention.map((t) => (
                <li key={t.id} className="flex items-center justify-between gap-3 p-4 text-sm">
                  <div className="min-w-0">
                    <Link to={`${base}/projects/${t.project_id}`} className="block truncate font-medium text-white hover:text-blue-300">
                      {t.title}
                    </Link>
                    {me.role !== "employee" && (
                      <p className="text-xs text-slate-500">{taskOwnerIds(t).map((id) => personName(d.people, id)).join(", ")}</p>
                    )}
                  </div>
                  <span className={isOverdue(t) ? "text-red-400" : "text-slate-400"}>{fmtDate(t.due_date)}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>

        {/* PM / Team Lead Recharts Workload Chart + Table */}
        {me.role !== "employee" && (
          <Card title="Team Workload" subtitle="Open and overdue tasks per team member." className="xl:col-span-2">
            {workload.length === 0 ? (
              <Empty title="No open assigned tasks" />
            ) : (
              <div className="grid gap-6 p-5 lg:grid-cols-2">
                <div className="h-64 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={workload.slice(0, 10)}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                      <XAxis dataKey="name" stroke="#94a3b8" fontSize={11} />
                      <YAxis stroke="#94a3b8" fontSize={11} allowDecimals={false} />
                      <Tooltip
                        contentStyle={{
                          backgroundColor: "#0D172A",
                          borderColor: "#334155",
                          borderRadius: "10px",
                          fontSize: "12px",
                          color: "#f8fafc",
                        }}
                      />
                      <Legend wrapperStyle={{ fontSize: "12px" }} />
                      <Bar dataKey="open" name="Open Tasks" fill="#6366f1" radius={[4, 4, 0, 0]} />
                      <Bar dataKey="overdue" name="Overdue" fill="#f43f5e" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
                <div className="overflow-x-auto rounded-xl border border-slate-700/60">
                  <table className="w-full text-left text-sm">
                    <thead>
                      <tr className="bg-[#17243D]/70 text-xs uppercase tracking-wider text-slate-400">
                        <th className="px-4 py-3">Person</th>
                        <th className="px-4 py-3">Open tasks</th>
                        <th className="px-4 py-3">Overdue</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-700/50">
                      {workload.map((w) => (
                        <tr key={w.id}>
                          <td className="px-4 py-2.5 text-white">{w.name}</td>
                          <td className="px-4 py-2.5 text-slate-300">{w.open}</td>
                          <td className={`px-4 py-2.5 ${w.overdue ? "text-red-400" : "text-slate-500"}`}>{w.overdue}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </Card>
        )}

        {/* Technical Questions & Escalations (from P2 EmployeeDashboard) */}
        <Card
          title="Technical Questions & Escalations"
          subtitle="Blocking engineering queries and PM / Team Lead answers."
          className="xl:col-span-2"
          actions={
            <button type="button" onClick={() => setAskOpen(true)} className={`${btnGhost} !px-3 !py-1.5 text-xs`}>
              <Plus size={13} /> New Question
            </button>
          }
        >
          {questions.length === 0 ? (
            <Empty icon={MessageSquare} title="No technical questions yet" text="Ask a question or escalate directly from QUADE Assist." />
          ) : (
            <div className="divide-y divide-slate-700/50">
              {questions.slice(0, 8).map((q) => (
                <div key={q.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 hover:bg-white/[0.02]">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      {q.is_blocking && (
                        <span className="rounded bg-red-500/15 px-2 py-0.5 text-[10px] font-bold uppercase text-red-300 border border-red-500/30">
                          Blocking
                        </span>
                      )}
                      <span className={`rounded px-2 py-0.5 text-[10px] font-semibold ${q.status === "Answered" ? "bg-emerald-500/15 text-emerald-300" : "bg-amber-500/15 text-amber-300"}`}>
                        {q.status || "Open"}
                      </span>
                      <p className="font-semibold text-white">{q.title}</p>
                    </div>
                    <p className="mt-1 text-xs text-slate-400">
                      Asked by {q.asked_by_name || "Team member"} · {Array.isArray(q.replies) ? q.replies.length : 0} repl{Array.isArray(q.replies) && q.replies.length === 1 ? "y" : "ies"}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setReplyOpen(q)}
                    className="rounded-lg border border-slate-700 bg-[#0D172A] px-3 py-1.5 text-xs font-semibold text-blue-300 hover:border-blue-500/50"
                  >
                    Open Thread
                  </button>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>

      {/* Ask Question Modal */}
      {askOpen && (
        <Modal
          title="Ask Technical Question"
          subtitle="Post an engineering or drafting query for your PM or Team Lead."
          onClose={() => setAskOpen(false)}
          footer={
            <>
              <button type="button" onClick={() => setAskOpen(false)} className={btnGhost}>Cancel</button>
              <button type="submit" form="ask-tech-q-form" className={btnPrimary}>Submit Question</button>
            </>
          }
        >
          <form id="ask-tech-q-form" onSubmit={handleAsk} className="space-y-4">
            <Field label="Question Title">
              <input required className={inputCls} value={qTitle} onChange={(e) => setQTitle(e.target.value)} placeholder="e.g. Confirm Blum hinge setback on Reception Desk" />
            </Field>
            <Field label="Project (Optional)">
              <select className={inputCls} value={qProj} onChange={(e) => setQProj(e.target.value)}>
                <option value="">General / No specific project</option>
                {scope.projects.map((p) => (
                  <option key={p.id} value={p.id}>{p.name}</option>
                ))}
              </select>
            </Field>
            <Field label="Details">
              <textarea rows={3} className={inputCls} value={qDesc} onChange={(e) => setQDesc(e.target.value)} placeholder="Provide sheet reference, elevation, or conflict details…" />
            </Field>
            <label className="flex items-center gap-2 text-sm text-slate-300">
              <input type="checkbox" checked={qBlocking} onChange={(e) => setQBlocking(e.target.checked)} className="accent-red-500" />
              Mark as blocking my current work
            </label>
          </form>
        </Modal>
      )}

      {/* Thread Reply Modal */}
      {replyOpen && (
        <Modal
          title={replyOpen.title}
          subtitle={`Asked by ${replyOpen.asked_by_name || "Member"}`}
          onClose={() => setReplyOpen(null)}
        >
          <div className="space-y-4">
            {replyOpen.description && (
              <div className="rounded-xl border border-slate-700 bg-[#0D172A] p-3.5 text-sm text-slate-200 whitespace-pre-wrap">
                {replyOpen.description}
              </div>
            )}
            <div className="max-h-60 space-y-2 overflow-y-auto">
              {(Array.isArray(replyOpen.replies) ? replyOpen.replies : []).map((r) => (
                <div key={r.id} className="rounded-xl border border-slate-800 bg-[#17243D]/70 p-3 text-xs">
                  <div className="flex justify-between text-slate-400">
                    <strong className="text-blue-300">{r.author}</strong>
                    <span>{new Date(r.created_at).toLocaleString()}</span>
                  </div>
                  <p className="mt-1 text-sm text-slate-100">{r.message}</p>
                </div>
              ))}
            </div>
            <form onSubmit={handleReply} className="flex gap-2">
              <input
                className={inputCls}
                value={replyMsg}
                onChange={(e) => setReplyMsg(e.target.value)}
                placeholder="Write a reply…"
              />
              <button type="submit" className={btnPrimary}>
                <Send size={14} /> Reply
              </button>
            </form>
          </div>
        </Modal>
      )}
    </Page>
  );
}
