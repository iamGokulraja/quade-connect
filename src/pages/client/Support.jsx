import { useMemo, useState } from "react";
import { LifeBuoy, MessageSquareText, Plus, Send, ShieldCheck } from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { supabase } from "../../lib/supabaseClient";
import { useClientRequests } from "../../hooks/client";
import { Card, Empty, ErrorBox, Field, Loading, Modal, Page, btnGhost, btnPrimary, inputCls } from "../../components/ui";
import toast from "../../lib/toast";

const EMPTY = { subject: "", message: "", request_id: "" };
const statusStyle = {
  open: "border-sky-400/20 bg-sky-400/10 text-sky-200",
  in_progress: "border-amber-400/20 bg-amber-400/10 text-amber-200",
  resolved: "border-emerald-400/20 bg-emerald-400/10 text-emerald-200",
  closed: "border-slate-500/30 bg-slate-500/10 text-slate-300",
};

function stamp(value) {
  if (!value) return "";
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
}

export default function ClientSupport() {
  const queryClient = useQueryClient();
  const projectsQ = useClientRequests();
  const [modal, setModal] = useState(false);
  const [form, setForm] = useState(EMPTY);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState("");
  const ticketsQ = useQuery({
    queryKey: ["client-support-tickets"],
    refetchInterval: 60_000,
    queryFn: async () => {
      const { data: { user }, error: authError } = await supabase.auth.getUser();
      if (authError || !user) throw new Error("Please sign in again to view support requests.");
      const { data, error } = await supabase.from("client_support_tickets").select("*").eq("client_id", user.id).order("created_at", { ascending: false });
      if (error) throw error;
      return data || [];
    },
  });

  const projectNames = useMemo(() => new Map((projectsQ.data || []).map((project) => [project.id, project.name])), [projectsQ.data]);
  const submit = async (event) => {
    event.preventDefault();
    setFormError("");
    if (!form.subject.trim() || !form.message.trim()) {
      setFormError("Add a subject and a short description so our team can help.");
      return;
    }
    setSaving(true);
    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (authError || !user) {
      setSaving(false);
      setFormError("Your session expired. Sign in again and retry.");
      return;
    }
    const { error } = await supabase.from("client_support_tickets").insert({
      client_id: user.id,
      request_id: form.request_id || null,
      subject: form.subject.trim(),
      message: form.message.trim(),
    });
    setSaving(false);
    if (error) {
      setFormError(error.message.includes("client_support_tickets") ? "Support is not configured yet. Run the Supabase SQL provided with this update, then try again." : error.message);
      return;
    }
    setModal(false);
    setForm(EMPTY);
    await queryClient.invalidateQueries({ queryKey: ["client-support-tickets"] });
    toast.success("Your support request was sent.");
  };

  return (
    <Page eyebrow="Client workspace" title="Support" subtitle="Send a question to the QUADE Connect team and follow its status."
      actions={<button type="button" className={btnPrimary} onClick={() => { setFormError(""); setModal(true); }}><Plus size={16} /> New support request</button>}>
      <ErrorBox error={ticketsQ.error} />
      <div className="mb-6 grid gap-4 md:grid-cols-[minmax(0,1fr)_300px]">
        <Card className="relative overflow-hidden border-sky-400/20 bg-gradient-to-br from-[#142642] via-[#111C32] to-[#111C32]">
          <div className="flex items-start gap-4 p-5 sm:p-6">
            <span className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl border border-sky-300/20 bg-sky-400/10 text-sky-300"><LifeBuoy size={23} /></span>
            <div><h2 className="text-lg font-semibold text-white">How can we help?</h2><p className="mt-1 max-w-2xl text-sm leading-6 text-slate-300">Share a project question or an issue with your workspace. Our team will review it and update the request here.</p></div>
          </div>
        </Card>
        <div className="rounded-2xl border border-slate-700/70 bg-[#111C32] p-5">
          <div className="flex items-center gap-2 text-sm font-semibold text-white"><ShieldCheck size={17} className="text-emerald-300" /> Private to your account</div>
          <p className="mt-2 text-xs leading-5 text-slate-400">You can see support requests submitted from your account. Project details are optional.</p>
          <p className="mt-4 text-2xl font-bold text-white">{ticketsQ.isLoading ? "…" : ticketsQ.data?.length || 0}<span className="ml-2 text-sm font-medium text-slate-400">requests</span></p>
        </div>
      </div>

      {ticketsQ.isLoading ? <Loading text="Loading your support requests…" /> : ticketsQ.error ? null : ticketsQ.data?.length ? (
        <div className="space-y-3">
          {ticketsQ.data.map((ticket) => (
            <article key={ticket.id} className="rounded-2xl border border-slate-700/70 bg-[#111C32] p-4 transition-colors hover:border-slate-600 sm:p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex min-w-0 items-start gap-3"><span className="mt-0.5 grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-slate-800 text-slate-300"><MessageSquareText size={17} /></span><div className="min-w-0"><h3 className="font-semibold text-white">{ticket.subject}</h3><p className="mt-1 text-xs text-slate-500">Submitted {stamp(ticket.created_at)}{ticket.request_id && projectNames.has(ticket.request_id) ? ` · ${projectNames.get(ticket.request_id)}` : ""}</p></div></div>
                <span className={`rounded-full border px-2.5 py-1 text-xs font-semibold capitalize ${statusStyle[ticket.status] || statusStyle.open}`}>{String(ticket.status || "open").replaceAll("_", " ")}</span>
              </div>
              <p className="mt-4 whitespace-pre-wrap pl-12 text-sm leading-6 text-slate-300">{ticket.message}</p>
              {ticket.staff_reply && <div className="ml-12 mt-4 rounded-xl border border-blue-400/20 bg-blue-400/[0.06] p-3"><p className="text-[11px] font-semibold uppercase tracking-wide text-blue-300">Team response</p><p className="mt-1 whitespace-pre-wrap text-sm leading-6 text-slate-200">{ticket.staff_reply}</p></div>}
            </article>
          ))}
        </div>
      ) : <Card><Empty icon={MessageSquareText} title="No support requests yet" text="When you contact the team, your request and its status will appear here." /></Card>}

      {modal && <Modal title="New support request" subtitle="Give the team enough detail to understand what you need." onClose={() => !saving && setModal(false)} footer={<><button className={btnGhost} disabled={saving} onClick={() => setModal(false)}>Cancel</button><button form="client-support-form" type="submit" className={btnPrimary} disabled={saving}><Send size={15} />{saving ? "Sending…" : "Send request"}</button></>}>
        <form id="client-support-form" onSubmit={submit} className="space-y-4">
          <ErrorBox error={formError} />
          <Field label="Related project (optional)"><select className={inputCls} value={form.request_id} onChange={(event) => setForm((current) => ({ ...current, request_id: event.target.value }))}><option value="">General question</option>{(projectsQ.data || []).map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}</select></Field>
          <Field label="Subject"><input className={inputCls} maxLength={160} required value={form.subject} onChange={(event) => setForm((current) => ({ ...current, subject: event.target.value }))} placeholder="Briefly describe your question" /></Field>
          <Field label="Details"><textarea className={inputCls} rows={5} required maxLength={5000} value={form.message} onChange={(event) => setForm((current) => ({ ...current, message: event.target.value }))} placeholder="What do you need help with?" /></Field>
        </form>
      </Modal>}
    </Page>
  );
}
