import { supabase } from "./supabaseClient";

const apiBase = (import.meta.env.VITE_API_URL || "").replace(/\/+$/, "");

async function authHeaders() {
  const {
    data: { session },
    error,
  } = await supabase.auth.getSession();
  if (error || !session?.access_token) {
    throw new Error("Sign in again to use QC Automation.");
  }
  return { Authorization: `Bearer ${session.access_token}` };
}

export async function analyzePdfUpload({ file, projectId }) {
  const headers = await authHeaders();
  const form = new FormData();
  form.append("file", file);
  if (projectId) form.append("project_id", projectId);

  const res = await fetch(`${apiBase}/api/qc-automation/analyze`, {
    method: "POST",
    headers,
    body: form,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.detail || data.message || "QC analysis failed.");
  return data;
}

export async function analyzeSupabasePdf({ storagePath, bucket = "qc-pdfs", fileName, projectId }) {
  const headers = await authHeaders();
  const form = new FormData();
  form.append("storage_path", storagePath);
  form.append("bucket", bucket);
  if (fileName) form.append("file_name", fileName);
  if (projectId) form.append("project_id", projectId);

  const res = await fetch(`${apiBase}/api/qc-automation/analyze`, {
    method: "POST",
    headers,
    body: form,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.detail || data.message || "QC analysis failed.");
  return data;
}

export async function listQcAutomationReports() {
  const headers = await authHeaders();
  const res = await fetch(`${apiBase}/api/qc-automation/reports`, { headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.detail || "Could not load reports.");
  return data.items || [];
}

export async function fetchQcPageImageUrl(reportId, pageNum, dpi = 150) {
  const headers = await authHeaders();
  const res = await fetch(
    `${apiBase}/api/qc-automation/reports/${encodeURIComponent(reportId)}/page/${pageNum}/image?dpi=${dpi}`,
    { headers }
  );
  if (!res.ok) throw new Error("Failed to render drawing page.");
  const blob = await res.blob();
  return URL.createObjectURL(blob);
}

export async function downloadQcAuditExport(reportId, fmt, fileName = "qc_audit") {
  const headers = await authHeaders();
  const res = await fetch(
    `${apiBase}/api/qc-automation/reports/${encodeURIComponent(reportId)}/export?fmt=${encodeURIComponent(fmt)}`,
    { headers }
  );
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || "Export failed.");
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${fileName.replace(/\.pdf$/i, "")}_qc_audit.${fmt}`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function explainQcReportWithAi(reportId) {
  const headers = await authHeaders();
  const res = await fetch(
    `${apiBase}/api/qc-automation/reports/${encodeURIComponent(reportId)}/ai-explain`,
    { method: "POST", headers }
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.detail || "AI explanation failed.");
  return data;
}
