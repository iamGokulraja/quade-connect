import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  ArrowRight,
  BarChart3,
  CheckCircle2,
  CheckSquare,
  ClipboardList,
  Clock3,
  Eye,
  FolderKanban,
  RefreshCw,
  Users,
} from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { supabase } from "../../lib/supabaseClient";
import { getEngineeringAdminSummary } from "../../lib/engineeringApi";

const today = () => {
  const date = new Date();
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
};

const TOOLTIP_STYLE = {
  backgroundColor: "#0D172A",
  borderColor: "#334155",
  borderRadius: "10px",
  fontSize: "12px",
  color: "#f8fafc",
};

function Dashboard() {
  const [stats, setStats] = useState({
    employees: 0,
    activeEmployees: 0,
    totalProjects: 0,
    ongoingProjects: 0,
    completedProjects: 0,
    delayedProjects: 0,
    pendingTasks: 0,
    overdueTasks: 0,
    present: 0,
    absent: 0,
    late: 0,
    pendingLeaves: 0,
    pendingRequests: 0,
    pendingQc: null,
    totalHours: 0,
  });

  const [projects, setProjects] = useState([]);
  const [taskProgressByProject, setTaskProgressByProject] = useState({});
  const [activities, setActivities] = useState([]);
  const [engineeringSummary, setEngineeringSummary] = useState(null);
  const [weeklyHours, setWeeklyHours] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const fetchDashboard = useCallback(async () => {
    setLoading(true);
    setError("");

    try {
      const currentDate = today();

      const [
        employeesResult,
        activeEmployeesResult,
        projectsResult,
        tasksResult,
        attendanceResult,
        leavesResult,
        activitiesResult,
        requestsResult,
      ] = await Promise.all([
        supabase
          .from("profiles")
          .select("id", { count: "exact", head: true })
          .in("role", ["employee", "project_manager", "team_lead"]),

        supabase
          .from("profiles")
          .select("id", { count: "exact", head: true })
          .in("role", ["employee", "project_manager", "team_lead"])
          .eq("is_active", true),

        supabase
          .from("projects")
          .select("id, name, status, priority, due_date, created_at, source_request_id")
          .order("created_at", { ascending: false }),

        supabase
          .from("tasks")
          .select("id, project_id, status, due_date, actual_hours"),

        supabase
          .from("attendance")
          .select("id, status")
          .eq("attendance_date", currentDate),

        supabase
          .from("leave_requests")
          .select("id", { count: "exact", head: true })
          .eq("status", "pending"),

        supabase
          .from("activity_logs")
          .select("id, action, description, created_at")
          .order("created_at", { ascending: false })
          .limit(6),

        supabase
          .from("client_project_requests")
          .select("id, status"),
      ]);

      const failed = [
        employeesResult,
        activeEmployeesResult,
        projectsResult,
        tasksResult,
        attendanceResult,
        leavesResult,
        activitiesResult,
      ].find((result) => result.error);

      if (failed) throw failed.error;

      const projectData = projectsResult.data || [];
      const taskData = tasksResult.data || [];
      const attendanceData = attendanceResult.data || [];
      const requestData = !requestsResult.error ? requestsResult.data || [] : [];
      const convertedIds = new Set(projectData.map((p) => p.source_request_id).filter(Boolean));
      const pendingRequests = requestData.filter(
        (r) => !convertedIds.has(r.id) && r.status !== "rejected"
      ).length;

      const progressMap = {};
      taskData.forEach((t) => {
        if (!t.project_id) return;
        const entry = (progressMap[t.project_id] ||= { total: 0, done: 0 });
        entry.total += 1;
        if (t.status?.toLowerCase() === "completed") entry.done += 1;
      });
      setTaskProgressByProject(progressMap);

      const completedProjects = projectData.filter(
        (project) => project.status?.toLowerCase() === "completed"
      ).length;

      const ongoingProjects = projectData.filter((project) =>
        ["in_progress", "in progress"].includes(project.status?.toLowerCase())
      ).length;

      const delayedProjects = projectData.filter((project) => {
        const status = project.status?.toLowerCase();
        return project.due_date && project.due_date < currentDate && status !== "completed";
      }).length;

      const pendingTasks = taskData.filter((task) =>
        ["pending", "in_progress", "review", "on_hold"].includes(task.status?.toLowerCase())
      ).length;

      const overdueTasks = taskData.filter(
        (task) =>
          task.due_date &&
          task.due_date < currentDate &&
          task.status?.toLowerCase() !== "completed"
      ).length;

      const dates = Array.from({ length: 7 }, (_, index) => {
        const value = new Date(`${currentDate}T12:00:00`);
        value.setDate(value.getDate() - (6 - index));
        return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`;
      });
      const [qcResult, worklogResult, engineeringResult] = await Promise.allSettled([
        supabase.from("qc_pdfs").select("id, latest_status"),
        supabase.from("task_worklogs").select("hours, log_date").gte("log_date", dates[0]).lte("log_date", dates[6]),
        getEngineeringAdminSummary(),
      ]);
      const qcRows = qcResult.status === "fulfilled" && !qcResult.value.error ? qcResult.value.data || [] : null;
      const logs = worklogResult.status === "fulfilled" && !worklogResult.value.error ? worklogResult.value.data || [] : [];
      const engineering = engineeringResult.status === "fulfilled" ? engineeringResult.value : null;
      setEngineeringSummary(engineering);
      const byDate = new Map(dates.map((day) => [day, 0]));
      logs.forEach((entry) => byDate.set(entry.log_date, (byDate.get(entry.log_date) || 0) + Number(entry.hours || 0)));
      const fallbackWeekly = dates.map((day) => ({
        date: day,
        day: new Date(`${day}T12:00:00`).toLocaleDateString(undefined, { weekday: "short" }),
        hours: Number((byDate.get(day) || 0).toFixed(1)),
      }));
      setWeeklyHours(
        (engineering?.weekly_hours || fallbackWeekly).map((d) => ({
          ...d,
          hours: Number(Number(d.hours || 0).toFixed(1)),
        }))
      );
      const pendingQcStatuses = ["pending", "in_progress", "rework_submitted", "re_review"];
      const pendingQc = qcRows?.filter((pdf) => pendingQcStatuses.includes(String(pdf.latest_status || "").toLowerCase())).length ?? null;

      setStats({
        employees: employeesResult.count || 0,
        activeEmployees: activeEmployeesResult.count || 0,
        totalProjects: projectData.length,
        ongoingProjects,
        completedProjects,
        delayedProjects,
        pendingTasks,
        overdueTasks,
        present: attendanceData.filter((item) => item.status === "present").length,
        absent: attendanceData.filter((item) => item.status === "absent").length,
        late: attendanceData.filter((item) => item.status === "late").length,
        pendingLeaves: leavesResult.count || 0,
        pendingRequests,
        pendingQc,
        totalHours: taskData.reduce((sum, task) => sum + Number(task.actual_hours || 0), 0) + Number(engineering?.total_hours || 0),
      });

      setProjects(projectData);
      setActivities(activitiesResult.data || []);
    } catch (err) {
      console.error("Dashboard loading error:", err);
      setError(err.message || "Unable to load dashboard data.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchDashboard();
  }, [fetchDashboard]);

  const cards = [
    { title: "Total Projects", value: stats.totalProjects, detail: `${stats.ongoingProjects} in progress · ${stats.completedProjects} completed`, icon: FolderKanban, color: "cyan" },
    { title: "Active Work Orders", value: engineeringSummary?.active_work_orders ?? "—", detail: engineeringSummary ? `${engineeringSummary.linked_project_count} projects with work orders` : "Work-order tables not yet configured", icon: ClipboardList, color: "violet" },
    { title: "Pending QC", value: stats.pendingQc ?? "—", detail: stats.pendingQc == null ? "QC records unavailable" : "Drawings awaiting or under review", icon: CheckCircle2, color: "amber" },
    { title: "Total Hours Logged", value: `${stats.totalHours.toFixed(1)}h`, detail: "Tasks & engineering time logs", icon: Clock3, color: "indigo" },
  ];

  const colorStyles = {
    cyan: "border-cyan-500/20 bg-cyan-500/10 text-cyan-400",
    indigo: "border-indigo-500/20 bg-indigo-500/10 text-indigo-400",
    violet: "border-violet-500/20 bg-violet-500/10 text-violet-400",
    amber: "border-amber-500/20 bg-amber-500/10 text-amber-400",
  };

  const statusStyle = (status) => {
    const value = (status || "").toLowerCase();
    if (value === "completed") return "bg-emerald-500/10 text-emerald-400 border border-emerald-500/20";
    if (value === "in_progress" || value === "in progress") return "bg-blue-500/10 text-blue-400 border border-blue-500/20";
    if (value === "on_hold" || value === "on hold") return "bg-amber-500/10 text-amber-400 border border-amber-500/20";
    return "bg-slate-500/10 text-slate-300 border border-slate-700";
  };

  const formatDate = (value) => (value ? new Date(value).toLocaleDateString() : "Not available");

  const statusBreakdown = [
    { name: "In Progress", value: Math.max(0, stats.ongoingProjects - stats.delayedProjects), color: "#6366f1" },
    { name: "Completed", value: stats.completedProjects, color: "#10b981" },
    { name: "Delayed", value: stats.delayedProjects, color: "#f59e0b" },
    {
      name: "Planned / Other",
      value: Math.max(
        0,
        stats.totalProjects -
          Math.max(0, stats.ongoingProjects - stats.delayedProjects) -
          stats.completedProjects -
          stats.delayedProjects
      ),
      color: "#06b6d4",
    },
  ].filter((item) => item.value > 0);

  return (
    <main className="min-h-screen bg-[#0B1120] p-4 text-slate-100 sm:p-5 md:p-8">
      {/* Header */}
      <header className="mb-7 flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
        <div>
          <p className="mb-2 text-xs font-semibold uppercase tracking-[0.2em] text-blue-400">
            Workspace Administration · Admin
          </p>
          <h1 className="text-2xl font-bold text-white md:text-3xl">
            Executive Operations Overview
          </h1>
          <p className="mt-2 text-sm text-slate-400">
            Live project, work-order, quality, attendance, and delivery telemetry.
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={fetchDashboard}
            disabled={loading}
            className="inline-flex items-center gap-2 rounded-xl border border-slate-700 bg-[#111C32] px-4 py-2.5 text-sm font-medium text-slate-300 transition hover:border-blue-500/50 hover:text-white disabled:opacity-50"
          >
            <RefreshCw size={15} className={loading ? "animate-spin" : ""} /> {loading ? "Refreshing…" : "Refresh"}
          </button>
          <Link
            to="/admin/analytics"
            className="inline-flex items-center gap-2 rounded-xl border border-cyan-500/30 bg-cyan-500/10 px-4 py-2.5 text-sm font-semibold text-cyan-300 transition hover:bg-cyan-500/20"
          >
            <BarChart3 size={15} /> Analytics Hub
          </Link>
          <Link
            to="/admin/projects"
            className="inline-flex items-center gap-2 rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-blue-500"
          >
            <FolderKanban size={15} /> Projects &amp; Requests <ArrowRight size={15} />
          </Link>
        </div>
      </header>

      {error && (
        <div className="mb-6 rounded-xl border border-red-500/30 bg-red-500/10 p-4 text-sm text-red-400">
          Unable to load dashboard: {error}
        </div>
      )}

      {/* Pending Client Intake Alert Banner (from P2 UX) */}
      {!loading && stats.pendingRequests > 0 && (
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-500/35 bg-amber-500/10 px-5 py-4">
          <div className="flex items-center gap-3">
            <CheckSquare size={20} className="shrink-0 text-amber-400" />
            <div>
              <p className="text-sm font-semibold text-amber-200">
                {stats.pendingRequests} Client Project Request{stats.pendingRequests === 1 ? "" : "s"} Pending Review
              </p>
              <p className="text-xs text-amber-300/80">
                Inspect submitted briefs and files, then allocate a Project Manager to kick off execution.
              </p>
            </div>
          </div>
          <Link
            to="/admin/projects"
            className="inline-flex items-center gap-1.5 rounded-xl bg-amber-500 px-4 py-2 text-xs font-bold text-slate-950 transition hover:bg-amber-400"
          >
            Open Intake Queue <ArrowRight size={14} />
          </Link>
        </div>
      )}

      {/* Statistics Cards */}
      <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {cards.map((card) => (
          <div
            key={card.title}
            className="rounded-2xl border border-slate-700/70 bg-[#111C32] p-5 shadow-sm transition duration-200 hover:-translate-y-0.5 hover:border-blue-500/40"
          >
            <div className="flex items-center justify-between">
              <p className="text-sm text-slate-400">{card.title}</p>
              <span className={`grid h-10 w-10 place-items-center rounded-xl border ${colorStyles[card.color]}`}>
                <card.icon size={18} aria-hidden="true" />
              </span>
            </div>
            <h2 className="mt-4 text-3xl font-bold text-white">{loading ? "..." : card.value}</h2>
            <p className="mt-2 text-xs text-slate-500">{card.detail}</p>
          </div>
        ))}
      </section>

      {/* Interactive Recharts Visualizations */}
      <section className="mt-6 grid grid-cols-1 gap-5 xl:grid-cols-2">
        <article className="rounded-2xl border border-slate-700/70 bg-[#111C32] p-5">
          <div className="mb-4 flex items-center justify-between">
            <div>
              <h2 className="text-base font-semibold text-white">Project Status Breakdown</h2>
              <p className="mt-1 text-xs text-slate-400">Live status distribution across all workspace projects.</p>
            </div>
            <span className="rounded-md border border-slate-700 bg-[#0D172A] px-2.5 py-1 text-xs font-mono text-slate-300">
              {stats.totalProjects} total
            </span>
          </div>
          {loading ? (
            <div className="h-60 animate-pulse rounded-xl bg-slate-800/50" />
          ) : statusBreakdown.length === 0 ? (
            <div className="grid h-60 place-items-center text-sm text-slate-500">No project status records yet.</div>
          ) : (
            <div className="grid items-center gap-4 sm:grid-cols-[1fr_180px]">
              <div className="h-60 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={statusBreakdown}
                      dataKey="value"
                      nameKey="name"
                      cx="50%"
                      cy="50%"
                      innerRadius={56}
                      outerRadius={88}
                      paddingAngle={3}
                    >
                      {statusBreakdown.map((entry) => (
                        <Cell key={entry.name} fill={entry.color} />
                      ))}
                    </Pie>
                    <Tooltip contentStyle={TOOLTIP_STYLE} />
                  </PieChart>
                </ResponsiveContainer>
              </div>
              <ul className="space-y-2.5 text-sm">
                {statusBreakdown.map((item) => (
                  <li key={item.name} className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-2 text-slate-300">
                      <span className="h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: item.color }} />
                      {item.name}
                    </span>
                    <strong className="font-mono text-white">{item.value}</strong>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </article>

        <article className="rounded-2xl border border-slate-700/70 bg-[#111C32] p-5">
          <div className="mb-4 flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-white">Weekly Hours Logged (Last 7 Days)</h2>
              <p className="mt-1 text-xs text-slate-400">Aggregated from engineering work-order &amp; task logs.</p>
            </div>
            <span className="rounded-md border border-indigo-500/20 bg-indigo-500/10 px-2.5 py-1 text-[11px] font-medium text-indigo-300">
              {engineeringSummary?.weekly_hours ? "Work-order logs" : "Task logs"}
            </span>
          </div>
          {loading ? (
            <div className="h-60 animate-pulse rounded-xl bg-slate-800/50" />
          ) : (
            <div className="h-60 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={weeklyHours}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                  <XAxis dataKey="day" stroke="#94a3b8" fontSize={12} />
                  <YAxis stroke="#94a3b8" fontSize={12} />
                  <Tooltip contentStyle={TOOLTIP_STYLE} />
                  <Bar dataKey="hours" name="Hours" fill="#6366f1" radius={[6, 6, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
          {engineeringSummary?.unlinked_project_count > 0 && (
            <p className="mt-2 text-xs text-slate-400">
              {engineeringSummary.unlinked_project_count} visible project(s) do not have work orders yet.
            </p>
          )}
        </article>
      </section>

      {/* Secondary Workforce & Task Telemetry Strip */}
      <section className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          { label: "Team Members", value: stats.employees, icon: Users, tone: "text-blue-300" },
          { label: "Active Members", value: stats.activeEmployees, icon: CheckCircle2, tone: "text-emerald-300" },
          { label: "Open Tasks", value: stats.pendingTasks, icon: ClipboardList, tone: "text-amber-300" },
          { label: "Overdue Tasks", value: stats.overdueTasks, icon: Clock3, tone: "text-rose-300" },
        ].map((item) => (
          <div key={item.label} className="flex items-center gap-3 rounded-xl border border-slate-700/60 bg-[#111C32] px-4 py-3.5">
            <item.icon size={18} className={item.tone} />
            <div>
              <p className="text-[11px] text-slate-400">{item.label}</p>
              <p className="mt-0.5 text-lg font-semibold text-white">{loading ? "…" : item.value}</p>
            </div>
          </div>
        ))}
      </section>

      {/* Attendance and Leave */}
      <section className="mt-6 grid grid-cols-1 gap-5 lg:grid-cols-2">
        <div className="rounded-2xl border border-slate-700/70 bg-[#111C32] p-6">
          <h2 className="text-lg font-semibold text-white">Today&apos;s Attendance</h2>
          <p className="mt-1 text-xs text-slate-400">Employee attendance summary for today</p>
          <div className="mt-5 grid grid-cols-3 gap-3">
            {[
              { label: "Present", value: stats.present, color: "text-emerald-400" },
              { label: "Absent", value: stats.absent, color: "text-red-400" },
              { label: "Late", value: stats.late, color: "text-amber-400" },
            ].map((item) => (
              <div key={item.label} className="rounded-xl border border-slate-800 bg-[#0D172A] p-4">
                <p className="text-xs text-slate-400">{item.label}</p>
                <p className={`mt-2 text-2xl font-bold ${item.color}`}>{loading ? "..." : item.value}</p>
              </div>
            ))}
          </div>
        </div>

        <div className="rounded-2xl border border-slate-700/70 bg-[#111C32] p-6">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-lg font-semibold text-white">Pending Leave Requests</h2>
              <p className="mt-1 text-xs text-slate-400">Requests awaiting HR or manager approval</p>
            </div>
            <Link to="/admin/leave" className="rounded-lg border border-slate-700 bg-[#0D172A] px-3 py-1.5 text-xs font-semibold text-blue-300 hover:border-blue-500/40">
              Manage Leave
            </Link>
          </div>
          <p className="mt-5 text-4xl font-bold text-white">{loading ? "..." : stats.pendingLeaves}</p>
          <p className="mt-2 text-xs text-slate-500">Pending requests across the organisation</p>
        </div>
      </section>

      {/* Recent Projects Table with Progress & Direct Workspace Link */}
      <section className="mt-6 overflow-hidden rounded-2xl border border-slate-700/70 bg-[#111C32]">
        <div className="flex flex-col justify-between gap-4 border-b border-slate-700/70 p-5 sm:flex-row sm:items-center">
          <div>
            <h2 className="text-lg font-semibold text-white">Project Overview</h2>
            <p className="mt-1 text-sm text-slate-400">Latest projects with live task completion and workspace access.</p>
          </div>
          <Link
            to="/admin/portfolio"
            className="rounded-xl border border-blue-500/30 bg-blue-600/10 px-4 py-2.5 text-center text-sm font-semibold text-blue-300 transition hover:bg-blue-600 hover:text-white"
          >
            Open Full Portfolio →
          </Link>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[700px] text-left text-sm">
            <thead className="bg-[#17243D] text-xs uppercase text-slate-400">
              <tr>
                <th className="px-5 py-3.5">Project Name</th>
                <th className="px-5 py-3.5">Status</th>
                <th className="px-5 py-3.5">Priority</th>
                <th className="px-5 py-3.5">Completion</th>
                <th className="px-5 py-3.5">Due Date</th>
                <th className="px-5 py-3.5 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-700/50">
              {loading ? (
                <tr>
                  <td colSpan={6} className="px-5 py-10 text-center text-slate-400">Loading projects…</td>
                </tr>
              ) : projects.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-5 py-10 text-center text-slate-400">No projects available yet.</td>
                </tr>
              ) : (
                projects.slice(0, 7).map((project) => {
                  const prog = taskProgressByProject[project.id];
                  const pct = prog?.total ? Math.round((prog.done / prog.total) * 100) : 0;
                  return (
                    <tr key={project.id} className="hover:bg-blue-500/[0.05]">
                      <td className="px-5 py-3.5 font-medium text-white">{project.name}</td>
                      <td className="px-5 py-3.5">
                        <span className={`rounded-full px-3 py-1 text-xs capitalize ${statusStyle(project.status)}`}>
                          {(project.status || "planned").replaceAll("_", " ")}
                        </span>
                      </td>
                      <td className="px-5 py-3.5 capitalize text-slate-300">{project.priority || "medium"}</td>
                      <td className="px-5 py-3.5">
                        <div className="flex items-center gap-2">
                          <div className="h-1.5 w-20 overflow-hidden rounded-full bg-slate-800">
                            <div className="h-full rounded-full bg-indigo-500" style={{ width: `${pct}%` }} />
                          </div>
                          <span className="font-mono text-xs text-slate-300">{pct}%</span>
                        </div>
                      </td>
                      <td className="px-5 py-3.5 text-slate-400">{formatDate(project.due_date)}</td>
                      <td className="px-5 py-3.5 text-right">
                        <Link
                          to={`/admin/projects/${project.id}`}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600/20 px-3 py-1.5 text-xs font-semibold text-blue-300 transition hover:bg-blue-600 hover:text-white"
                        >
                          <Eye size={13} /> Workspace
                        </Link>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Recent Activities */}
      <section className="mt-6 rounded-2xl border border-slate-700/70 bg-[#111C32] p-6">
        <h2 className="text-lg font-semibold text-white">Recent Activities</h2>
        <p className="mt-1 text-xs text-slate-400">Latest recorded activities in the workspace</p>
        <div className="mt-5 space-y-3">
          {loading ? (
            <p className="text-sm text-slate-400">Loading activities…</p>
          ) : activities.length === 0 ? (
            <p className="rounded-xl bg-[#17243D] p-5 text-sm text-slate-400">No activities recorded yet.</p>
          ) : (
            activities.map((activity) => (
              <div
                key={activity.id}
                className="flex flex-col justify-between gap-2 rounded-xl border border-slate-800 bg-[#0D172A] p-4 sm:flex-row sm:items-center"
              >
                <div>
                  <p className="text-sm font-medium text-white">{activity.action}</p>
                  <p className="mt-1 text-xs text-slate-400">{activity.description}</p>
                </div>
                <span className="shrink-0 text-xs text-slate-500">{formatDate(activity.created_at)}</span>
              </div>
            ))
          )}
        </div>
      </section>
    </main>
  );
}

export default Dashboard;
