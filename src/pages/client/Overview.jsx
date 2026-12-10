import { useMemo } from "react";
import { Link } from "react-router-dom";
import { ArrowRight, CalendarClock, CheckCircle2, Clock3, FileCheck2, FolderKanban, Plus, RefreshCw, RotateCcw, Send } from "lucide-react";
import { useQuery } from "@tanstack/react-query";

import { supabase } from "../../lib/supabaseClient";
import { useMe } from "../../hooks/queries";
import { daysUntil, dueText, overviewById, useClientOverview, useClientRequests } from "../../hooks/client";
import { Badge, Card, Empty, ErrorBox, Loading, Page, StatCard, StatGrid, btnPrimary } from "../../components/ui";

const percent = (value) => Math.max(0, Math.min(100, Number(value) || 0));

// Client landing page follows the ZIP's KPI → progress chart → project cards pattern,
// using only the authenticated client's live request, delivery, and overview data.
export default function Overview() {
  const { data: me } = useMe();
  const requestsQ = useClientRequests();
  const liveQ = useClientOverview();
  const requests = requestsQ.data || [];
  const live = overviewById(liveQ.data);
  const liveProjectIds = useMemo(() => [...new Set((liveQ.data || []).map((row) => row.project_id).filter(Boolean))], [liveQ.data]);
  const deliveryQ = useQuery({
    queryKey: ["client-dashboard-deliveries", liveProjectIds],
    enabled: liveProjectIds.length > 0,
    refetchInterval: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.from("project_deliveries").select("id,project_id,drawing_id,folder_name,status,updated_at")
        .in("project_id", liveProjectIds).order("updated_at", { ascending: false });
      if (error) throw error;
      return data || [];
    },
  });

  const waiting = requests.filter((request) => ["submitted", "under_review"].includes(request.status));
  const active = requests.filter((request) => live[request.id] && live[request.id].stage !== "Completed");
  const completed = requests.filter((request) => live[request.id]?.stage === "Completed" || request.status === "completed");
  const upcoming = requests.filter((request) => request.status !== "rejected" && live[request.id]?.stage !== "Completed" && daysUntil(request.due_date) !== null)
    .sort((a, b) => a.due_date.localeCompare(b.due_date)).slice(0, 4);
  const deliveries = deliveryQ.data || [];
  const awaitingClient = deliveries.filter((delivery) => delivery.status === "submitted_to_client");
  const needsChanges = deliveries.filter((delivery) => delivery.status === "client_rework_requested");
  const chartProjects = requests.filter((request) => live[request.id]);
  const average = chartProjects.length ? Math.round(chartProjects.reduce((sum, request) => sum + percent(live[request.id].percent), 0) / chartProjects.length) : 0;
  const first = (me?.full_name || "").split(" ")[0];
  const refresh = () => Promise.all([requestsQ.refetch(), liveQ.refetch(), deliveryQ.refetch()]);

  return (
    <Page eyebrow="Client workspace" title={first ? `Welcome back, ${first}` : "Overview"} subtitle="A live view of your projects, progress, and items that need your attention."
      actions={<div className="flex gap-2"><button type="button" onClick={refresh} className="inline-flex items-center gap-2 rounded-lg border border-slate-700 px-3 py-2.5 text-sm font-semibold text-slate-300 transition hover:border-slate-500 hover:bg-slate-800/70" aria-label="Refresh dashboard"><RefreshCw size={15} /> <span className="hidden sm:inline">Refresh</span></button><Link to="/client/new" className={btnPrimary}><Plus size={16} /> Submit New Project</Link></div>}>
      <ErrorBox error={requestsQ.error || liveQ.error || deliveryQ.error} />

      <StatGrid>
        <StatCard label="Total Projects" value={requests.length} tone="blue" loading={requestsQ.isLoading} />
        <StatCard label="Pending Review" value={waiting.length} tone="amber" loading={requestsQ.isLoading} />
        <StatCard label="In Progress" value={active.length} tone="violet" loading={requestsQ.isLoading || liveQ.isLoading} />
        <StatCard label="Awaiting Your Review" value={awaitingClient.length} tone="emerald" loading={deliveryQ.isLoading} />
        <StatCard label="Completed Projects" value={completed.length} tone="cyan" loading={requestsQ.isLoading || liveQ.isLoading} />
      </StatGrid>

      {requestsQ.isLoading ? <Loading text="Loading your project overview…" /> : requests.length === 0 ? (
        <Card><Empty icon={FolderKanban} title="No projects yet" text="Submit your first project to see its status and progress here." /></Card>
      ) : <>
        <Card title="Project Progress" subtitle="Progress reported by your project teams" className="mb-5" actions={<span className="text-xs text-slate-400">Average <strong className="ml-1 text-slate-200">{average}%</strong></span>}>
          {chartProjects.length === 0 ? <Empty icon={Clock3} title="Progress will appear when work begins" text="Submitted projects remain visible below while the team reviews them." /> : (
            <div className="overflow-x-auto px-4 pb-4 pt-5 sm:px-6">
              <div role="img" aria-label={`Project progress chart. Average progress ${average} percent.`} className="relative flex h-56 min-w-[560px] items-end gap-4 border-b border-l border-slate-700/80 px-4 sm:gap-7">
                {[25, 50, 75, 100].map((mark) => <div key={mark} className="pointer-events-none absolute inset-x-0 border-t border-dashed border-slate-700/50" style={{ bottom: `${mark}%` }}><span className="absolute -left-7 -top-2 text-[10px] text-slate-500">{mark}</span></div>)}
                {chartProjects.map((request) => {
                  const value = percent(live[request.id].percent);
                  const color = value >= 100 ? "from-emerald-500 to-emerald-300" : value < 20 ? "from-amber-500 to-amber-300" : "from-indigo-500 to-sky-400";
                  return <div key={request.id} title={`${request.name}: ${value}%`} className="relative z-[1] flex h-full min-w-14 flex-1 flex-col items-center justify-end">
                    <span className="mb-2 text-xs font-semibold text-slate-200">{value}%</span>
                    <div className={`w-full max-w-20 rounded-t-md bg-gradient-to-t ${color} transition-[height] duration-500`} style={{ height: `${Math.max(value, 3)}%` }} />
                    <span className="absolute -bottom-7 w-full truncate text-center text-[10px] text-slate-400" title={request.name}>{request.name}</span>
                  </div>;
                })}
              </div>
              <p className="mt-9 text-[11px] text-slate-500">Based on live task completion for projects assigned to your account.</p>
            </div>
          )}
        </Card>

        <div className="mb-5 flex items-center justify-between gap-3"><div><h2 className="text-lg font-semibold text-white">Your Projects</h2><p className="mt-1 text-sm text-slate-400">Open a project to follow its workflow, files, and reviews.</p></div><Link to="/client/projects" className="inline-flex shrink-0 items-center gap-1.5 text-sm font-semibold text-sky-300 hover:text-sky-200">All projects <ArrowRight size={15} /></Link></div>
        <div className="mb-6 grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {requests.slice(0, 6).map((request) => {
            const project = live[request.id];
            const progress = project ? percent(project.percent) : 0;
            const deliveryReviewCount = deliveries.filter((delivery) => delivery.project_id === project?.project_id && delivery.status === "submitted_to_client").length;
            const reworkCount = deliveries.filter((delivery) => delivery.project_id === project?.project_id && delivery.status === "client_rework_requested").length;
            return <Link key={request.id} to="/client/projects" state={{ focusRequestId: request.id }} className="group rounded-xl border border-slate-700/70 bg-[#111C32] p-4 transition-colors hover:border-blue-500/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400">
              <div className="flex items-start justify-between gap-3"><div className="min-w-0"><h3 className="truncate font-semibold text-white group-hover:text-blue-200">{request.name}</h3><p className="mt-1 truncate text-xs text-slate-500">{request.due_date ? `Due ${new Date(`${request.due_date}T00:00:00`).toLocaleDateString()}` : "No due date"}</p></div><Badge status={request.status} label={project?.stage || request.status?.replaceAll("_", " ")} /></div>
              <div className="mt-4"><div className="mb-1.5 flex justify-between text-xs text-slate-400"><span>Progress</span><span className="font-semibold text-slate-200">{project ? `${progress}%` : "Not started"}</span></div><div className="h-1.5 overflow-hidden rounded-full bg-slate-800"><div className="h-full rounded-full bg-gradient-to-r from-indigo-500 to-sky-400 transition-[width] duration-500" style={{ width: `${progress}%` }} /></div></div>
              <div className="mt-4 grid grid-cols-3 gap-2 text-center text-[11px]"><MiniMetric label="Tasks" value={project ? `${project.tasks_done}/${project.tasks_total}` : "—"} /><MiniMetric label="QC approved" value={project ? `${project.drawings_approved}/${project.drawings_total}` : "—"} /><MiniMetric label="Review" value={deliveryReviewCount ? `${deliveryReviewCount} waiting` : reworkCount ? `${reworkCount} changes` : "Clear"} alert={deliveryReviewCount + reworkCount > 0} /></div>
              {deliveryReviewCount > 0 && <p className="mt-3 inline-flex items-center gap-1.5 text-xs font-medium text-emerald-300"><CheckCircle2 size={13} /> Ready for your review</p>}
              {reworkCount > 0 && <p className="mt-3 inline-flex items-center gap-1.5 text-xs font-medium text-amber-300"><RotateCcw size={13} /> Team is waiting on requested changes</p>}
            </Link>;
          })}
        </div>

        <div className="grid gap-5 lg:grid-cols-2">
          <Card title="Ready for your review" subtitle="Project folders submitted to you for approval">
            {deliveryQ.isLoading ? <Loading text="Checking project reviews…" /> : awaitingClient.length === 0 ? <Empty icon={FileCheck2} title="Nothing waiting for review" text="When your team submits a project folder, it will appear here." /> : <ul className="divide-y divide-slate-700/60">{awaitingClient.slice(0, 5).map((delivery) => {
              const request = requests.find((item) => live[item.id]?.project_id === delivery.project_id);
              return <li key={delivery.id} className="flex items-center justify-between gap-3 py-3"><span className="min-w-0"><span className="block truncate text-sm font-medium text-white">{delivery.folder_name || "Project folder"}</span><span className="block truncate text-xs text-slate-500">{request?.name || "Project"}</span></span><Link to="/client/projects" state={{ focusRequestId: request?.id }} className="shrink-0 rounded-lg border border-emerald-500/30 px-3 py-1.5 text-xs font-semibold text-emerald-200 hover:bg-emerald-500/10">Open project</Link></li>;
            })}</ul>}
          </Card>

          <Card title="Coming up" subtitle="Nearest project due dates">
            {upcoming.length === 0 ? <Empty icon={CalendarClock} title="No upcoming due dates" text="Project dates will show here when they are available." /> : <ul className="divide-y divide-slate-700/60">{upcoming.map((request) => {
              const remaining = daysUntil(request.due_date);
              return <li key={request.id} className="flex items-center justify-between gap-3 py-3"><span className="flex min-w-0 items-center gap-2"><CalendarClock size={15} className="shrink-0 text-slate-500" /><span className="truncate text-sm font-medium text-white">{request.name}</span></span><span className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-semibold ${remaining < 0 ? "bg-red-500/15 text-red-300" : remaining <= 7 ? "bg-amber-500/15 text-amber-300" : "bg-slate-700/60 text-slate-300"}`}>{dueText(request.due_date)}</span></li>;
            })}</ul>}
          </Card>
        </div>
        {needsChanges.length > 0 && <Card title="Updates needed" subtitle="A project folder has been returned with a request for changes" className="mt-5"><ul className="divide-y divide-slate-700/60">{needsChanges.slice(0, 4).map((delivery) => {
          const request = requests.find((item) => live[item.id]?.project_id === delivery.project_id);
          return <li key={delivery.id} className="flex flex-wrap items-center justify-between gap-3 py-3"><span className="min-w-0"><span className="block truncate text-sm font-medium text-white">{delivery.folder_name || "Project folder"}</span><span className="block text-xs text-slate-500">{request?.name || "Project"} · Updated {delivery.updated_at ? new Date(delivery.updated_at).toLocaleString() : "recently"}</span></span><Link to="/client/projects" state={{ focusRequestId: request?.id }} className="inline-flex items-center gap-1 text-xs font-semibold text-amber-200 hover:text-amber-100"><Send size={13} /> View project</Link></li>;
        })}</ul></Card>}
      </>}
    </Page>
  );
}

function MiniMetric({ label, value, alert = false }) {
  return <div className="min-w-0 rounded-lg border border-slate-800 bg-[#0D172A] px-2 py-2"><p className="truncate text-slate-500">{label}</p><p className={`mt-1 truncate font-semibold ${alert ? "text-amber-300" : "text-slate-100"}`}>{value}</p></div>;
}
