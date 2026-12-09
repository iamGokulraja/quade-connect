import { useEffect, useMemo, useState } from "react";
import { MessageCircle, Users } from "lucide-react";

import { listTime } from "../../lib/chat";
import { rpc, useConversations, useDirectory } from "../../hooks/chat";
import { useProjectRooms } from "../../hooks/projectChat";
import { useChatRuntime } from "../chat/ChatRuntime";
import ChatAvatar from "../chat/ChatAvatar";
import ConversationView from "../chat/ConversationView";
import DetailsPanel from "../chat/DetailsPanel";
import { Empty, Loading } from "../ui";
import { useQueryClient } from "@tanstack/react-query";

// My Work > Project chats: one group chat per project I am assigned to (list on the left, conversation on the right).
// Access, history, unread counts and real-time delivery all come from Team Connect (database RLS + Realtime).
export default function ProjectChats({ projects, initialProjectId = null, single = false, height = "h-[calc(100vh-17rem)]" }) {
  const client = useQueryClient();
  const { me, online, setActiveConversation } = useChatRuntime();
  const rooms = useProjectRooms(!!me);
  const convsQ = useConversations(!!me);
  const { map } = useDirectory();
  const [selected, setSelected] = useState(initialProjectId || (single ? projects[0]?.id : null));
  const [details, setDetails] = useState(false);
  const [ensured, setEnsured] = useState(false);

  const conversations = useMemo(() => convsQ.data || [], [convsQ.data]);
  const convById = useMemo(() => Object.fromEntries(conversations.map((c) => [c.id, c])), [conversations]);

  // A project without a room yet (very new assignment): ask the database to create / refresh it once.
  useEffect(() => {
    if (!me || rooms.isLoading || ensured) return;
    const missing = projects.filter((p) => !rooms.byProject[p.id]);
    setEnsured(true);
    if (!missing.length) return;
    Promise.allSettled(missing.map((p) => rpc("chat_ensure_project_room", { p_project: p.id }))).then(() => {
      client.invalidateQueries({ queryKey: ["chat-project-rooms"] });
      client.invalidateQueries({ queryKey: ["chat-conversations"] });
    });
  }, [me, rooms.isLoading, rooms.byProject, projects, ensured, client]);

  const items = useMemo(() => projects
    .map((p) => ({ project: p, conv: convById[rooms.byProject[p.id]] }))
    .filter((x) => x.conv)
    .sort((a, b) => new Date(b.conv.last_message_at || 0) - new Date(a.conv.last_message_at || 0)),
  [projects, rooms.byProject, convById]);

  // desktop: open the most recent chat straight away; phone: start with the list
  useEffect(() => {
    if (selected || !items.length) return;
    if (single || window.innerWidth >= 768) setSelected(items[0].project.id);
  }, [items, selected]);

  const current = items.find((x) => x.project.id === selected) || null;
  useEffect(() => {
    setActiveConversation(current?.conv.id || null);
    return () => setActiveConversation(null);
  }, [current?.conv.id, setActiveConversation]);
  useEffect(() => { setDetails(false); }, [selected]);

  if (!me || rooms.isLoading || convsQ.isLoading) return <div className="p-8"><Loading text="Opening project chats..." /></div>;
  if (rooms.error || convsQ.error) {
    return (
      <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-5 text-sm text-amber-200">
        Project chat data is unavailable. Please contact your administrator.
        <p className="mt-2 text-xs text-amber-300/80">{(rooms.error || convsQ.error).message}</p>
      </div>
    );
  }
  if (!items.length) {
    return <Empty icon={MessageCircle} title="No project chats yet" text="When you are assigned to a project, its group chat appears here automatically." />;
  }

  return (
    <div className={`relative flex ${height} min-h-[30rem] overflow-hidden rounded-2xl border border-slate-700/60 bg-[#0B1120]`}>
      <section className={`${single ? "hidden" : current ? "hidden md:flex" : "flex"} w-full shrink-0 flex-col border-r border-slate-800 bg-[#0D1628] md:w-72 lg:w-80`}>
        <div className="flex items-center gap-2 border-b border-slate-800 px-4 py-3 text-sm font-bold text-white">
          <Users size={16} className="text-blue-400" /> Project groups <span className="ml-auto text-xs font-medium text-slate-500">{items.length}</span>
        </div>
        <ul className="min-h-0 flex-1 overflow-y-auto">
          {items.map(({ project, conv }) => {
            const last = conv.last_message_preview
              ? `${conv.last_message_sender === me.id ? "You: " : map[conv.last_message_sender] ? `${map[conv.last_message_sender].full_name.split(" ")[0]}: ` : ""}${conv.last_message_preview}`
              : "No messages yet. Say hello to the team.";
            return (
              <li key={project.id}>
                <button onClick={() => setSelected(project.id)}
                  className={`flex w-full items-center gap-3 border-b border-slate-800/70 px-4 py-3 text-left transition hover:bg-white/[0.04] ${selected === project.id ? "bg-blue-600/15" : ""}`}>
                  <ChatAvatar name={project.name} path={conv.avatar_path} group size={42} />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center justify-between gap-2">
                      <span className={`truncate text-sm ${conv.unread ? "font-bold text-white" : "font-semibold text-slate-200"}`}>{project.name}</span>
                      <span className="shrink-0 text-[11px] text-slate-500">{listTime(conv.last_message_at)}</span>
                    </span>
                    <span className="flex items-center justify-between gap-2">
                      <span className={`truncate text-xs ${conv.unread ? "text-slate-200" : "text-slate-500"}`}>{last}</span>
                      {conv.unread > 0 && !conv.is_muted && (
                        <span aria-label={`${conv.unread} unread`} className="grid h-5 min-w-5 shrink-0 place-items-center rounded-full bg-red-500 px-1.5 text-[10px] font-bold text-white">{conv.unread > 99 ? "99+" : conv.unread}</span>
                      )}
                    </span>
                    <span className="mt-0.5 block text-[10px] text-slate-600">{conv.members.length} members</span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </section>

      <section className={`${single || current ? "flex" : "hidden md:flex"} min-w-0 flex-1`}>
        {current ? (
          <>
            <ConversationView key={current.conv.id} conv={current.conv} me={me} map={map} online={online} conversations={conversations}
              showDetails={details} onToggleDetails={() => setDetails((v) => !v)} onBack={single ? undefined : () => setSelected(null)} />
            {details && (
              <div className="absolute inset-y-0 right-0 z-20 w-[min(22rem,100%)] shadow-2xl">
                <DetailsPanel managed conv={current.conv} me={me} map={map} online={online} conversations={conversations}
                  onClose={() => setDetails(false)} onLeft={() => setSelected(null)} onOpenFiles={() => setDetails(false)} />
              </div>
            )}
          </>
        ) : (
          <div className="grid flex-1 place-items-center p-8 text-center">
            <div><MessageCircle size={42} className="mx-auto mb-3 text-slate-700" />
              <p className="text-sm text-slate-500">Select a project to open its group chat.</p></div>
          </div>
        )}
      </section>
    </div>
  );
}
