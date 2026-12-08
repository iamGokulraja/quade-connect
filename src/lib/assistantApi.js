import { supabase } from "./supabaseClient";

const apiBase = (import.meta.env.VITE_API_URL || "").replace(/\/+$/, "");

async function assistantRequest(path, options = {}) {
  const { data: { session }, error: sessionError } = await supabase.auth.getSession();
  if (sessionError || !session?.access_token) throw new Error("Sign in again to use QUADE Assist.");
  const headers = { Authorization: `Bearer ${session.access_token}`, ...options.headers };
  if (!(options.body instanceof FormData)) headers["Content-Type"] = "application/json";
  const response = await fetch(`${apiBase}/api/assistant${path}`, { ...options, headers });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.detail || payload.message || "QUADE Assist could not complete that request.");
  return payload;
}

export const askQuadeAssist = (payload) => assistantRequest("/chat", { method: "POST", body: JSON.stringify(payload) });

export const uploadQuadeAssistDocument = (file) => {
  const form = new FormData();
  form.append("file", file);
  return assistantRequest("/documents", { method: "POST", body: form });
};
