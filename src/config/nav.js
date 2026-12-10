import {
  LayoutDashboard,
  FolderKanban,
  Users,
  UsersRound,
  MessageCircle,
  FileText,
  CalendarClock,
  Clock,
  ChartNoAxesCombined,
  ChartBar,
  Trophy,
  ClipboardCheck,
  Newspaper,
  Medal,
  Camera,
  Network,
  Contact,
  SlidersHorizontal,
  FileSpreadsheet,
  ClipboardList,
  PlusCircle,
  LifeBuoy,
  BarChart3,
  Cpu,
  GraduationCap,
} from "lucide-react";

const item = (label, to, icon, extra = {}) => ({ label, to, icon, ...extra });

export const NAV = {
  admin: [
    { title: "Overview", items: [
      item("Overview Dashboard", "/admin", LayoutDashboard, { end: true }),
      item("Executive Analytics", "/admin/analytics", BarChart3),
      item("Project Portfolio", "/admin/portfolio", ChartNoAxesCombined),
      item("Projects & Client Requests", "/admin/projects", FolderKanban),
    ] },
    { title: "People", items: [
      item("People", "/admin/people", Contact),
      item("Reporting Hierarchy", "/admin/hierarchy", Network),
      item("Attendance & Leave", "/admin/leave", CalendarClock),
    ] },
    { title: "Quality & Performance", items: [
      item("QC Automation", "/admin/qc-automation", Cpu),
      item("QC Grade Reports", "/admin/qc-reports", Medal),
      item("KPI Monitoring", "/admin/kpi", Trophy),
      item("KPI Settings", "/admin/kpi-settings", SlidersHorizontal),
    ] },
    { title: "Company", items: [
      item("Documents", "/admin/documents", FileText),
      item("Learning Center", "/admin/learning", GraduationCap),
      item("Team Connect", "/admin/chat", MessageCircle, { badge: "chat" }),
      item("QUADE Spotlight", "/admin/spotlight", Newspaper),
      item("My Moments", "/admin/moments", Camera),
    ] },
  ],
  hr: [
    { title: "People", items: [
      item("Overview Dashboard", "/hr", LayoutDashboard, { end: true }),
      item("People & Onboarding", "/hr/people", Contact),
      item("Teams", "/hr/teams", UsersRound),
      item("Reporting Hierarchy", "/hr/hierarchy", Network),
    ] },
    { title: "Attendance & Performance", items: [
      item("My Attendance", "/hr/attendance", Clock),
      item("Attendance & Leave", "/hr/leave", CalendarClock),
      item("KPI Monitoring", "/hr/kpi", Trophy),
      item("KPI Settings", "/hr/kpi-settings", SlidersHorizontal),
      item("QC Grade Reports", "/hr/qc-reports", Medal),
      item("HR Reports", "/hr/reports", ChartBar),
    ] },
    { title: "Company", items: [
      item("Documents", "/hr/documents", FileText),
      item("Team Connect", "/hr/chat", MessageCircle, { badge: "chat" }),
      item("QUADE Spotlight", "/hr/spotlight", Newspaper),
      item("My Moments", "/hr/moments", Camera),
    ] },
  ],
  project_manager: [
    { title: "Work", items: [
      item("Overview Dashboard", "/project-manager", LayoutDashboard, { end: true }),
      item("Projects & Tasks", "/project-manager/projects", FolderKanban),
      item("Daily Worklog", "/project-manager/worklog", ClipboardList),
      item("Documents", "/project-manager/documents", FileText),
      item("Learning Center", "/project-manager/learning", GraduationCap),
    ] },
    { title: "Me", items: [
      item("My Attendance", "/project-manager/attendance", Clock),
      item("Leave", "/project-manager/leave", CalendarClock),
      item("My KPI", "/project-manager/kpi", Trophy),
    ] },
    { title: "Connect", items: [
      item("Team Connect", "/project-manager/chat", MessageCircle, { badge: "chat" }),
      item("QUADE Spotlight", "/project-manager/spotlight", Newspaper),
      item("My Moments", "/project-manager/moments", Camera),
    ] },
  ],
  team_lead: [
    { title: "Work", items: [
      item("Overview", "/team-lead", LayoutDashboard, { end: true }),
      item("Projects & Tasks", "/team-lead/projects", FolderKanban),
      item("Daily Worklog", "/team-lead/worklog", ClipboardList),
      item("My Team", "/team-lead/team", Users),
      item("Documents", "/team-lead/documents", FileText),
      item("Learning Center", "/team-lead/learning", GraduationCap),
    ] },
    { title: "Me", items: [
      item("My Attendance", "/team-lead/attendance", Clock),
      item("Leave", "/team-lead/leave", CalendarClock),
      item("My KPI", "/team-lead/kpi", Trophy),
    ] },
    { title: "Connect", items: [
      item("Team Connect", "/team-lead/chat", MessageCircle, { badge: "chat" }),
      item("QUADE Spotlight", "/team-lead/spotlight", Newspaper),
      item("My Moments", "/team-lead/moments", Camera),
    ] },
  ],
  employee: [
    { title: "Work", items: [
      item("Overview", "/employee", LayoutDashboard, { end: true }),
      item("My Work", "/employee/work", FolderKanban),
      item("Daily Worklog", "/employee/worklog", ClipboardList),
      item("Documents", "/employee/documents", FileText),
      item("Learning Center", "/employee/learning", GraduationCap),
    ] },
    { title: "Me", items: [
      item("My Attendance", "/employee/attendance", Clock),
      item("Leave", "/employee/leave", CalendarClock),
      item("My KPI", "/employee/kpi", Trophy),
    ] },
    { title: "Connect", items: [
      item("Team Connect", "/employee/chat", MessageCircle, { badge: "chat" }),
      item("QUADE Spotlight", "/employee/spotlight", Newspaper),
      item("My Moments", "/employee/moments", Camera),
    ] },
  ],
  qc: [
    { title: "Quality Control", items: [
      item("QC Dashboard", "/qc", LayoutDashboard, { end: true }),
      item("My QC Projects", "/qc/projects", FolderKanban),
      item("QC Reviews", "/qc/reviews", ClipboardCheck),
      item("QC Automation", "/qc/automation", Cpu),
      item("QC Reports", "/qc/reports", FileSpreadsheet),
      item("Formula Settings", "/qc/formula-settings", SlidersHorizontal),
    ] },
    { title: "Me & Company", items: [
      item("Learning Center", "/qc/learning", GraduationCap),
      item("Documents", "/qc/documents", FileText),
      item("My Attendance", "/qc/attendance", Clock),
      item("Team Connect", "/qc/chat", MessageCircle, { badge: "chat" }),
      item("QUADE Spotlight", "/qc/spotlight", Newspaper),
      item("My Moments", "/qc/moments", Camera),
    ] },
  ],
  client: [
    { title: "Workspace", items: [
      item("Overview", "/client", LayoutDashboard, { end: true }),
      item("My Projects", "/client/projects", FolderKanban),
      item("New Request", "/client/new", PlusCircle),
      item("Support", "/client/support", LifeBuoy),
    ] },
  ],
};
