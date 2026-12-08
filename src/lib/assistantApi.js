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

export async function streamQuadeAssist(payload, onDelta) {
  const { data: { session }, error: sessionError } = await supabase.auth.getSession();
  if (sessionError || !session?.access_token) throw new Error("Sign in again to use QUADE Assist.");
  const response = await fetch(`${apiBase}/api/assistant/chat`, {
    method: "POST",
    headers: { Authorization: `Bearer ${session.access_token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ ...payload, stream: true }),
  });
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new Error(error.detail || error.message || "QUADE Assist could not complete that request.");
  }
  if (!response.body) throw new Error("Your browser could not receive the streamed response. Please try again.");

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let content = "";
  let model = "";
  let done = false;
  const consumeEvent = (event) => {
    const data = event.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trim()).join("\n");
    if (!data) return;
    let item;
    try { item = JSON.parse(data); }
    catch { throw new Error("QUADE Assist returned an unreadable response. Please try again."); }
    if (item.error?.detail) throw new Error(item.error.detail);
    if (typeof item.delta === "string") { content += item.delta; onDelta?.(item.delta); }
    if (item.model) model = item.model;
    if (item.done) done = true;
  };

  try {
    while (true) {
      const { value, done: ended } = await reader.read();
      buffer += decoder.decode(value || new Uint8Array(), { stream: !ended });
      let boundary;
      while ((boundary = buffer.indexOf("\n\n")) !== -1) {
        consumeEvent(buffer.slice(0, boundary).replace(/\r/g, ""));
        buffer = buffer.slice(boundary + 2);
      }
      if (ended) break;
    }
    if (buffer.trim()) consumeEvent(buffer.replace(/\r/g, ""));
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  }
  if (!done || !content.trim()) throw new Error("QUADE Assist connection ended before the answer finished. Please try again.");
  return { content, model };
}

export const uploadQuadeAssistDocument = (file) => {
  const form = new FormData();
  form.append("file", file);
  return assistantRequest("/documents", { method: "POST", body: form });
};
