import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Bot, Check, ChevronDown, Clock3, Copy, FileText, HelpCircle, Languages, LoaderCircle, MessageCircle, Paperclip, Plus, Send, Sparkles, Trash2, X } from "lucide-react";

import { ROLE_LABEL } from "../lib/constants";
import { supabase } from "../lib/supabaseClient";
import { streamQuadeAssist, uploadQuadeAssistDocument } from "../lib/assistantApi";
import { useTechnicalQuestions } from "../hooks/mergedFeatures";
import toast from "../lib/toast";
import MarkdownMessage from "./assistant/MarkdownMessage";

const PROMPTS = {
  admin: ["Give me today's project overview", "Which projects are overdue?", "Summarize team workload"],
  project_manager: ["Summarize my project progress", "What deadlines are coming up?", "Who has room for another task?"],
  team_lead: ["What should my team focus on today?", "Show overdue team tasks", "Help break down a task"],
  employee: ["Summarize my open work", "What should I do next?", "Help me plan today"],
  client: ["Summarize my project progress", "Is a folder waiting for my review?", "What is the next project milestone?"],
  hr: ["Summarize visible team workload", "Which deadlines need attention?", "Give me a daily summary"],
  qc: ["Summarize my review workload", "What is waiting for QC?", "Help me prioritize today's reviews"],
};
const PROMPTS_TA = {
  admin: ["இன்றைய திட்ட நிலையைச் சொல்லுங்கள்", "தாமதமான திட்டங்கள் எவை?", "குழுப் பணிச்சுமையைச் சுருக்குங்கள்"],
  project_manager: ["என் திட்ட முன்னேற்றத்தைச் சுருக்குங்கள்", "அடுத்த காலக்கெடுகள் எவை?", "யாருக்கு கூடுதல் பணியை வழங்கலாம்?"],
  team_lead: ["இன்று என் குழு எதில் கவனம் செலுத்த வேண்டும்?", "தாமதமான பணிகளைக் காட்டுங்கள்", "ஒரு பணியைச் சிறு படிகளாகப் பிரிக்கவும்"],
  employee: ["என் திறந்த பணிகளைச் சுருக்குங்கள்", "அடுத்து நான் என்ன செய்ய வேண்டும்?", "இன்றைய பணியைத் திட்டமிட உதவுங்கள்"],
  client: ["என் திட்ட முன்னேற்றத்தைச் சுருக்குங்கள்", "மதிப்பாய்வுக்காக கோப்பு உள்ளதா?", "அடுத்த திட்டக் கட்டம் என்ன?"],
  hr: ["குழுப் பணிச்சுமையைச் சுருக்குங்கள்", "கவனிக்க வேண்டிய காலக்கெடுகள் எவை?", "இன்றைய சுருக்கத்தைத் தருங்கள்"],
  qc: ["என் மதிப்பாய்வு பணிகளைச் சுருக்குங்கள்", "QC மதிப்பாய்வுக்காக என்ன காத்திருக்கிறது?", "இன்றைய மதிப்பாய்வுகளை வரிசைப்படுத்த உதவுங்கள்"],
};
const EMPTY_MESSAGES = [];

function recentCompleteTurns(messages, maxMessages = 12) {
  const result = [];
  for (let index = messages.length - 1; index >= 0;) {
    const assistant = messages[index];
    const user = messages[index - 1];
    if (assistant?.role === "assistant" && user?.role === "user") {
      result.unshift(user, assistant);
      index -= 2;
    } else {
      index -= 1;
    }
  }
  return result.slice(-maxMessages).map(({ role, content }) => ({ role, content }));
}

async function saveMessage(conversationId, userId, role, content) {
  const { data, error } = await supabase.from("assistant_messages")
    .insert({ conversation_id: conversationId, user_id: userId, role, content })
    .select("id,conversation_id,user_id,role,content,created_at").single();
  if (error) throw error;
  return data;
}

export default function QUADEAssist({ me }) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [activeId, setActiveId] = useState(null);
  const [language, setLanguage] = useState("en");
  const [busy, setBusy] = useState(false);
  const [uploadBusy, setUploadBusy] = useState(false);
  const [error, setError] = useState("");
  const [pendingTurn, setPendingTurn] = useState(null);
  const [streamedAnswer, setStreamedAnswer] = useState("");
  const [showHistory, setShowHistory] = useState(false);
  const [showDocuments, setShowDocuments] = useState(false);
  const [selectedDocsByConversation, setSelectedDocsByConversation] = useState({});
  const [copiedId, setCopiedId] = useState(null);
  const [escalatedIds, setEscalatedIds] = useState({});
  const listRef = useRef(null);
  const fileRef = useRef(null);
  const techQuestions = useTechnicalQuestions(me?.id);

  const prompts = (language === "ta" ? PROMPTS_TA : PROMPTS)[me?.role] || (language === "ta" ? PROMPTS_TA.employee : PROMPTS.employee);
  const conversationsQ = useQuery({
    queryKey: ["assistant-conversations", me?.id],
    enabled: !!me?.id,
    queryFn: async () => {
      const { data, error: queryError } = await supabase.from("assistant_conversations")
        .select("id,title,language,updated_at").eq("user_id", me.id).order("updated_at", { ascending: false }).limit(40);
      if (queryError) throw queryError;
      return data || [];
    },
  });
  const messagesQ = useQuery({
    queryKey: ["assistant-messages", me?.id, activeId],
    enabled: !!me?.id && !!activeId,
    queryFn: async () => {
      const { data, error: queryError } = await supabase.from("assistant_messages")
        .select("id,conversation_id,user_id,role,content,created_at").eq("user_id", me.id).eq("conversation_id", activeId).order("created_at").limit(200);
      if (queryError) throw queryError;
      return data || [];
    },
  });
  const documentsQ = useQuery({
    queryKey: ["assistant-documents", me?.id],
    enabled: !!me?.id,
    queryFn: async () => {
      const { data, error: queryError } = await supabase.from("assistant_documents")
        .select("id,filename,file_type,created_at").eq("created_by", me.id).order("created_at", { ascending: false }).limit(30);
      if (queryError) throw queryError;
      return data || [];
    },
  });
  const messages = messagesQ.data ?? EMPTY_MESSAGES;
  const selectedDocs = selectedDocsByConversation[activeId || "new"] || [];

  const updateSelectedDocs = (conversationId, update) => {
    const key = conversationId || "new";
    setSelectedDocsByConversation((current) => {
      const previous = current[key] || [];
      const next = typeof update === "function" ? update(previous) : update;
      return { ...current, [key]: next };
    });
  };

  useEffect(() => {
    if (open) listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: "smooth" });
  }, [messages, pendingTurn, open, showHistory, showDocuments]);
  useEffect(() => {
    const onOpenEvent = () => setOpen(true);
    window.addEventListener("quade:open-ai-chat", onOpenEvent);
    return () => window.removeEventListener("quade:open-ai-chat", onOpenEvent);
  }, []);
  useEffect(() => {
    if (!open) return undefined;
    const closeOnEscape = (event) => { if (event.key === "Escape") setOpen(false); };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [open]);

  const newChat = () => {
    setActiveId(null); setDraft(""); setError(""); setPendingTurn(null);
    setShowHistory(false); setShowDocuments(false); setLanguage("en");
  };

  const runQuestion = async (rawQuestion = draft, options = {}) => {
    const question = rawQuestion.trim();
    if (!question || busy || !me?.id) return;
    let conversationId = options.conversationId || activeId;
    setBusy(true); setError(""); setDraft(""); setShowHistory(false); setShowDocuments(false); setStreamedAnswer("");
    setPendingTurn({ question: options.persistUser === false ? null : question });
    try {
      if (!conversationId) {
        const { data: created, error: createError } = await supabase.from("assistant_conversations")
          .insert({ user_id: me.id, title: question.slice(0, 100), language })
          .select("id").single();
        if (createError) throw createError;
        conversationId = created.id;
        setActiveId(conversationId);
      }
      if (options.persistUser !== false) await saveMessage(conversationId, me.id, "user", question);

      const history = options.history || recentCompleteTurns(messages);
      const response = await streamQuadeAssist({
        message: question,
        history: recentCompleteTurns(history),
        document_ids: selectedDocsByConversation[conversationId] || [],
        language,
      }, (delta) => setStreamedAnswer((current) => current + delta));
      const content = response.content;
      if (options.replaceMessageId) {
        const { error: updateError } = await supabase.from("assistant_messages").update({ content }).eq("id", options.replaceMessageId).eq("user_id", me.id);
        if (updateError) throw updateError;
      } else {
        await saveMessage(conversationId, me.id, "assistant", content);
      }
      await supabase.from("assistant_conversations").update({ language, updated_at: new Date().toISOString() }).eq("id", conversationId).eq("user_id", me.id);
    } catch (err) {
      setError(err.message || "QUADE Assist could not complete that request.");
    } finally {
      setBusy(false); setPendingTurn(null); setStreamedAnswer("");
      if (conversationId) {
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ["assistant-messages", me.id, conversationId] }),
          queryClient.invalidateQueries({ queryKey: ["assistant-conversations", me.id] }),
        ]);
      }
    }
  };

  const regenerate = async () => {
    if (busy || messages.length < 2) return;
    const last = messages.at(-1);
    const previous = messages.at(-2);
    if (last?.role !== "assistant" || previous?.role !== "user") return;
    await runQuestion(previous.content, {
      persistUser: false,
      conversationId: activeId,
      history: recentCompleteTurns(messages.slice(0, -2)),
      replaceMessageId: last.id,
    });
  };

  const uploadFile = async (file) => {
    if (!file) return;
    setUploadBusy(true); setError("");
    try {
      const saved = await uploadQuadeAssistDocument(file);
      await queryClient.invalidateQueries({ queryKey: ["assistant-documents", me.id] });
      updateSelectedDocs(activeId, (current) => current.length < 3 && !current.includes(saved.id) ? [...current, saved.id] : current);
      setShowDocuments(true);
      toast.success(`${saved.filename} is ready to use.`);
    } catch (err) { setError(err.message || "The file could not be processed."); }
    finally { setUploadBusy(false); }
  };

  const toggleDocument = (id) => {
    updateSelectedDocs(activeId, (current) => {
      if (current.includes(id)) return current.filter((item) => item !== id);
      if (current.length >= 3) { setError("Attach up to three documents to one question."); return current; }
      setError(""); return [...current, id];
    });
  };

  const deleteDocument = async (doc) => {
    if (!window.confirm(`Remove ${doc.filename} from your QUADE Assist library?`)) return;
    const { error: deleteError } = await supabase.from("assistant_documents").delete().eq("id", doc.id).eq("created_by", me.id);
    if (deleteError) return setError(deleteError.message);
    setSelectedDocsByConversation((current) => Object.fromEntries(Object.entries(current).map(([key, ids]) => [key, ids.filter((id) => id !== doc.id)])));
    queryClient.invalidateQueries({ queryKey: ["assistant-documents", me.id] });
  };

  const copyResponse = async (message) => {
    try { await navigator.clipboard.writeText(message.content); setCopiedId(message.id); setTimeout(() => setCopiedId(null), 1400); }
    catch { toast.error("Could not copy this response."); }
  };

  const changeLanguage = async () => {
    const next = language === "en" ? "ta" : "en";
    setLanguage(next);
    if (activeId) {
      const { error: updateError } = await supabase.from("assistant_conversations").update({ language: next }).eq("id", activeId).eq("user_id", me.id);
      if (updateError) setError(updateError.message);
    }
  };

  return (
    <>
      {open && (
      <section aria-label="QUADE Assist workplace copilot" className="fixed bottom-20 right-3 z-[65] flex h-[min(46rem,calc(100dvh-6rem))] w-[min(34rem,calc(100vw-1.5rem))] flex-col overflow-hidden rounded-2xl border border-slate-700 bg-[#0D172A] shadow-2xl shadow-black/50 sm:bottom-24 sm:right-6">
          <header className="flex items-center gap-3 border-b border-slate-700 bg-[#111C32] px-3 py-3 sm:px-4">
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-blue-500/15 text-blue-300"><Bot size={21} /></span>
            <div className="min-w-0 flex-1"><h2 className="text-sm font-semibold text-white">QUADE Assist</h2><p className="truncate text-xs text-slate-400">Workplace Copilot · {ROLE_LABEL[me?.role] || "User"}</p></div>
            <button type="button" onClick={newChat} title="New chat" aria-label="Start a new chat" className="grid h-9 w-9 place-items-center rounded-lg text-slate-300 transition hover:bg-white/10 hover:text-white"><Plus size={18} /></button>
            <button type="button" onClick={() => { setShowHistory((value) => !value); setShowDocuments(false); }} title="Chat history" aria-label="Chat history" aria-pressed={showHistory} className={`grid h-9 w-9 place-items-center rounded-lg transition ${showHistory ? "bg-blue-600/20 text-blue-200" : "text-slate-300 hover:bg-white/10 hover:text-white"}`}><Clock3 size={17} /></button>
            <button type="button" onClick={changeLanguage} title={language === "en" ? "Switch to Tamil" : "Switch to English"} aria-label={language === "en" ? "Switch to Tamil" : "Switch to English"} className="inline-flex h-9 items-center gap-1 rounded-lg px-2 text-xs font-semibold text-slate-300 transition hover:bg-white/10 hover:text-white"><Languages size={15} />{language === "en" ? "EN" : "தமிழ்"}</button>
            <button type="button" onClick={() => setOpen(false)} aria-label="Close QUADE Assist" className="grid h-9 w-9 place-items-center rounded-lg text-slate-400 hover:bg-white/10 hover:text-white"><X size={18} /></button>
          </header>

          {showHistory ? (
            <div className="min-h-0 flex-1 overflow-y-auto p-3" aria-label="Chat history">
              <div className="mb-3 flex items-center justify-between"><h3 className="text-sm font-semibold text-white">Recent chats</h3><button className="text-xs text-sky-300 hover:text-white" onClick={newChat}>New chat</button></div>
              {conversationsQ.isLoading ? <LoadingState text="Loading your chats…" /> : conversationsQ.error ? <p className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">Chat history is unavailable. Apply the QUADE Assist database migration.</p> : (conversationsQ.data || []).length === 0 ? <p className="rounded-xl border border-dashed border-slate-700 p-5 text-center text-sm text-slate-400">Your saved chats will appear here.</p> : (
              <div className="space-y-1">{conversationsQ.data.map((chat) => <button key={chat.id} type="button" onClick={() => { setActiveId(chat.id); setLanguage(chat.language || "en"); setShowHistory(false); setError(""); }} className={`flex w-full items-center gap-3 rounded-xl px-3 py-3 text-left transition hover:bg-white/[0.05] ${chat.id === activeId ? "bg-blue-600/15" : ""}`}><MessageCircle size={15} className="shrink-0 text-sky-300" /><span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium text-slate-100">{chat.title}</span><span className="block text-[11px] text-slate-500">{new Date(chat.updated_at).toLocaleString()}</span></span></button>)}</div>
              )}
            </div>
          ) : showDocuments ? (
            <div className="min-h-0 flex-1 overflow-y-auto p-3" aria-label="Document library">
              <div className="mb-3 flex items-center justify-between gap-2"><div><h3 className="text-sm font-semibold text-white">Your documents</h3><p className="text-xs text-slate-400">Select up to 3 for your next question.</p></div><button type="button" onClick={() => fileRef.current?.click()} disabled={uploadBusy} className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-2 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-50"><Paperclip size={13} />{uploadBusy ? "Reading…" : "Upload"}</button></div>
              {documentsQ.isLoading ? <LoadingState text="Loading documents…" /> : documentsQ.error ? <p className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">Your document library is unavailable.</p> : (documentsQ.data || []).length === 0 ? <p className="rounded-xl border border-dashed border-slate-700 p-5 text-center text-sm text-slate-400">Upload a PDF, Word, or Excel file to ask questions about it.</p> : (
                <div className="space-y-2">{documentsQ.data.map((doc) => <div key={doc.id} className={`flex items-center gap-2 rounded-xl border p-3 ${selectedDocs.includes(doc.id) ? "border-sky-500/40 bg-sky-500/10" : "border-slate-700 bg-[#111C32]"}`}><label className="flex min-w-0 flex-1 cursor-pointer items-center gap-3"><input type="checkbox" checked={selectedDocs.includes(doc.id)} onChange={() => toggleDocument(doc.id)} className="accent-sky-500" /><FileText size={16} className="shrink-0 text-sky-300" /><span className="min-w-0"><span className="block truncate text-sm text-slate-100">{doc.filename}</span><span className="text-[11px] uppercase text-slate-500">{doc.file_type} · {new Date(doc.created_at).toLocaleDateString()}</span></span></label><button type="button" onClick={() => deleteDocument(doc)} title={`Remove ${doc.filename}`} aria-label={`Remove ${doc.filename}`} className="rounded-lg p-2 text-slate-500 hover:bg-red-500/10 hover:text-red-300"><Trash2 size={14} /></button></div>)}</div>
              )}
              <button type="button" onClick={() => setShowDocuments(false)} className="mt-4 w-full rounded-lg border border-slate-700 py-2 text-xs font-semibold text-slate-300 hover:bg-white/5">Back to chat</button>
            </div>
          ) : (
            <>
              <div ref={listRef} role="log" aria-live="polite" aria-relevant="additions" className="flex-1 space-y-4 overflow-y-auto p-3 sm:p-4">
                {messagesQ.isLoading && activeId ? <LoadingState text="Loading this chat…" /> : messages.length === 0 && !pendingTurn ? (
                  <div className="flex items-start gap-2.5">
                    <span className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-blue-500/15 text-blue-300"><Sparkles size={16} /></span>
                    <div className="max-w-[92%] rounded-2xl rounded-tl-sm border border-slate-700 bg-[#111C32] px-3.5 py-3.5">
                      <p className="text-sm leading-relaxed text-slate-100">Hi{me?.full_name ? ` ${me.full_name.split(" ")[0]}` : ""}. I can summarize the work you can access, help you plan tasks, find deadlines, and answer questions about your documents.</p>
                      <div className="mt-3 flex flex-wrap gap-2">{prompts.map((prompt) => <button key={prompt} type="button" onClick={() => runQuestion(prompt)} className="rounded-full border border-slate-600 px-2.5 py-1.5 text-left text-xs text-slate-300 transition hover:border-blue-400/60 hover:text-white">{prompt}</button>)}</div>
                    </div>
                  </div>
                ) : messages.map((message, index) => <ChatMessage key={message.id} message={message} isLastAssistant={message.role === "assistant" && index === messages.length - 1} copied={copiedId === message.id} escalated={!!escalatedIds[message.id]} canEscalate={me?.role !== "client"} onCopy={() => copyResponse(message)} onRegenerate={regenerate} onEscalate={async () => {
                  const prevUser = messages[index - 1]?.role === "user" ? messages[index - 1].content : "Technical Question";
                  try {
                    await techQuestions.createQuestion.mutateAsync({
                      askedBy: me.id,
                      askedByName: me.full_name || me.email,
                      title: prevUser.slice(0, 140),
                      description: `Escalated from QUADE Assist:\n\n${message.content.slice(0, 1200)}`,
                      isBlocking: true,
                    });
                    setEscalatedIds((prev) => ({ ...prev, [message.id]: true }));
                    toast.success("Escalated to Technical Questions for PM / Team Lead review.");
                  } catch (e) {
                    toast.error(e.message || "Could not escalate question.");
                  }
                }} />)}

                {pendingTurn?.question && <div className="flex justify-end"><div className="max-w-[85%] rounded-2xl rounded-tr-sm bg-blue-600 px-3.5 py-3 text-sm text-white">{pendingTurn.question}</div></div>}
                {pendingTurn && <div className="flex items-start gap-2.5"><span className="mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-blue-500/15 text-blue-300"><Bot size={15} /></span>{streamedAnswer ? <div className="max-w-[90%] rounded-2xl rounded-tl-sm border border-slate-700 bg-[#111C32] px-3.5 py-3 text-sm text-slate-100"><MarkdownMessage content={streamedAnswer}/><span className="ml-1 inline-block h-3 w-1 animate-pulse bg-sky-300 align-middle" aria-label="Response is streaming"/></div> : <div className="flex items-center gap-1 rounded-2xl rounded-tl-sm border border-slate-700 bg-[#111C32] px-4 py-3" aria-label="QUADE Assist is thinking"><span className="h-1.5 w-1.5 animate-bounce rounded-full bg-sky-300 [animation-delay:-0.2s]"/><span className="h-1.5 w-1.5 animate-bounce rounded-full bg-sky-300 [animation-delay:-0.1s]"/><span className="h-1.5 w-1.5 animate-bounce rounded-full bg-sky-300"/></div>}</div>}
                {error && <p role="alert" className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2.5 text-xs leading-relaxed text-amber-200">{error}</p>}
              </div>
              {selectedDocs.length > 0 && <div className="flex flex-wrap gap-1.5 border-t border-slate-800 px-3 py-2">{selectedDocs.map((id) => { const doc = documentsQ.data?.find((item) => item.id === id); return doc && <span key={id} className="inline-flex max-w-full items-center gap-1 rounded-full border border-sky-500/30 bg-sky-500/10 px-2 py-1 text-[11px] text-sky-100"><FileText size={11}/><span className="max-w-40 truncate">{doc.filename}</span><button type="button" aria-label={`Remove ${doc.filename} from this chat`} onClick={() => toggleDocument(id)}><X size={12}/></button></span>; })}</div>}
              <form onSubmit={(event) => { event.preventDefault(); runQuestion(); }} className="border-t border-slate-700 bg-[#111C32] p-2.5 sm:p-3">
                <div className="flex items-end gap-2">
                  <label htmlFor="quade-assist-input" className="sr-only">Ask QUADE Assist</label>
                  <textarea id="quade-assist-input" value={draft} onChange={(event) => setDraft(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); runQuestion(); } }} placeholder={language === "ta" ? "உங்கள் கேள்வியை எழுதுங்கள்…" : "Ask about your projects, tasks, or files…"} rows={1} maxLength={4000} autoComplete="off" className="max-h-28 min-h-11 min-w-0 flex-1 resize-y rounded-xl border border-slate-700 bg-[#0D172A] px-3.5 py-3 text-sm text-white outline-none placeholder:text-slate-500 focus:border-blue-500 focus-visible:ring-2 focus-visible:ring-blue-500/40" />
                  <button type="button" onClick={() => { setShowDocuments((value) => !value); setShowHistory(false); }} title="Choose a document" aria-label="Choose documents for a question" aria-pressed={showDocuments} className={`grid h-11 w-11 shrink-0 place-items-center rounded-xl transition ${selectedDocs.length ? "bg-sky-500/15 text-sky-200" : "text-slate-300 hover:bg-white/10 hover:text-white"}`}><Paperclip size={17}/></button>
                  <input ref={fileRef} type="file" accept=".pdf,.docx,.xlsx,.xlsm,.xls,.csv,application/pdf" hidden onChange={(event) => { uploadFile(event.target.files?.[0]); event.target.value = ""; }} />
                  <button type="submit" disabled={!draft.trim() || busy} aria-label="Send message" className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-blue-600 text-white transition hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-45"><Send size={17}/></button>
                </div>
                <div className="mt-1.5 flex items-center justify-between px-1 text-[10px] text-slate-500"><span>{language === "ta" ? "தமிழ் அல்லது ஆங்கிலத்தில் கேளுங்கள்" : "Uses only information your account can access"}</span><span>{draft.length}/4000</span></div>
              </form>
            </>
          )}
        </section>
      )}

      <button type="button" onClick={() => setOpen((current) => !current)} aria-label={open ? "Close QUADE Assist" : "Open QUADE Assist"} aria-expanded={open} className="fixed bottom-4 right-4 z-[66] inline-flex h-12 items-center gap-2 rounded-full border border-blue-300/25 bg-blue-600 px-4 text-sm font-semibold text-white shadow-lg shadow-blue-950/50 transition hover:-translate-y-0.5 hover:bg-blue-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300 sm:bottom-6 sm:right-6">
        {open ? <ChevronDown size={18} /> : <MessageCircle size={18} />}<span>QUADE Assist</span>
      </button>
    </>
  );
}

function ChatMessage({ message, isLastAssistant, copied, escalated, canEscalate, onCopy, onRegenerate, onEscalate }) {
  if (message.role === "user") return <div className="flex justify-end"><div className="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl rounded-tr-sm bg-blue-600 px-3.5 py-3 text-sm leading-relaxed text-white">{message.content}</div></div>;
  return (
    <div className="flex items-start gap-2.5">
      <span className="mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-blue-500/15 text-blue-300"><Bot size={15}/></span>
      <div className="min-w-0 max-w-[90%] rounded-2xl rounded-tl-sm border border-slate-700 bg-[#111C32] px-3.5 py-3">
        <MarkdownMessage content={message.content}/>
        <div className="mt-2 flex flex-wrap items-center gap-1 border-t border-slate-700/60 pt-2">
          <button type="button" onClick={onCopy} aria-label="Copy response" title="Copy response" className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-slate-400 transition hover:bg-white/5 hover:text-white">{copied ? <Check size={12}/> : <Copy size={12}/>} {copied ? "Copied" : "Copy"}</button>
          {isLastAssistant && <button type="button" onClick={onRegenerate} aria-label="Regenerate response" title="Regenerate response" className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-slate-400 transition hover:bg-white/5 hover:text-white"><LoaderCircle size={12}/>Regenerate</button>}
          {canEscalate && (
            <button type="button" disabled={escalated} onClick={onEscalate} className={`ml-auto inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] transition ${escalated ? "text-emerald-300" : "text-amber-300 hover:bg-amber-500/10"}`}>
              <HelpCircle size={12} /> {escalated ? "Escalated" : "Escalate to PM/TL"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function LoadingState({ text }) { return <div className="flex items-center justify-center gap-2 py-8 text-xs text-slate-400"><LoaderCircle size={15} className="animate-spin"/>{text}</div>; }
