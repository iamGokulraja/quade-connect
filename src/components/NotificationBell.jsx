import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { Bell, Check, CheckCheck, X } from "lucide-react";

import { supabase } from "../lib/supabaseClient";
import { fmtDate, todayStr } from "../lib/utils";
import { useLeaveRequests } from "../hooks/leave";
import { useProjectRooms } from "../hooks/projectChat";
import { ROLE_BASE } from "../lib/constants";
import toast from "../lib/toast";

// Notification centre in the sidebar. Leave, Spotlight, Work, Chat, and QC events come from Supabase.
export default function NotificationBell({ me }) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const projectRooms = useProjectRooms(!!me);
  const { data: items = [], isError } = useQuery({
    queryKey: ["leave-notifications"],
    refetchInterval: 60000,
    retry: false,
    queryFn: async () => {
      const { data, error } = await supabase.from("leave_notifications").select("*").order("created_at", { ascending: false }).limit(25);
      if (error) throw error;
      return data || [];
    },
  });
  const { data: spItems = [], isError: spError } = useQuery({
    queryKey: ["spotlight-notifications"],
    refetchInterval: 60000,
    retry: false,
    queryFn: async () => {
      const { data, error } = await supabase.from("spotlight_notifications").select("*").order("created_at", { ascending: false }).limit(25);
      if (error) throw error;
      return data || [];
    },
  });
  const { data: workItems = [], isError: workError } = useQuery({
      queryKey: ["work-notifications", me.id],
    refetchInterval: 60000,
    retry: false,
    queryFn: async () => {
      const { data, error } = await supabase.from("work_notifications").select("*").eq("recipient_id", me.id).order("created_at", { ascending: false }).limit(40);
      if (error) throw error;
      return data || [];
    },
  });
  const { data: chatItems = [], isError: chatError } = useQuery({
    queryKey: ["chat-notifications"],
    refetchInterval: 60000,
    retry: false,
    queryFn: async () => {
      const { data, error } = await supabase.from("chat_notifications").select("*").order("created_at", { ascending: false }).limit(40);
      if (error) throw error;
      return data || [];
    },
  });
  const { data: qcItems = [], isError: qcError } = useQuery({
    queryKey: ["qc-notifications"],
    refetchInterval: 60000,
    retry: false,
    queryFn: async () => {
      const { data, error } = await supabase.from("qc_notifications").select("*").order("created_at", { ascending: false }).limit(40);
      if (error) throw error;
      return data || [];
    },
  });
  const notificationIds = [...new Set([...items, ...spItems, ...workItems, ...chatItems, ...qcItems].map((item) => item.id).filter(Boolean))];
  const { data: ackRows = [] } = useQuery({
    queryKey: ["notification-acknowledgements", me.id, notificationIds],
    enabled: !!me.id && notificationIds.length > 0,
    refetchInterval: 60000,
    retry: false,
    queryFn: async () => {
      const { data, error } = await supabase.from("notification_acknowledgements")
        .select("source_table,notification_id,acknowledged_at").eq("user_id", me.id).in("notification_id", notificationIds);
      if (error) throw error;
      return data || [];
    },
  });
  const reqs = useLeaveRequests().data || [];

  if (isError && spError && workError && chatError && qcError) return null;

  const today = todayStr();
  const soon = new Date(Date.now() + 3 * 864e5).toISOString().slice(0, 10);
  const pending = reqs.filter((r) => r.status === "pending" && r.current_approver_id === me.id).length;
  const upcoming = reqs.filter((r) => r.employee_id === me.id && r.status === "approved" && r.start_date >= today && r.start_date <= soon);
  const all = [
    ...(isError ? [] : items.map((n) => ({ ...n, src: "leave_notifications", key: "leave-notifications" }))),
    ...(spError ? [] : spItems.map((n) => ({ ...n, src: "spotlight_notifications", key: "spotlight-notifications" }))),
    ...(workError ? [] : workItems.filter((n) => n.type !== "client_project_submission" || me.role === "admin").map((n) => ({ ...n, src: "work_notifications", key: "work-notifications" }))),
    ...(chatError ? [] : chatItems.map((n) => ({ ...n, src: "chat_notifications", key: "chat-notifications" }))),
    ...(qcError ? [] : qcItems.map((n) => ({ ...n, src: "qc_notifications", key: "qc-notifications" }))),
  ].sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
  const unread = all.filter((n) => !n.is_read).length;
  const acknowledgementByKey = new Map(ackRows.map((row) => [`${row.source_table}:${row.notification_id}`, row]));
  const base = ROLE_BASE[me.role];
  const linkFor = (n) => {
    if (n.type === "client_project_submission") return me.role === "admin" ? `${base}/projects` : null;
    if (String(n.type || "").startsWith("project_delivery_")) return me.role === "client" ? `${base}/projects` : n.project_id ? `${base}/projects/${n.project_id}?tab=drawings` : `${base}/projects`;
    if (n.src === "leave_notifications") return `${base}/leave`;
    if (n.src === "spotlight_notifications") return `${base}/spotlight`;
    if (n.src === "chat_notifications") {
      const projectId = Object.entries(projectRooms.byProject || {}).find(([, conversationId]) => conversationId === n.conversation_id)?.[0];
      if (projectId) return `${base}/projects/${projectId}?tab=discussion`;
      return n.conversation_id ? `${base}/chat?c=${n.conversation_id}` : `${base}/chat`;
    }
    const staff = ["project_manager", "team_lead", "employee"].includes(me.role);
    if (n.src === "qc_notifications") {
      if (staff && n.project_id) return `${base}/projects/${n.project_id}?tab=drawings`;
      return n.revision_id ? `${base}/reviews?revision=${n.revision_id}` : `${base}/reviews`;
    }
    if (n.project_id && ["task_rework", "rework_overdue"].includes(n.type)) return `${base}/projects/${n.project_id}?tab=drawings`;
    if (String(n.type || "").startsWith("worklog")) return ["employee", "team_lead", "project_manager"].includes(me.role) ? `${base}/worklog` : null;
    if (n.project_id && n.board_id) return `${base}/projects/${n.project_id}?board=${n.board_id}${n.type === "board_message" ? "&view=chat" : ""}`;
    if (n.project_id) return `${base}/projects/${n.project_id}`;
    return null;
  };

  // mark read per source table
  const read = async (list) => {
    const todo = list.filter((n) => !n.is_read);
    for (const src of [...new Set(todo.map((n) => n.src))]) {
      const mine = todo.filter((n) => n.src === src);
      await supabase.from(src).update({ is_read: true }).in("id", mine.map((n) => n.id));
      client.invalidateQueries({ queryKey: [mine[0].key] });
    }
  };

  const acknowledge = async (event, notification) => {
    event.stopPropagation();
    try {
      const { error } = await supabase.rpc("notification_acknowledge", {
        p_source: notification.src,
        p_notification_id: notification.id,
      });
      if (error) throw error;
      await client.invalidateQueries({ queryKey: ["notification-acknowledgements", me.id] });
      toast.success("Notification acknowledged.");
    } catch (error) {
      toast.error(error.message || "Could not acknowledge this notification.");
    }
  };

  return (
    <div className="relative">
      <button onClick={() => setOpen(!open)} aria-label="Notifications" aria-expanded={open}
        className="relative grid h-10 w-10 place-items-center rounded-full border border-slate-700 bg-[#111C32] text-slate-300 transition hover:bg-slate-800 hover:text-white">
        <Bell size={18} />
        {unread + pending > 0 && <span className="absolute -right-1 -top-1 grid h-4 min-w-4 place-items-center rounded-full bg-red-500 px-1 text-[10px] text-white">{unread + pending}</span>}
      </button>

      {open && (
        <div className="absolute right-0 top-full z-50 mt-2 max-h-[70vh] w-[min(20rem,calc(100vw-2rem))] overflow-y-auto rounded-2xl border border-slate-700 bg-[#111C32] shadow-2xl">
          <div className="flex items-center justify-between gap-2 border-b border-slate-700 p-3">
            <strong className="text-sm text-white">Notifications</strong>
            <div className="flex items-center gap-2">
              <button className="text-xs text-blue-400" onClick={() => read(all)}>Mark all read</button>
              <button onClick={() => setOpen(false)} aria-label="Close notifications" className="rounded-lg p-1 text-slate-400 hover:bg-slate-700 hover:text-white"><X size={16} /></button>
            </div>
          </div>
          {pending > 0 && <p className="border-b border-slate-700/60 p-3 text-xs text-amber-300">{pending} leave request(s) need your approval.</p>}
          {upcoming.map((r) => <p key={r.id} className="border-b border-slate-700/60 p-3 text-xs text-emerald-300">Your approved leave starts {fmtDate(r.start_date)}.</p>)}
          {all.length === 0 && pending === 0 && upcoming.length === 0 && <p className="p-4 text-xs text-slate-500">No notifications.</p>}
          {all.map((n) => {
            const acknowledgement = acknowledgementByKey.get(`${n.src}:${n.id}`);
            const isAcknowledged = !!acknowledgement;
            const to = linkFor(n);
            return <div key={n.src + n.id} className={`border-b border-slate-700/60 p-3 ${n.src === "work_notifications" && n.is_urgent && !n.is_read ? "border-l-4 border-l-red-500 " : ""}${n.src === "qc_notifications" && !n.is_read ? "border-l-4 border-l-blue-500 " : ""}`}>
              <button type="button" onClick={() => { read([n]); if (to) { setOpen(false); navigate(to); } }} aria-label={`${n.title || "Notification"}${to ? ", open details" : ""}`} className={`block w-full text-left text-xs ${n.is_read ? "text-slate-500" : "text-slate-200"}`}>
                {(n.title || n.src === "work_notifications") && <strong className={`mb-0.5 block ${n.is_read ? "text-slate-400" : n.src === "qc_notifications" ? "text-emerald-300" : n.src === "chat_notifications" ? "text-blue-300" : "text-red-400"}`}>{n.title}{n.src === "work_notifications" && n.due_date ? ` · due ${fmtDate(n.due_date)}` : ""}</strong>}
                <span className="block">{n.message}</span>
                <span className="mt-1 block text-[10px] text-slate-500">{new Date(n.created_at).toLocaleString("en-IN")}</span>
              </button>
              <div className="mt-2 flex items-center justify-between gap-2">
                <div className="flex flex-wrap gap-1.5" aria-label="Notification status">
                  <span className={`rounded-full px-2 py-0.5 text-[10px] ${n.is_read ? "bg-slate-700/70 text-slate-400" : "bg-blue-500/10 text-blue-200"}`}>{n.is_read ? "Read" : "Unread"}</span>
                  {isAcknowledged && <span title={`Acknowledged ${new Date(acknowledgement.acknowledged_at).toLocaleString("en-IN")}`} className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2 py-0.5 text-[10px] text-emerald-200"><CheckCheck size={11} /> Acknowledged</span>}
                </div>
                {!isAcknowledged && <button type="button" onClick={(event) => acknowledge(event, n)} aria-label="Acknowledge notification" className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-emerald-500/30 px-2.5 py-1.5 text-[11px] font-semibold text-emerald-200 transition hover:bg-emerald-500/10"><Check size={12} /> Acknowledge</button>}
              </div>
            </div>;
          })}
        </div>
      )}
    </div>
  );
}
