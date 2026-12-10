import { useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  AlertTriangle,
  Award,
  BarChart3,
  Clock,
  RefreshCw,
  ShieldAlert,
  TrendingUp,
  Trophy,
  Users,
} from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { supabase } from "../../lib/supabaseClient";
import { ERROR_CATEGORIES } from "../../lib/qcFormula";
import { ErrorBox, Loading, Page } from "../../components/ui";

const PIE_COLORS = ["#f43f5e", "#f59e0b", "#6366f1", "#06b6d4", "#a855f7", "#10b981", "#ec4899", "#64748b"];
const TOOLTIP_STYLE = {
  backgroundColor: "#0D172A",
  borderColor: "#334155",
  borderRadius: "10px",
  fontSize: "12px",
  color: "#f8fafc",
};

export default function Analytics() {
  const queryClient = useQueryClient();

  const analyticsQ = useQuery({
    queryKey: ["admin-executive-analytics"],
    staleTime: 60_000,
    queryFn: async () => {
      const [projRes, taskRes, assigneesRes, peopleRes, qcRevRes, qcPdfRes, woRes] = await Promise.all([
        supabase.from("projects").select("id,name,status,due_date"),
        supabase.from("tasks").select("id,project_id,status,estimated_hours,actual_hours,assigned_to"),
        supabase.from("task_assignees").select("task_id,user_id"),
        supabase.from("profiles").select("id,full_name,email,role,is_active"),
        supabase.from("qc_pdf_reviews").select("*"),
        supabase.from("qc_pdfs").select("id,project_id,assigned_engineer_id,latest_status"),
        supabase.from("engineering_work_orders").select("id,project_id,eng_estimated_hours,eng_actual_hours,qc_estimated_hours,qc_actual_hours,status,qc_status"),
      ]);

      if (projRes.error) throw projRes.error;
      if (taskRes.error) throw taskRes.error;
      if (peopleRes.error) throw peopleRes.error;

      const projects = projRes.data || [];
      const tasks = taskRes.data || [];
      const assignees = !assigneesRes.error ? assigneesRes.data || [] : [];
      const people = peopleRes.data || [];
      const qcReviews = !qcRevRes.error ? qcRevRes.data || [] : [];
      const qcPdfs = !qcPdfRes.error ? qcPdfRes.data || [] : [];
      const workOrders = !woRes.error ? woRes.data || [] : [];

      return { projects, tasks, assignees, people, qcReviews, qcPdfs, workOrders };
    },
  });

  const computed = useMemo(() => {
    const raw = analyticsQ.data;
    if (!raw) return null;

    const { projects, tasks, assignees, people, qcReviews, qcPdfs, workOrders } = raw;
    const ownerMap = new Map();
    assignees.forEach((a) => ownerMap.set(a.task_id, [...(ownerMap.get(a.task_id) || []), a.user_id]));

    let totalEst = 0;
    let totalAct = 0;
    const byProject = new Map(
      projects.map((p) => [p.id, { project_id: p.id, name: p.name, estimated_hours: 0, actual_hours: 0 }])
    );

    tasks.forEach((t) => {
      const est = Number(t.estimated_hours || 0);
      const act = Number(t.actual_hours || 0);
      totalEst += est;
      totalAct += act;
      const row = byProject.get(t.project_id);
      if (row) {
        row.estimated_hours += est;
        row.actual_hours += act;
      }
    });

    workOrders.forEach((wo) => {
      const est = Number(wo.eng_estimated_hours || 0) + Number(wo.qc_estimated_hours || 0);
      const act = Number(wo.eng_actual_hours || 0) + Number(wo.qc_actual_hours || 0);
      totalEst += est;
      totalAct += act;
      const row = byProject.get(wo.project_id);
      if (row) {
        row.estimated_hours += est;
        row.actual_hours += act;
      }
    });

    const projectProfitability = [...byProject.values()]
      .filter((p) => p.estimated_hours > 0 || p.actual_hours > 0)
      .sort((a, b) => Math.max(b.estimated_hours, b.actual_hours) - Math.max(a.estimated_hours, a.actual_hours))
      .slice(0, 10)
      .map((p) => ({
        name: p.name.length > 18 ? `${p.name.slice(0, 16)}…` : p.name,
        fullName: p.name,
        estimated_hours: Number(p.estimated_hours.toFixed(1)),
        actual_hours: Number(p.actual_hours.toFixed(1)),
      }));

    const efficiencyRatio = totalAct > 0 ? Math.min(200, (totalEst / totalAct) * 100) : totalEst > 0 ? 100 : 0;
    const netVariance = Number((totalEst - totalAct).toFixed(1));

    const totalPdfs = qcPdfs.length;
    const reworkPdfs = qcPdfs.filter((p) => p.latest_status === "rework_requested").length;
    const rejectionRate = totalPdfs > 0 ? (reworkPdfs / totalPdfs) * 100 : 0;

    const errorBreakdown = ERROR_CATEGORIES.map((c) => ({
      name: c.label,
      value: qcReviews.reduce((sum, r) => sum + Number(r[c.key] || 0), 0),
    }))
      .filter((item) => item.value > 0)
      .sort((a, b) => b.value - a.value)
      .slice(0, 8);

    // Engineer / Staff Performance Leaderboard
    const staffStats = new Map();
    people
      .filter((p) => p.is_active !== false && ["employee", "team_lead", "project_manager"].includes(p.role))
      .forEach((p) => {
        staffStats.set(p.id, {
          id: p.id,
          name: p.full_name || p.email,
          role: p.role,
          completed: 0,
          totalTasks: 0,
          hoursLogged: 0,
          qcErrors: 0,
          reworkCount: 0,
        });
      });

    tasks.forEach((t) => {
      const owners = new Set([t.assigned_to, ...(ownerMap.get(t.id) || [])].filter(Boolean));
      owners.forEach((uid) => {
        const s = staffStats.get(uid);
        if (!s) return;
        s.totalTasks += 1;
        if (t.status === "completed") s.completed += 1;
        s.hoursLogged += Number(t.actual_hours || 0);
      });
    });

    const pdfOwner = new Map(qcPdfs.map((p) => [p.id, p.assigned_engineer_id]));
    qcPdfs.forEach((p) => {
      const s = staffStats.get(p.assigned_engineer_id);
      if (s && p.latest_status === "rework_requested") s.reworkCount += 1;
    });
    qcReviews.forEach((r) => {
      const uid = r.assigned_engineer_id || pdfOwner.get(r.pdf_id);
      const s = staffStats.get(uid);
      if (s) s.qcErrors += Number(r.basic_errors || 0) + Number(r.critical_errors || 0);
    });

    const leaderboard = [...staffStats.values()]
      .sort((a, b) => b.completed - a.completed || b.hoursLogged - a.hoursLogged)
      .slice(0, 20);

    const topPerformerId = leaderboard.find((s) => s.completed > 0 || s.hoursLogged > 0)?.id || null;
    const mostReworkId = [...leaderboard].sort((a, b) => b.reworkCount - a.reworkCount).find((s) => s.reworkCount > 0)?.id || null;

    return {
      totalEst,
      totalAct,
      efficiencyRatio,
      netVariance,
      totalPdfs,
      reworkPdfs,
      rejectionRate,
      projectProfitability,
      errorBreakdown,
      leaderboard,
      topPerformerId,
      mostReworkId,
    };
  }, [analyticsQ.data]);

  const efficiencyColor =
    !computed || computed.totalAct === 0
      ? "text-slate-300"
      : computed.efficiencyRatio >= 90
      ? "text-emerald-400"
      : computed.efficiencyRatio < 80
      ? "text-rose-400"
      : "text-amber-400";

  return (
    <Page
      eyebrow="Executive Analytics"
      title="Profitability & Quality Telemetry"
      subtitle="Live aggregations across projects, tasks, engineering work orders, and QC reviews."
      actions={
        <button
          type="button"
          onClick={() => queryClient.invalidateQueries({ queryKey: ["admin-executive-analytics"] })}
          disabled={analyticsQ.isFetching}
          className="inline-flex items-center gap-2 rounded-xl border border-slate-700 bg-[#111C32] px-4 py-2.5 text-sm font-medium text-slate-300 hover:border-blue-500/50 hover:text-white disabled:opacity-50"
        >
          <RefreshCw size={15} className={analyticsQ.isFetching ? "animate-spin" : ""} /> Refresh Data
        </button>
      }
    >
      <ErrorBox error={analyticsQ.error} />
      {analyticsQ.isLoading || !computed ? (
        <Loading text="Aggregating operational analytics…" />
      ) : (
        <div className="space-y-6">
          {/* Row 1: 4 Executive KPI Cards */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-2xl border border-slate-700/70 bg-[#111C32] p-5">
              <div className="flex items-center justify-between text-xs font-semibold uppercase tracking-wider text-slate-400">
                <span>Project Efficiency</span>
                <TrendingUp size={16} className="text-indigo-400" />
              </div>
              <div className={`mt-3 font-mono text-3xl font-bold ${efficiencyColor}`}>
                {computed.efficiencyRatio.toFixed(1)}%
              </div>
              <p className="mt-2 text-xs text-slate-400">Est / Actual hours ratio</p>
            </div>

            <div className="rounded-2xl border border-slate-700/70 bg-[#111C32] p-5">
              <div className="flex items-center justify-between text-xs font-semibold uppercase tracking-wider text-slate-400">
                <span>Total Est. Hours</span>
                <Clock size={16} className="text-cyan-400" />
              </div>
              <div className="mt-3 font-mono text-3xl font-bold text-white">
                {computed.totalEst.toFixed(1)}h
              </div>
              <p className="mt-2 text-xs text-slate-400">
                Across {computed.projectProfitability.length} tracked project(s)
              </p>
            </div>

            <div className="rounded-2xl border border-slate-700/70 bg-[#111C32] p-5">
              <div className="flex items-center justify-between text-xs font-semibold uppercase tracking-wider text-slate-400">
                <span>Total Actual Hours</span>
                <Activity size={16} className="text-emerald-400" />
              </div>
              <div className="mt-3 font-mono text-3xl font-bold text-white">
                {computed.totalAct.toFixed(1)}h
              </div>
              <p className="mt-2 text-xs text-slate-400">
                Variance:{" "}
                <span className={`font-mono font-semibold ${computed.netVariance >= 0 ? "text-emerald-400" : "text-rose-400"}`}>
                  {computed.netVariance >= 0 ? `+${computed.netVariance}h` : `${computed.netVariance}h`}
                </span>
              </p>
            </div>

            <div className="rounded-2xl border border-slate-700/70 bg-[#111C32] p-5">
              <div className="flex items-center justify-between text-xs font-semibold uppercase tracking-wider text-slate-400">
                <span>QC Rework Rate</span>
                <ShieldAlert size={16} className="text-rose-400" />
              </div>
              <div className={`mt-3 font-mono text-3xl font-bold ${computed.rejectionRate > 20 ? "text-rose-400" : computed.rejectionRate > 0 ? "text-amber-400" : "text-emerald-400"}`}>
                {computed.rejectionRate.toFixed(1)}%
              </div>
              <p className="mt-2 text-xs text-slate-400">
                {computed.reworkPdfs} / {computed.totalPdfs} PDFs flagged for rework
              </p>
            </div>
          </div>

          {/* Row 2: Recharts BarChart & PieChart */}
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            <div className="rounded-2xl border border-slate-700/70 bg-[#111C32] p-5 lg:col-span-7">
              <div className="mb-4 flex items-center gap-2">
                <BarChart3 size={18} className="text-indigo-400" />
                <div>
                  <h2 className="text-base font-semibold text-white">Project Budgeted vs. Actual Hours</h2>
                  <p className="text-xs text-slate-400">Comparing estimated hours against logged execution hours</p>
                </div>
              </div>
              {computed.projectProfitability.length === 0 ? (
                <div className="grid h-64 place-items-center text-sm text-slate-500">No project hours recorded yet.</div>
              ) : (
                <div className="h-72 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={computed.projectProfitability}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                      <XAxis dataKey="name" stroke="#94a3b8" fontSize={11} />
                      <YAxis stroke="#94a3b8" fontSize={11} />
                      <Tooltip contentStyle={TOOLTIP_STYLE} />
                      <Legend wrapperStyle={{ fontSize: "12px" }} />
                      <Bar dataKey="estimated_hours" name="Estimated Hours" fill="#6366f1" radius={[4, 4, 0, 0]} />
                      <Bar dataKey="actual_hours" name="Actual Hours" fill="#10b981" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </div>

            <div className="rounded-2xl border border-slate-700/70 bg-[#111C32] p-5 lg:col-span-5">
              <div className="mb-4 flex items-center gap-2">
                <ShieldAlert size={18} className="text-rose-400" />
                <div>
                  <h2 className="text-base font-semibold text-white">Top QC Error Categories</h2>
                  <p className="text-xs text-slate-400">Distribution of recorded drawing review errors</p>
                </div>
              </div>
              {computed.errorBreakdown.length === 0 ? (
                <div className="grid h-64 place-items-center text-sm text-slate-500">No QC errors recorded yet.</div>
              ) : (
                <div className="h-72 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <PieChart>
                      <Pie data={computed.errorBreakdown} dataKey="value" nameKey="name" cx="50%" cy="50%" innerRadius={48} outerRadius={86} paddingAngle={2}>
                        {computed.errorBreakdown.map((entry, idx) => (
                          <Cell key={entry.name} fill={PIE_COLORS[idx % PIE_COLORS.length]} />
                        ))}
                      </Pie>
                      <Tooltip contentStyle={TOOLTIP_STYLE} />
                      <Legend wrapperStyle={{ fontSize: "11px" }} />
                    </PieChart>
                  </ResponsiveContainer>
                </div>
              )}
            </div>
          </div>

          {/* Row 3: Staff Performance Leaderboard */}
          <div className="overflow-hidden rounded-2xl border border-slate-700/70 bg-[#111C32]">
            <div className="flex items-center justify-between border-b border-slate-700/70 px-5 py-4">
              <div className="flex items-center gap-2">
                <Users size={18} className="text-blue-400" />
                <div>
                  <h2 className="text-base font-semibold text-white">Team Execution Leaderboard</h2>
                  <p className="text-xs text-slate-400">Live task throughput, logged hours, and QC quality indicators</p>
                </div>
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[700px] text-left text-sm">
                <thead className="bg-[#17243D] text-xs uppercase text-slate-400">
                  <tr>
                    <th className="px-5 py-3">Member</th>
                    <th className="px-5 py-3">Role</th>
                    <th className="px-5 py-3 text-right">Completed / Total</th>
                    <th className="px-5 py-3 text-right">Hours Logged</th>
                    <th className="px-5 py-3 text-right">QC Reworks / Errors</th>
                    <th className="px-5 py-3 text-right">Recognition</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-700/50">
                  {computed.leaderboard.map((row) => (
                    <tr key={row.id} className="hover:bg-blue-500/[0.04]">
                      <td className="px-5 py-3 font-medium text-white">{row.name}</td>
                      <td className="px-5 py-3 capitalize text-slate-400">{row.role.replaceAll("_", " ")}</td>
                      <td className="px-5 py-3 text-right font-mono text-slate-200">{row.completed} / {row.totalTasks}</td>
                      <td className="px-5 py-3 text-right font-mono text-slate-200">{row.hoursLogged.toFixed(1)}h</td>
                      <td className="px-5 py-3 text-right font-mono text-slate-300">{row.reworkCount} rework · {row.qcErrors} err</td>
                      <td className="px-5 py-3 text-right">
                        {row.id === computed.topPerformerId ? (
                          <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/15 px-2.5 py-0.5 text-xs font-semibold text-amber-300">
                            <Trophy size={12} /> MVP
                          </span>
                        ) : row.id === computed.mostReworkId ? (
                          <span className="inline-flex items-center gap-1 rounded-full border border-rose-500/30 bg-rose-500/15 px-2.5 py-0.5 text-xs font-semibold text-rose-300">
                            <AlertTriangle size={12} /> Needs Coaching
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-xs text-slate-400">
                            <Award size={12} className="text-blue-400" /> Active
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </Page>
  );
}
