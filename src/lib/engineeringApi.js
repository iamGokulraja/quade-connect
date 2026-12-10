import { supabase } from "./supabaseClient";

const apiBase = (import.meta.env.VITE_API_URL || "").replace(/\/+$/, "");

export async function getEngineeringWorkOrders(projectId) {
  const { data: { session }, error: sessionError } = await supabase.auth.getSession();
  if (sessionError || !session?.access_token) throw new Error("Sign in again to view engineering work orders.");

  const response = await fetch(`${apiBase}/api/engineering/projects/${encodeURIComponent(projectId)}/work-orders`, {
    headers: { Authorization: `Bearer ${session.access_token}` },
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.detail || "Engineering work orders could not be loaded.");
  return payload;
}

export async function getEngineeringAdminSummary() {
  const { data: { session }, error: sessionError } = await supabase.auth.getSession();
  if (sessionError || !session?.access_token) throw new Error("Sign in again to view the admin summary.");
  const response = await fetch(`${apiBase}/api/engineering/admin/summary`, {
    headers: { Authorization: `Bearer ${session.access_token}` },
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.detail || "Engineering dashboard metrics could not be loaded.");
  return payload;
}
