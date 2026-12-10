import { useEffect } from "react";
import { BrowserRouter, Routes, Route, Navigate, useNavigate } from "react-router-dom";

import LandingPage from "./pages/LandingPage";
import Login from "./pages/Login";
import Onboarding from "./pages/Onboarding";
import ResetPassword from "./pages/ResetPassword";
import ProtectedRoute from "./components/ProtectedRoute";
import AppLayout from "./layouts/AppLayout";

// Admin
import AdminDashboard from "./pages/admin/Dashboard";
import ClientSubmissions from "./pages/admin/ClientSubmissions";

// HR
import HRDashboard from "./pages/hr/Dashboard";
import PeopleDirectory from "./pages/hr/PeopleDirectory";
import HRTeams from "./pages/hr/Teams";
import HrReports from "./pages/hr/Reports";

// Project Manager
import PmProjects from "./pages/project-manager/Projects";
import Documents from "./pages/shared/Documents";

// Client
import ClientProjects from "./pages/client/Projects";
import ClientOverview from "./pages/client/Overview";
import ClientSupport from "./pages/client/Support";

// Shared work-management pages
import DailyWorklog from "./pages/worklog/DailyWorklog";
import WorkDashboard from "./pages/shared/WorkDashboard";
import ProjectWorkspace from "./pages/shared/ProjectWorkspace";
import ProjectList from "./pages/shared/ProjectList";
import MyTeam from "./pages/shared/MyTeam";
import Attendance from "./pages/shared/Attendance";
import LeaveCenter from "./pages/leave/LeaveCenter";
import Spotlight from "./pages/spotlight/Spotlight";
import Portfolio from "./pages/shared/Portfolio";
import ReportingHierarchy from "./pages/shared/ReportingHierarchy";

// Next-Gen Work Management

// QC Management System
import QcDashboard from "./pages/qc/Dashboard";
import QcGrade from "./pages/qc/QcGrade";
import QcProjects from "./pages/qc/QcProjects";
import PdfReview from "./pages/qc/PdfReview";
import QcReports from "./pages/qc/QcReports";
import FormulaSettings from "./pages/qc/FormulaSettings";

// KPI Monitoring System
import KpiDashboard from "./pages/kpi/KpiDashboard";
import MyKpi from "./pages/kpi/MyKpi";
import KpiSettings from "./pages/kpi/KpiSettings";

import TeamChat from "./pages/chat/TeamChat";
import MyProfile from "./pages/profile/MyProfile";
import MyMoments from "./pages/moments/MyMoments";
import { ChatRuntime } from "./components/chat/ChatRuntime";
import { GlobalCallProvider } from "./components/call/GlobalCallProvider";

const area = (role, children) => (
  <Route
    element={
      <ProtectedRoute roles={[role]}>
        <AppLayout />
      </ProtectedRoute>
    }
  >
    {children}
  </Route>
);

// E-mail links (invitation / password reset) carry "#...type=invite|recovery". If Supabase sends the person to the site
// root instead of the exact page, forward them with the link data intact.
function AuthLinkRouter() {
  const navigate = useNavigate();
  useEffect(() => {
    const h = window.location.hash;
    const path = window.location.pathname;
    if (/type=invite/.test(h) && path !== "/onboarding") navigate("/onboarding" + h, { replace: true });
    else if (/type=recovery/.test(h) && path !== "/reset-password") navigate("/reset-password" + h, { replace: true });
  }, [navigate]);
  return null;
}

function Landing() {
  const navigate = useNavigate();
  return <LandingPage onLogin={() => navigate("/login")} />;
}

export default function App() {
  return (
    <BrowserRouter>
      <AuthLinkRouter />
      <ChatRuntime>
      <GlobalCallProvider>
      <Routes>
        <Route path="/" element={<Landing />} />
        <Route path="/login" element={<Login />} />
        <Route path="/onboarding" element={<Onboarding />} />
        <Route path="/reset-password" element={<ResetPassword />} />

        {area("admin", <>
          <Route path="/admin/profile" element={<MyProfile />} />
          <Route path="/admin" element={<AdminDashboard />} />
          <Route path="/admin/projects" element={<ClientSubmissions />} />
          <Route path="/admin/team-management" element={<Navigate to="/admin/projects" replace />} />
          <Route path="/admin/documents" element={<Documents />} />
          <Route path="/admin/portfolio" element={<Portfolio />} />
          <Route path="/admin/projects/:projectId" element={<ProjectWorkspace />} />
          <Route path="/admin/hierarchy" element={<ReportingHierarchy />} />
          <Route path="/admin/people" element={<PeopleDirectory />} />
          <Route path="/admin/leave" element={<LeaveCenter />} />
          <Route path="/admin/spotlight" element={<Spotlight />} />
          <Route path="/admin/moments" element={<MyMoments />} />
          <Route path="/admin/chat" element={<TeamChat />} />
          <Route path="/admin/qc-grades" element={<QcGrade />} />
          <Route path="/admin/qc-reports" element={<QcReports />} />
          <Route path="/admin/kpi" element={<KpiDashboard />} />
          <Route path="/admin/kpi-settings" element={<KpiSettings />} />
        </>)}

        {area("hr", <>
          <Route path="/hr/profile" element={<MyProfile />} />
          <Route path="/hr" element={<HRDashboard />} />
          <Route path="/hr/people" element={<PeopleDirectory />} />
          <Route path="/hr/employees" element={<Navigate to="/hr/people?tab=emp" replace />} />
          <Route path="/hr/project-managers" element={<Navigate to="/hr/people?tab=pm" replace />} />
          <Route path="/hr/team-leads" element={<Navigate to="/hr/people?tab=tl" replace />} />
          <Route path="/hr/qc-users" element={<Navigate to="/hr/people?tab=qc" replace />} />
          <Route path="/hr/create-user" element={<Navigate to="/hr/people?tab=onboard" replace />} />
          <Route path="/hr/teams" element={<HRTeams />} />
          <Route path="/hr/hierarchy" element={<ReportingHierarchy />} />
          <Route path="/hr/attendance" element={<Attendance />} />
          <Route path="/hr/leave" element={<LeaveCenter />} />
          <Route path="/hr/reports" element={<HrReports />} />
          <Route path="/hr/spotlight" element={<Spotlight />} />
          <Route path="/hr/moments" element={<MyMoments />} />
          <Route path="/hr/chat" element={<TeamChat />} />
          <Route path="/hr/documents" element={<Documents />} />
          <Route path="/hr/qc-grades" element={<QcGrade />} />
          <Route path="/hr/qc-reports" element={<QcReports />} />
          <Route path="/hr/kpi" element={<KpiDashboard />} />
          <Route path="/hr/kpi-settings" element={<KpiSettings />} />
        </>)}

        {area("project_manager", <>
          <Route path="/project-manager/profile" element={<MyProfile />} />
          <Route path="/project-manager" element={<WorkDashboard />} />
          <Route path="/project-manager/projects" element={<PmProjects />} />
          <Route path="/project-manager/projects/:projectId" element={<ProjectWorkspace />} />
          <Route path="/project-manager/team-leads" element={<Navigate to="/project-manager/projects" replace />} />
          <Route path="/project-manager/documents" element={<Documents />} />
          <Route path="/project-manager/worklog" element={<DailyWorklog />} />
          <Route path="/project-manager/drawings" element={<Navigate to="/project-manager/projects" replace />} />
          <Route path="/project-manager/reviews" element={<PdfReview />} />
          <Route path="/project-manager/rework" element={<Navigate to="/project-manager/projects" replace />} />
          <Route path="/project-manager/attendance" element={<Attendance />} />
          <Route path="/project-manager/leave" element={<LeaveCenter />} />
          <Route path="/project-manager/spotlight" element={<Spotlight />} />
          <Route path="/project-manager/moments" element={<MyMoments />} />
          <Route path="/project-manager/chat" element={<TeamChat />} />
          <Route path="/project-manager/kpi" element={<MyKpi />} />
        </>)}

        {area("team_lead", <>
          <Route path="/team-lead/profile" element={<MyProfile />} />
          <Route path="/team-lead" element={<WorkDashboard />} />
          <Route path="/team-lead/projects" element={<ProjectList />} />
          <Route path="/team-lead/projects/:projectId" element={<ProjectWorkspace />} />
          <Route path="/team-lead/team" element={<MyTeam />} />
          <Route path="/team-lead/board" element={<Navigate to="/team-lead/projects" replace />} />
          <Route path="/team-lead/attendance" element={<Attendance />} />
          <Route path="/team-lead/leave" element={<LeaveCenter />} />
          <Route path="/team-lead/documents" element={<Documents />} />
          <Route path="/team-lead/worklog" element={<DailyWorklog />} />
          <Route path="/team-lead/drawings" element={<Navigate to="/team-lead/projects" replace />} />
          <Route path="/team-lead/reviews" element={<PdfReview />} />
          <Route path="/team-lead/rework" element={<Navigate to="/team-lead/projects" replace />} />
          <Route path="/team-lead/spotlight" element={<Spotlight />} />
          <Route path="/team-lead/moments" element={<MyMoments />} />
          <Route path="/team-lead/chat" element={<TeamChat />} />
          <Route path="/team-lead/kpi" element={<MyKpi />} />
        </>)}

        {area("employee", <>
          <Route path="/employee/profile" element={<MyProfile />} />
          <Route path="/employee" element={<WorkDashboard />} />
          <Route path="/employee/work" element={<ProjectList />} />
          <Route path="/employee/tasks" element={<Navigate to="/employee/work" replace />} />
          <Route path="/employee/projects" element={<Navigate to="/employee/work" replace />} />
          <Route path="/employee/board" element={<Navigate to="/employee/work" replace />} />
          <Route path="/employee/projects/:projectId" element={<ProjectWorkspace />} />
          <Route path="/employee/attendance" element={<Attendance />} />
          <Route path="/employee/leave" element={<LeaveCenter />} />
          <Route path="/employee/documents" element={<Documents />} />
          <Route path="/employee/worklog" element={<DailyWorklog />} />
          <Route path="/employee/drawings" element={<Navigate to="/employee/work" replace />} />
          <Route path="/employee/reviews" element={<PdfReview />} />
          <Route path="/employee/rework" element={<Navigate to="/employee/work" replace />} />
          <Route path="/employee/spotlight" element={<Spotlight />} />
          <Route path="/employee/moments" element={<MyMoments />} />
          <Route path="/employee/chat" element={<TeamChat />} />
          <Route path="/employee/kpi" element={<MyKpi />} />
          <Route path="/employee/performance" element={<Navigate to="/employee/kpi" replace />} />
        </>)}

        {area("client", <>
          <Route path="/client/profile" element={<MyProfile />} />
          <Route path="/client" element={<ClientOverview />} />
          <Route path="/client/new" element={<ClientProjects startNew />} />
          <Route path="/client/files" element={<Navigate to="/client/projects" replace />} />
          <Route path="/client/projects" element={<ClientProjects />} />
          <Route path="/client/support" element={<ClientSupport />} />
        </>)}

        {area("qc", <>
          <Route path="/qc/profile" element={<MyProfile />} />
          <Route path="/qc" element={<QcDashboard />} />
          <Route path="/qc/projects" element={<QcProjects />} />
          <Route path="/qc/drawings" element={<Navigate to="/qc/reviews" replace />} />
          <Route path="/qc/reviews" element={<PdfReview />} />
          <Route path="/qc/rework" element={<Navigate to="/qc/reviews" replace />} />
          <Route path="/qc/reports" element={<QcReports />} />
          <Route path="/qc/formula-settings" element={<FormulaSettings />} />
          <Route path="/qc/guidelines" element={<Navigate to="/qc" replace />} />
          <Route path="/qc/documents" element={<Documents />} />
          <Route path="/qc/attendance" element={<Attendance />} />
          <Route path="/qc/grades" element={<QcGrade />} />
          <Route path="/qc/spotlight" element={<Spotlight />} />
          <Route path="/qc/moments" element={<MyMoments />} />
          <Route path="/qc/chat" element={<TeamChat />} />
        </>)}

        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      </GlobalCallProvider>
      </ChatRuntime>
    </BrowserRouter>
  );
}
