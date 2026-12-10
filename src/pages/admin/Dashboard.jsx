
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowRight, CheckCircle2, ClipboardList, Clock3, FolderKanban, RefreshCw, Users } from "lucide-react";
import { supabase } from "../../lib/supabaseClient";
import { getEngineeringAdminSummary } from "../../lib/engineeringApi";

const today = () => {
  const date = new Date();
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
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
    pendingQc: null,
    totalHours: 0,
  });

  const [projects, setProjects] = useState([]);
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
      ] = await Promise.all([
        // Total employees, project managers and team leads
        supabase
          .from("profiles")
          .select("id", { count: "exact", head: true })
          .in("role", ["employee", "project_manager", "team_lead"]),

        // Active employees, project managers and team leads
        supabase
          .from("profiles")
          .select("id", { count: "exact", head: true })
          .in("role", ["employee", "project_manager", "team_lead"])
          .eq("is_active", true),

        supabase
          .from("projects")
          .select("id, name, status, due_date, created_at")
          .order("created_at", { ascending: false }),

        supabase
          .from("tasks")
          .select("id, status, due_date, actual_hours"),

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
      ]);

      const results = [
        employeesResult,
        activeEmployeesResult,
        projectsResult,
        tasksResult,
        attendanceResult,
        leavesResult,
        activitiesResult,
      ];

      const failed = results.find((result) => result.error);

      if (failed) {
        throw failed.error;
      }

      const projectData = projectsResult.data || [];
      const taskData = tasksResult.data || [];
      const attendanceData = attendanceResult.data || [];

      const completedProjects = projectData.filter(
        (project) => project.status?.toLowerCase() === "completed"
      ).length;

      const ongoingProjects = projectData.filter((project) =>
        ["in_progress", "in progress"].includes(
          project.status?.toLowerCase()
        )
      ).length;

      const delayedProjects = projectData.filter((project) => {
        const status = project.status?.toLowerCase();

        return (
          project.due_date &&
          project.due_date < currentDate &&
          status !== "completed"
        );
      }).length;

      const pendingTasks = taskData.filter((task) =>
        ["pending", "in_progress", "review", "on_hold"].includes(
          task.status?.toLowerCase()
        )
      ).length;

      const overdueTasks = taskData.filter(
        (task) =>
          task.due_date &&
          task.due_date < currentDate &&
          task.status?.toLowerCase() !== "completed"
      ).length;

      // Load optional sources without making the existing dashboard fail when
      // table access or the separate engineering database is unavailable.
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
      const fallbackWeekly = dates.map((day) => ({ date: day, day: new Date(`${day}T12:00:00`).toLocaleDateString(undefined, { weekday: "short" }), hours: byDate.get(day) || 0 }));
      setWeeklyHours(engineering?.weekly_hours || fallbackWeekly);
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
        present: attendanceData.filter(
          (item) => item.status === "present"
        ).length,
        absent: attendanceData.filter(
          (item) => item.status === "absent"
        ).length,
        late: attendanceData.filter(
          (item) => item.status === "late"
        ).length,
        pendingLeaves: leavesResult.count || 0,
        pendingQc,
        totalHours: taskData.reduce((sum, task) => sum + Number(task.actual_hours || 0), 0),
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
    { title: "Total Projects", value: stats.totalProjects, detail: "Visible in your workspace", icon: FolderKanban, color: "cyan" },
    { title: "Active Work Orders", value: engineeringSummary?.active_work_orders ?? "—", detail: engineeringSummary ? `${engineeringSummary.linked_project_count} linked · ${engineeringSummary.unlinked_project_count} unlinked` : "Engineering database not connected", icon: ClipboardList, color: "violet" },
    { title: "Pending QC", value: stats.pendingQc ?? "—", detail: stats.pendingQc == null ? "QC records unavailable" : "Awaiting or under review", icon: CheckCircle2, color: "amber" },
    { title: "Total Hours", value: engineeringSummary?.total_hours != null ? `${Number(engineeringSummary.total_hours).toFixed(1)}h` : `${stats.totalHours.toFixed(1)}h`, detail: engineeringSummary?.total_hours != null ? "Engineering time logged" : "Logged against QUADE tasks", icon: Clock3, color: "indigo" },
  ];

  const colorStyles = {
    blue: "border-blue-500/20 bg-blue-500/10 text-blue-400",
    emerald: "border-emerald-500/20 bg-emerald-500/10 text-emerald-400",
    cyan: "border-cyan-500/20 bg-cyan-500/10 text-cyan-400",
    indigo: "border-indigo-500/20 bg-indigo-500/10 text-indigo-400",
    violet: "border-violet-500/20 bg-violet-500/10 text-violet-400",
    red: "border-red-500/20 bg-red-500/10 text-red-400",
    amber: "border-amber-500/20 bg-amber-500/10 text-amber-400",
  };

  const statusStyle = (status) => {
    const value = (status || "").toLowerCase();

    if (value === "completed")
      return "bg-emerald-500/10 text-emerald-400";

    if (value === "in_progress" || value === "in progress")
      return "bg-blue-500/10 text-blue-400";

    if (value === "on_hold" || value === "on hold")
      return "bg-amber-500/10 text-amber-400";

    return "bg-slate-500/10 text-slate-400";
  };

  const formatDate = (value) => {
    if (!value) return "Not available";

    return new Date(value).toLocaleDateString();
  };

  const statusBreakdown = [
    { label: "In progress", value: Math.max(0, stats.ongoingProjects - stats.delayedProjects), color: "#6366f1" },
    { label: "Completed", value: stats.completedProjects, color: "#10b981" },
    { label: "Delayed", value: stats.delayedProjects, color: "#f59e0b" },
    { label: "Other", value: Math.max(0, stats.totalProjects - Math.max(0, stats.ongoingProjects - stats.delayedProjects) - stats.completedProjects - stats.delayedProjects), color: "#06b6d4" },
  ];
  let statusProgress = 0;
  const donutStops = stats.totalProjects > 0
    ? statusBreakdown.map((item) => {
      const start = statusProgress;
      statusProgress += (item.value / stats.totalProjects) * 100;
      return `${item.color} ${start}% ${statusProgress}%`;
    }).join(", ")
    : "#334155 0% 100%";
  const maxWeeklyHours = Math.max(1, ...weeklyHours.map((item) => Number(item.hours || 0)));

  return (
    <>
      <main className="min-h-screen bg-[#0B1120] p-4 text-slate-100 sm:p-5 md:p-8">

        {/* Header */}
        <header className="mb-8 flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
          <div>
            <p className="mb-2 text-xs font-semibold uppercase tracking-[0.2em] text-blue-400">
              Workspace Administration · Admin
            </p>

            <h1 className="text-2xl font-bold text-white md:text-3xl">
              Executive Operations Overview
            </h1>

            <p className="mt-2 text-sm text-slate-400">
              Live project, work-order, quality, and delivery indicators.
            </p>
          </div>

          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={fetchDashboard} disabled={loading} className="inline-flex items-center gap-2 rounded-xl border border-slate-700 bg-[#111C32] px-4 py-2.5 text-sm font-medium text-slate-300 transition hover:border-blue-500/50 hover:text-white disabled:opacity-50">
              <RefreshCw size={15} className={loading ? "animate-spin" : ""} /> {loading ? "Refreshing…" : "Refresh"}
            </button>
            <Link to="/admin/projects" className="inline-flex items-center gap-2 rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-blue-500">
              <FolderKanban size={15} /> Projects &amp; Requests <ArrowRight size={15} />
            </Link>
          </div>
        </header>

        {error && (
          <div className="mb-6 rounded-xl border border-red-500/30 bg-red-500/10 p-4 text-sm text-red-400">
            Unable to load dashboard: {error}
          </div>
        )}

        {/* Statistics Cards */}
        <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {cards.map((card) => (
            <div
              key={card.title}
              className="rounded-xl border border-slate-700/70 bg-[#111827] p-5 shadow-sm transition duration-200 hover:-translate-y-0.5 hover:border-blue-500/40"
            >
              <div className="flex items-center justify-between">
                <p className="text-sm text-slate-400">{card.title}</p>

                <span
                  className={`grid h-10 w-10 place-items-center rounded-xl border ${colorStyles[card.color]}`}
                >
                  <card.icon size={18} aria-hidden="true" />
                </span>
              </div>

              <h2 className="mt-5 text-3xl font-bold text-white">
                {loading ? "..." : card.value}
              </h2>

              <p className="mt-2 text-xs text-slate-500">
                {card.detail}
              </p>
            </div>
          ))}
        </section>

        <section className="mt-5 grid grid-cols-1 gap-4 xl:grid-cols-2">
          <article className="rounded-xl border border-slate-700/70 bg-[#111827] p-5">
            <div className="mb-5">
              <h2 className="text-base font-semibold text-white">Project Status Breakdown</h2>
              <p className="mt-1 text-xs text-slate-400">Current status across projects visible to your account.</p>
            </div>
            {loading ? <div className="h-56 animate-pulse rounded-lg bg-slate-800/50" /> : stats.totalProjects === 0 ? (
              <div className="grid h-56 place-items-center text-sm text-slate-500">No project status records yet.</div>
            ) : (
              <div className="grid min-h-56 items-center gap-6 sm:grid-cols-[minmax(180px,1fr)_minmax(160px,1fr)]">
                <div className="mx-auto grid h-44 w-44 place-items-center rounded-full" role="img" aria-label={statusBreakdown.map((item) => `${item.label}: ${item.value}`).join(", ")} style={{ background: `conic-gradient(${donutStops})` }}>
                  <div className="grid h-24 w-24 place-items-center rounded-full border border-slate-700 bg-[#111827] text-center"><span><strong className="block text-2xl text-white">{stats.totalProjects}</strong><span className="text-[10px] text-slate-500">projects</span></span></div>
                </div>
                <ul className="space-y-3">
                  {statusBreakdown.map((item) => <li key={item.label} className="flex items-center justify-between gap-3 text-sm"><span className="flex items-center gap-2 text-slate-400"><span className="h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: item.color }} />{item.label}</span><strong className="text-slate-200">{item.value}</strong></li>)}
                </ul>
              </div>
            )}
          </article>

          <article className="rounded-xl border border-slate-700/70 bg-[#111827] p-5">
            <div className="mb-5 flex flex-wrap items-start justify-between gap-2">
              <div><h2 className="text-base font-semibold text-white">Weekly Hours Logged</h2><p className="mt-1 text-xs text-slate-400">Hours recorded over the last 7 days.</p></div>
              <span className="rounded-md border border-indigo-500/20 bg-indigo-500/10 px-2 py-1 text-[10px] font-medium text-indigo-300">{engineeringSummary?.weekly_hours ? "Engineering" : "QUADE task logs"}</span>
            </div>
            {weeklyHours.length === 0 || weeklyHours.every((item) => !Number(item.hours || 0)) ? <div className="grid h-56 place-items-center text-sm text-slate-500">No hours logged this week.</div> : (
              <div className="flex h-56 items-end gap-2 border-b border-l border-slate-700/70 px-2 pb-0 pt-4 sm:gap-4" role="img" aria-label="Bar chart of hours logged for each of the last seven days">
                {weeklyHours.map((item) => {
                  const value = Number(item.hours || 0);
                  const height = value ? Math.max((value / maxWeeklyHours) * 100, 4) : 0;
                  return <div key={item.date || item.day} className="flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-2" title={`${item.day}: ${value.toFixed(1)} hours`}><div className="flex w-full flex-1 items-end"><div className="mx-auto w-full max-w-12 rounded-t-md bg-indigo-500 transition-[height] duration-500" style={{ height: `${height}%` }} /></div><span className="mb-2 text-[10px] text-slate-500 sm:text-xs">{item.day}</span></div>;
                })}
              </div>
            )}
            {engineeringSummary?.unlinked_project_count > 0 && <p className="mt-3 text-xs text-amber-300">Hours include linked projects only. {engineeringSummary.unlinked_project_count} project(s) still need mapping.</p>}
          </article>
        </section>

        <section className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
          {[
            { label: "Team members", value: stats.employees, icon: Users, tone: "text-blue-300" },
            { label: "Active members", value: stats.activeEmployees, icon: CheckCircle2, tone: "text-emerald-300" },
            { label: "Open tasks", value: stats.pendingTasks, icon: ClipboardList, tone: "text-amber-300" },
            { label: "Overdue tasks", value: stats.overdueTasks, icon: Clock3, tone: "text-rose-300" },
          ].map((item) => <div key={item.label} className="flex items-center gap-3 rounded-xl border border-slate-700/60 bg-[#0F192B] px-4 py-3"><item.icon size={17} className={item.tone} /><div><p className="text-[11px] text-slate-500">{item.label}</p><p className="mt-0.5 text-lg font-semibold text-slate-100">{loading ? "…" : item.value}</p></div></div>)}
        </section>

        {/* Attendance and Leave */}
        <section className="mt-7 grid grid-cols-1 gap-5 lg:grid-cols-2">

          <div className="rounded-2xl border border-slate-700/70 bg-[#111C32] p-6">
            <h2 className="text-lg font-semibold text-white">
              Today's Attendance
            </h2>

            <p className="mt-1 text-xs text-slate-400">
              Employee attendance summary for today
            </p>

            <div className="mt-6 grid grid-cols-3 gap-3">
              {[
                { label: "Present", value: stats.present, color: "text-emerald-400" },
                { label: "Absent", value: stats.absent, color: "text-red-400" },
                { label: "Late", value: stats.late, color: "text-amber-400" },
              ].map((item) => (
                <div key={item.label} className="rounded-xl bg-[#17243D] p-4">
                  <p className="text-xs text-slate-400">{item.label}</p>
                  <p className={`mt-3 text-2xl font-bold ${item.color}`}>
                    {loading ? "..." : item.value}
                  </p>
                </div>
              ))}
            </div>
          </div>

          <div className="rounded-2xl border border-slate-700/70 bg-[#111C32] p-6">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-lg font-semibold text-white">
                  Pending Leave Requests
                </h2>
                <p className="mt-1 text-xs text-slate-400">
                  Requests awaiting approval
                </p>
              </div>

              <span className="grid h-11 w-11 place-items-center rounded-xl border border-amber-500/20 bg-amber-500/10 text-xl text-amber-400">
                ◷
              </span>
            </div>

            <p className="mt-6 text-4xl font-bold text-white">
              {loading ? "..." : stats.pendingLeaves}
            </p>

            <p className="mt-2 text-xs text-slate-500">
              Pending requests across the organisation
            </p>
          </div>
        </section>

        {/* Project Overview Table */}
        <section className="mt-7 overflow-hidden rounded-2xl border border-slate-700/70 bg-[#111C32]">
          <div className="flex flex-col justify-between gap-4 border-b border-slate-700/70 p-5 sm:flex-row sm:items-center">
            <div>
              <h2 className="text-lg font-semibold text-white">
                Project Overview
              </h2>
              <p className="mt-1 text-sm text-slate-400">
                Latest projects created in your workspace.
              </p>
            </div>

            <Link
              to="/admin/projects"
              className="rounded-xl border border-blue-500/30 bg-blue-600/10 px-5 py-3 text-center text-sm font-semibold text-blue-400 hover:bg-blue-600 hover:text-white"
            >
              View All Projects →
            </Link>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full min-w-[650px] text-left text-sm">
              <thead className="bg-[#17243D] text-xs uppercase text-slate-400">
                <tr>
                  <th className="px-6 py-4">Project Name</th>
                  <th className="px-6 py-4">Due Date</th>
                  <th className="px-6 py-4">Status</th>
                  <th className="px-6 py-4">Created At</th>
                </tr>
              </thead>

              <tbody className="divide-y divide-slate-700/50">
                {loading ? (
                  <tr>
                    <td colSpan="4" className="px-6 py-10 text-center text-slate-400">
                      Loading projects...
                    </td>
                  </tr>
                ) : projects.length === 0 ? (
                  <tr>
                    <td colSpan="4" className="px-6 py-10 text-center text-slate-400">
                      No projects available yet.
                    </td>
                  </tr>
                ) : (
                  projects.slice(0, 6).map((project) => (
                    <tr key={project.id} className="hover:bg-blue-500/[0.05]">
                      <td className="px-6 py-4 font-medium text-white">
                        {project.name}
                      </td>

                      <td className="px-6 py-4 text-slate-400">
                        {formatDate(project.due_date)}
                      </td>

                      <td className="px-6 py-4">
                        <span className={`rounded-full px-3 py-1 text-xs ${statusStyle(project.status)}`}>
                          {(project.status || "Not set").replaceAll("_", " ")}
                        </span>
                      </td>

                      <td className="px-6 py-4 text-slate-400">
                        {formatDate(project.created_at)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>

        {/* Recent Activities */}
        <section className="mt-7 rounded-2xl border border-slate-700/70 bg-[#111C32] p-6">
          <h2 className="text-lg font-semibold text-white">
            Recent Activities
          </h2>

          <p className="mt-1 text-xs text-slate-400">
            Latest recorded activities in the workspace
          </p>

          <div className="mt-5 space-y-3">
            {loading ? (
              <p className="text-sm text-slate-400">Loading activities...</p>
            ) : activities.length === 0 ? (
              <p className="rounded-xl bg-[#17243D] p-5 text-sm text-slate-400">
                No activities recorded yet.
              </p>
            ) : (
              activities.map((activity) => (
                <div
                  key={activity.id}
                  className="flex flex-col justify-between gap-2 rounded-xl bg-[#17243D] p-4 sm:flex-row sm:items-center"
                >
                  <div>
                    <p className="text-sm font-medium text-white">
                      {activity.action}
                    </p>
                    <p className="mt-1 text-xs text-slate-400">
                      {activity.description}
                    </p>
                  </div>

                  <span className="shrink-0 text-xs text-slate-500">
                    {formatDate(activity.created_at)}
                  </span>
                </div>
              ))
            )}
          </div>
        </section>

        <footer className="mt-8 border-t border-slate-800 pt-5 text-xs text-slate-500">
          QUADE Connect · Admin Workspace
        </footer>
      </main>
    </>
  );
}

export default Dashboard;
