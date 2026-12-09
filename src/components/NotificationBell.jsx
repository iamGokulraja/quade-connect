import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { Bell, CheckCheck, LoaderCircle, Reply, Send, ThumbsUp, X } from "lucide-react";

import { supabase } from "../lib/supabaseClient";
import { fmtDate, todayStr } from "../lib/utils";
import { useLeaveRequests } from "../hooks/leave";
import { useProjectRooms } from "../hooks/projectChat";
import { ROLE_BASE } from "../lib/constants";
import { usePeople } from "../hooks/queries";
import { splitMentions } from "../lib/chat";
import toast from "../lib/toast";

// Notification centre in the sidebar. Leave, Spotlight, Work, Chat, and QC events come from Supabase.
export default function NotificationBell({ me }) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [replyingKey, setReplyingKey] = useState(null);
  const [clockNow, setClockNow] = useState(0);
  const projectRooms = useProjectRooms(!!me);
  const peopleQ = usePeople();
  useEffect(() => {
    const updateClock = () => setClockNow(Date.now());
    updateClock();
    const timer = window.setInterval(updateClock, 60_000);
    return () => window.clearInterval(timer);
  }, []);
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
  const { data: replyRows = [] } = useQuery({
    queryKey: ["notification-replies", me.id],
    enabled: !!me.id,
    refetchInterval: 60000,
    retry: false,
    queryFn: async () => {
      const { data, error } = await supabase.from("notification_replies").select("*")
        .order("created_at", { ascending: true }).limit(200);
      if (error) throw error;
      return data || [];
    },
  });
  const reqs = useLeaveRequests().data || [];

  if (isError && spError && workError && chatError && qcError) return null;

  const today = todayStr();
  const soonDate = new Date(`${today}T12:00:00`);
  soonDate.setDate(soonDate.getDate() + 3);
  const soon = todayStr(soonDate);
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
  const peopleById = new Map((peopleQ.data || []).map((person) => [person.id, person]));
  const repliesByKey = new Map();
  replyRows.forEach((reply) => {
    const key = `${reply.source_table}:${reply.notification_id}`;
    repliesByKey.set(key, [...(repliesByKey.get(key) || []), reply]);
  });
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
      const ids = new Set(mine.map((n) => n.id));
      client.setQueriesData({ queryKey: [mine[0].key] }, (current) =>
        Array.isArray(current) ? current.map((item) => ids.has(item.id) ? { ...item, is_read: true } : item) : current,
      );
      const { error } = await supabase.from(src).update({ is_read: true }).in("id", [...ids]);
      if (error) {
        toast.error("Could not mark the notification as read.");
        await client.invalidateQueries({ queryKey: [mine[0].key] });
      }
    }
  };

  const toggleLike = async (event, notification) => {
    event.stopPropagation();
    const wasLiked = acknowledgementByKey.has(`${notification.src}:${notification.id}`);
    try {
      const { data, error } = await supabase.rpc("notification_ack_toggle", {
        p_source: notification.src,
        p_notification_id: notification.id,
      });
      if (error) throw error;
      await client.invalidateQueries({ queryKey: ["notification-acknowledgements", me.id] });
      const liked = Array.isArray(data) ? data[0]?.liked : data?.liked;
      toast.success((liked ?? !wasLiked) ? "You liked this notification." : "Like removed.");
    } catch (error) {
      toast.error(error.message || "Could not update this like.");
    }
  };

  const sendReply = async (notification, content, mentions) => {
    const { error } = await supabase.rpc("notification_reply_create", {
      p_source: notification.src,
      p_notification_id: notification.id,
      p_content: content,
      p_mentions: mentions,
    });
    if (error) throw error;
    await Promise.all([
      client.invalidateQueries({ queryKey: ["notification-replies", me.id] }),
      client.invalidateQueries({ queryKey: ["work-notifications", me.id] }),
    ]);
    setReplyingKey(null);
    toast.success("Reply sent.");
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
            const isAcknowledged = acknowledgementByKey.has(`${n.src}:${n.id}`);
            const to = linkFor(n);
            const notificationKey = `${n.src}:${n.id}`;
            const threadReplies = repliesByKey.get(notificationKey) || [];
            return <div key={n.src + n.id} className={`border-b border-slate-700/60 p-3 ${n.src === "work_notifications" && n.is_urgent && !n.is_read ? "border-l-4 border-l-red-500 " : ""}${n.src === "qc_notifications" && !n.is_read ? "border-l-4 border-l-blue-500 " : ""}`}>
              <button type="button" onClick={() => { read([n]); if (to) { setOpen(false); navigate(to); } }} aria-label={`${n.title || "Notification"}${to ? ", open details" : ""}`} className={`block w-full text-left text-xs ${n.is_read ? "text-slate-500" : "text-slate-200"}`}>
                {(n.title || n.src === "work_notifications") && <strong className={`mb-0.5 block ${n.is_read ? "text-slate-400" : n.src === "qc_notifications" ? "text-emerald-300" : n.src === "chat_notifications" ? "text-blue-300" : "text-red-400"}`}>{n.title}{n.src === "work_notifications" && n.due_date ? ` · due ${fmtDate(n.due_date)}` : ""}</strong>}
                <span className="block">{n.message}</span>
                <RelativeTimestamp value={n.created_at} now={clockNow} className="mt-1 block text-[10px] text-slate-500" />
              </button>
              <div className="mt-2 flex items-center justify-between gap-2">
                <div className="flex items-center" aria-label="Notification status">
                  <button type="button" onClick={(event) => { event.stopPropagation(); if (!n.is_read) read([n]); }} title={n.is_read ? "Read" : "Mark as read"} aria-label={n.is_read ? "Notification read" : "Mark notification as read"} className={`rounded p-0.5 transition ${n.is_read ? "cursor-default text-blue-400" : "text-slate-600 hover:text-blue-400"}`}>
                    <CheckCheck size={17} aria-hidden="true" />
                  </button>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <button type="button" onClick={(event) => toggleLike(event, n)} aria-label={isAcknowledged ? "Remove like" : "Like notification"} aria-pressed={isAcknowledged} className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold transition ${isAcknowledged ? "text-sky-300" : "text-slate-300 hover:bg-sky-500/10 hover:text-sky-200"}`}><ThumbsUp size={14} className={isAcknowledged ? "fill-current" : ""} /> Like</button>
                  <button type="button" onClick={() => setReplyingKey((current) => current === notificationKey ? null : notificationKey)} aria-expanded={replyingKey === notificationKey} className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold text-slate-300 transition hover:bg-white/5 hover:text-white"><Reply size={14} /> Reply</button>
                </div>
              </div>
              {threadReplies.length > 0 && <div className="mt-2 space-y-2 border-l border-slate-700 pl-3">
                {threadReplies.map((reply) => <div key={reply.id} className="rounded-lg bg-[#0D172A] px-2.5 py-2 text-xs">
                  <p className="mb-1 font-semibold text-slate-200">{peopleById.get(reply.author_id)?.full_name || "A teammate"}<RelativeTimestamp value={reply.created_at} now={clockNow} className="ml-2 inline font-normal text-[10px] text-slate-500" /></p>
                  <ReplyText reply={reply} peopleById={peopleById} />
                </div>)}
              </div>}
              {replyingKey === notificationKey && <NotificationReply notification={n} people={(peopleQ.data || []).filter((person) => person.id !== me.id && person.role !== "client" && person.is_active !== false)} onSend={sendReply} onCancel={() => setReplyingKey(null)} />}
            </div>;
          })}
        </div>
      )}
    </div>
  );
}

function relativeTime(value, now) {
  const elapsed = Math.max(0, now - new Date(value).getTime());
  if (elapsed < 60_000) return "Just now";
  const minutes = Math.floor(elapsed / 60_000);
  if (minutes < 60) return `${minutes} min${minutes === 1 ? "" : "s"} ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hr${hours === 1 ? "" : "s"} ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days} day${days === 1 ? "" : "s"} ago`;
  return new Date(value).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
}

function RelativeTimestamp({ value, now, className = "" }) {
  return <time dateTime={value} title={new Date(value).toLocaleString("en-IN")} className={className}>{relativeTime(value, now)}</time>;
}

function ReplyText({ reply, peopleById }) {
  const names = (reply.mentioned_user_ids || []).map((id) => peopleById.get(id)?.full_name).filter(Boolean);
  return <p className="whitespace-pre-wrap break-words leading-5 text-slate-300">{splitMentions(reply.content, names).map((part, index) => part.mention ? <span key={index} className="font-medium text-blue-300">{part.text}</span> : <span key={index}>{part.text}</span>)}</p>;
}

function NotificationReply({ notification, people, onSend, onCancel }) {
  const [content, setContent] = useState("");
  const [pickedMentions, setPickedMentions] = useState([]);
  const [mention, setMention] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const matches = mention ? people.filter((person) => (person.full_name || "").toLowerCase().includes(mention.query.toLowerCase())).slice(0, 5) : [];

  const updateContent = (event) => {
    const value = event.target.value;
    const caret = event.target.selectionStart;
    setContent(value);
    const match = /(^|\s)@([^\s@]{0,30})$/.exec(value.slice(0, caret));
    setMention(match ? { query: match[2], start: caret - match[2].length - 1 } : null);
  };
  const pickMention = (person) => {
    const before = content.slice(0, mention.start);
    const after = content.slice(mention.start + mention.query.length + 1);
    const insertion = `@${person.full_name} `;
    setContent(before + insertion + after);
    setPickedMentions((current) => current.some((item) => item.id === person.id) ? current : [...current, { id: person.id, name: person.full_name }]);
    setMention(null);
  };
  const submit = async (event) => {
    event.preventDefault();
    if (!content.trim() || busy) return;
    setBusy(true);
    setError("");
    try {
      const mentions = pickedMentions.filter((person) => content.includes(`@${person.name}`)).map((person) => person.id);
      await onSend(notification, content.trim(), mentions);
    } catch (err) {
      setError(err.message || "Could not send your reply.");
    } finally { setBusy(false); }
  };

  return <form onSubmit={submit} className="relative mt-2 rounded-xl border border-slate-700 bg-[#0D172A] p-2.5">
    <label className="sr-only" htmlFor={`reply-${notification.id}`}>Reply and mention teammates</label>
    <textarea id={`reply-${notification.id}`} autoFocus rows={2} maxLength={2000} value={content} onChange={updateContent} placeholder="Write a reply and mention others with @" className="w-full resize-y bg-transparent px-1 py-1 text-xs leading-5 text-slate-100 outline-none placeholder:text-slate-500" />
    {mention && matches.length > 0 && <div className="absolute bottom-full left-2 right-2 z-[60] mb-1 overflow-hidden rounded-xl border border-slate-700 bg-[#111C32] shadow-xl" role="listbox" aria-label="Mention a teammate">{matches.map((person) => <button key={person.id} type="button" onClick={() => pickMention(person)} className="block w-full px-3 py-2 text-left text-xs text-slate-200 hover:bg-blue-500/15"><span className="font-medium">{person.full_name}</span><span className="ml-2 text-slate-500">{person.role?.replaceAll("_", " ")}</span></button>)}</div>}
    {error && <p role="alert" className="px-1 pb-1 text-[11px] text-rose-300">{error}</p>}
    <div className="mt-1 flex justify-end gap-1.5"><button type="button" onClick={onCancel} className="rounded-lg px-2.5 py-1.5 text-[11px] text-slate-400 hover:text-white">Cancel</button><button type="submit" disabled={!content.trim() || busy} className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-50">{busy ? <LoaderCircle size={12} className="animate-spin" /> : <Send size={12} />}{busy ? "Sending…" : "Send reply"}</button></div>
  </form>;
}
