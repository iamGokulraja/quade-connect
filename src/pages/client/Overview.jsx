import { Link } from "react-router-dom";
import { ArrowRight, CalendarClock, Clock3, FolderKanban, Plus, Send, Sparkles } from "lucide-react";

import { useMe } from "../../hooks/queries";
import { dueText, daysUntil, overviewById, useClientOverview, useClientRequests } from "../../hooks/client";
import { Badge, Card, Empty, ErrorBox, Loading, Page, StatCard, StatGrid, btnPrimary } from "../../components/ui";

// Client home: where everything stands and what is coming up.
export default function Overview() {
  const { data: me } = useMe();
  const reqQ = useClientRequests();
  const liveQ = useClientOverview();
  const requests = reqQ.data || [];
  const live = overviewById(liveQ.data);

  const active = requests.filter((r) => live[r.id] && live[r.id].stage !== "Completed");
  const waiting = requests.filter((r) => r.status === "submitted" || r.status === "under_review");
  const upcoming = requests.filter((r) => r.status !== "rejected" && live[r.id]?.stage !== "Completed" && daysUntil(r.due_date) !== null)
    .sort((a, b) => a.due_date.localeCompare(b.due_date)).slice(0, 5);
  const first = (me?.full_name || "").split(" ")[0];
  const complete = requests.filter((r) => live[r.id]?.stage === "Completed" || r.status === "completed").length;
  const progressItems = requests.filter((r) => live[r.id] && live[r.id].stage !== "Completed").slice(0, 4);

  return (
    <Page eyebrow="Client workspace" title={first ? `Welcome back, ${first}` : "Overview"} subtitle="Everything about your projects in one place."
      actions={<Link to="/client/new" className={btnPrimary}><Plus size={17} /> New request</Link>}>
      <ErrorBox error={reqQ.error} />
      <section className="relative mb-6 overflow-hidden rounded-2xl border border-blue-400/20 bg-gradient-to-br from-[#162a49] via-[#111c32] to-[#111c32] p-5 sm:p-7">
        <div className="pointer-events-none absolute -right-10 -top-16 h-52 w-52 rounded-full bg-blue-500/10 blur-3xl" />
        <div className="relative flex flex-wrap items-center justify-between gap-5">
          <div className="max-w-2xl">
            <div className="mb-3 inline-flex items-center gap-2 rounded-full border border-sky-300/20 bg-sky-300/[0.08] px-3 py-1 text-xs font-semibold text-sky-200"><Sparkles size={14} /> Client project hub</div>
            <h2 className="text-xl font-semibold text-white sm:text-2xl">Your work, clearly in view.</h2>
            <p className="mt-2 text-sm leading-6 text-slate-300">Track project progress, review delivered drawings, and see what needs your attention from one workspace.</p>
          </div>
          <Link to="/client/projects" className="inline-flex items-center gap-2 rounded-lg border border-slate-600 bg-slate-950/20 px-4 py-2.5 text-sm font-semibold text-slate-100 transition hover:border-blue-400/50 hover:bg-blue-500/10">View projects <ArrowRight size={16} /></Link>
        </div>
      </section>
      <StatGrid>
        <StatCard label="Total requests" value={requests.length} tone="blue" loading={reqQ.isLoading} />
        <StatCard label="Waiting for review" value={waiting.length} tone="amber" loading={reqQ.isLoading} />
        <StatCard label="In progress" value={active.length} tone="violet" loading={reqQ.isLoading || liveQ.isLoading} />
        <StatCard label="Completed" value={complete} tone="cyan" loading={reqQ.isLoading || liveQ.isLoading} />
        <StatCard label="Approved drawings" value={(liveQ.data || []).reduce((n, o) => n + (o.drawings_approved || 0), 0)} tone="emerald" loading={liveQ.isLoading} />
      </StatGrid>

      {reqQ.isLoading ? <Loading /> : requests.length === 0 ? (
        <Card><Empty icon={FolderKanban} title="No requests yet" text="Submit your first project and our team will review it." /></Card>
      ) : (
        <div className="grid gap-5 lg:grid-cols-[1.2fr_0.8fr]">
          <Card title="Project progress" subtitle="Live delivery progress from your project teams" actions={<Link to="/client/projects" className="text-xs font-semibold text-sky-400 hover:text-sky-300">All projects</Link>}>
            {progressItems.length === 0 ? <Empty icon={Clock3} title="Nothing in progress yet" text="Once a request is accepted and work begins, live progress will appear here." /> : (
              <ul className="grid gap-3 p-4 sm:grid-cols-2">
                {progressItems.map((r) => { const o = live[r.id]; return (
                  <li key={r.id} className="rounded-xl border border-slate-700/70 bg-[#0D172A]/70 p-4 transition-colors hover:border-slate-600">
                    <div className="flex items-start justify-between gap-3"><p className="min-w-0 truncate font-semibold text-white">{r.name}</p><Badge status={r.status} label={o.stage} /></div>
                    <div className="mt-4 flex items-center justify-between text-xs"><span className="text-slate-400">Overall progress</span><span className="font-bold text-white">{o.percent}%</span></div>
                    <div className="mt-2 h-2 overflow-hidden rounded-full bg-slate-800"><div className="h-full rounded-full bg-gradient-to-r from-sky-500 to-emerald-400 transition-[width] duration-500" style={{ width: `${Math.max(0, Math.min(100, o.percent || 0))}%` }} /></div>
                    <p className="mt-3 text-xs leading-5 text-slate-400">{o.tasks_done}/{o.tasks_total} tasks · {o.drawings_approved}/{o.drawings_total} drawings approved</p>
                    {o.manager && <p className="mt-1 truncate text-xs text-slate-500">Project Manager: {o.manager}</p>}
                  </li>
                ); })}
              </ul>
            )}
          </Card>

          <Card title="Coming up" subtitle="Nearest due dates">
            {upcoming.length === 0 ? <Empty icon={CalendarClock} title="No due dates" text="Add a due date to a request to see it here." /> : (
              <ul className="divide-y divide-slate-700/60">
                {upcoming.map((r) => { const n = daysUntil(r.due_date); return (
                  <li key={r.id} className="flex items-center justify-between gap-3 p-4">
                    <p className="min-w-0 truncate text-sm font-medium text-white">{r.name}</p>
                    <span className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-semibold ${n < 0 ? "bg-red-500/15 text-red-300" : n <= 7 ? "bg-amber-500/15 text-amber-300" : "bg-slate-700/60 text-slate-300"}`}>{dueText(r.due_date)}</span>
                  </li>
                ); })}
              </ul>
            )}
          </Card>

          {waiting.length > 0 && (
            <Card title="Waiting for our review" className="lg:col-span-2">
              <ul className="divide-y divide-slate-700/60">
                {waiting.map((r) => <li key={r.id} className="flex items-center justify-between gap-3 p-4"><span className="flex min-w-0 items-center gap-2 text-sm text-white"><Send size={14} className="shrink-0 text-amber-400" /><span className="truncate">{r.name}</span></span><Badge status={r.status} label={r.status.replace(/_/g, " ")} /></li>)}
              </ul>
            </Card>
          )}
        </div>
      )}
    </Page>
  );
}
