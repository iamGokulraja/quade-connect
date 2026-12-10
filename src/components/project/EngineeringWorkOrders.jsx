import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertCircle, CheckCircle2, ClipboardList, Clock3, Filter, LoaderCircle, Plus, Search } from "lucide-react";
import { getEngineeringWorkOrders } from "../../lib/engineeringApi";
import { Card, Empty, ErrorBox, Field, Modal, btnGhost, btnPrimary, inputCls } from "../ui";
import { supabase } from "../../lib/supabaseClient";
import toast from "../../lib/toast";

const label = (value) => String(value || "Pending").replaceAll("_", " ");
const dateLabel = (value) => value ? new Date(`${value}T00:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : "—";
const statusStyle = (value) => {
  const status = String(value || "").toLowerCase();
  if (status.includes("complete") || status === "done" || status.includes("approved")) return "border-emerald-500/30 bg-emerald-500/10 text-emerald-300";
  if (status.includes("progress") || status.includes("review") || status.includes("ready")) return "border-blue-500/30 bg-blue-500/10 text-blue-300";
  if (status.includes("blocked") || status.includes("rework") || status.includes("overdue") || status.includes("reject")) return "border-rose-500/30 bg-rose-500/10 text-rose-300";
  return "border-slate-600 bg-slate-800/70 text-slate-300";
};
const minutes = (value) => Number(value || 0).toLocaleString(undefined, { maximumFractionDigits: 1 });

const emptyOrder = { wo_number: "", code: "", room_name: "", scope: "", work_type: "3D & 2D", product_type: "", priority: "MEDIUM", due_date: "", quantity: "1", level: "", mod_number: "", rfi_ref: "" };
const emptyActivity = { category: "engineering", task_name: "", status: "Pending", estimated_hours: "", planned_date: "" };

export default function EngineeringWorkOrders({ project, me }) {
  const [view, setView] = useState("table");
  const [term, setTerm] = useState("");
  const [workType, setWorkType] = useState("all");
  const [status, setStatus] = useState("all");
  const [selected, setSelected] = useState(null);
  const [orderForm, setOrderForm] = useState(null);
  const [activityForm, setActivityForm] = useState(null);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState("");
  const canManage = ["admin", "project_manager", "team_lead"].includes(me?.role);
  const query = useQuery({
    queryKey: ["engineering-work-orders", project.id],
    queryFn: () => getEngineeringWorkOrders(project.id),
    enabled: Boolean(project.id),
    staleTime: 30_000,
    refetchOnWindowFocus: true,
  });

  if (query.isPending) return <Card className="p-8"><div className="flex items-center justify-center gap-3 text-sm text-slate-400"><LoaderCircle size={18} className="animate-spin" /> Loading work orders…</div></Card>;
  if (query.isError) return <Card className="p-6"><div role="alert" className="flex items-start gap-3 text-sm text-rose-300"><AlertCircle size={18} className="mt-0.5 shrink-0" /><div><p className="font-semibold">Work orders are temporarily unavailable</p><p className="mt-1 text-slate-400">{query.error.message}</p><button className="mt-3 rounded-lg border border-slate-600 px-3 py-1.5 text-slate-200 hover:bg-slate-800" onClick={() => query.refetch()}>Try again</button></div></div></Card>;

  const payload = query.data;
  if (!payload?.project_linked) return <Card className="p-8"><Empty title="Project is unavailable" text="This project is not visible to your account." /></Card>;

  const saveOrder = async (event) => {
    event.preventDefault();
    setFormError("");
    if (!orderForm?.room_name.trim() || !orderForm?.scope.trim()) return setFormError("Enter the package name and work scope.");
    setSaving(true);
    const values = {
      project_id: project.id,
      wo_number: orderForm.wo_number.trim() || `WO-${Date.now()}`,
      code: orderForm.code.trim() || null,
      title: orderForm.room_name.trim(), room_name: orderForm.room_name.trim(), scope: orderForm.scope.trim(),
      work_type: orderForm.work_type, product_type: orderForm.product_type.trim() || null,
      priority: orderForm.priority, due_date: orderForm.due_date || null,
      quantity: Math.max(1, Number(orderForm.quantity) || 1), level: orderForm.level.trim() || null,
      mod_number: orderForm.mod_number.trim() || null, rfi_ref: orderForm.rfi_ref.trim() || null,
      status: orderForm.id ? orderForm.status : "Pending",
      ...(orderForm.id ? { updated_by: me.id } : { created_by: me.id }),
    };
    const result = orderForm.id
      ? await supabase.from("engineering_work_orders").update(values).eq("id", orderForm.id)
      : await supabase.from("engineering_work_orders").insert(values);
    setSaving(false);
    if (result.error) return setFormError(result.error.message);
    setOrderForm(null);
    await query.refetch();
    toast.success(orderForm.id ? "Work order updated." : "Work order created.");
  };

  const saveActivity = async (event) => {
    event.preventDefault();
    setFormError("");
    if (!activityForm?.task_name.trim()) return setFormError("Enter an activity name.");
    setSaving(true);
    const { error } = await supabase.from("engineering_work_order_breakdowns").insert({
      project_id: project.id, work_order_id: activityForm.work_order_id,
      category: activityForm.category, task_name: activityForm.task_name.trim(),
      status: activityForm.status, estimated_hours: Number(activityForm.estimated_hours) || 0,
      planned_date: activityForm.planned_date || null,
      sequence_order: (activityForm.order.breakdowns?.length || 0) + 1,
    });
    setSaving(false);
    if (error) return setFormError(error.message);
    setActivityForm(null);
    await query.refetch();
    toast.success("WBS activity added.");
  };

  const updateActivityStatus = async (item, status) => {
    const { error } = await supabase.from("engineering_work_order_breakdowns").update({
      status, completed_at: ["completed", "approved", "done"].includes(status.toLowerCase()) ? new Date().toISOString() : null,
    }).eq("id", item.id);
    if (error) return toast.error(error.message || "Could not update the activity status.");
    await query.refetch();
    toast.success("Activity status updated.");
  };

  return <>
    <WorkOrderBrowser project={project} me={me} canManage={canManage} orders={payload.items} view={view} setView={setView} term={term} setTerm={setTerm} workType={workType} setWorkType={setWorkType} status={status} setStatus={setStatus} selected={selected} setSelected={setSelected} onCreate={() => { setFormError(""); setOrderForm({ ...emptyOrder }); }} onEdit={(order) => { setFormError(""); setOrderForm({ ...emptyOrder, ...order, wo_number: order.work_order_number || "", due_date: order.due_date || "" }); }} onAddActivity={(order) => { setFormError(""); setActivityForm({ ...emptyActivity, work_order_id: order.id, order }); }} onUpdateActivity={updateActivityStatus} />
    {orderForm && <Modal title={orderForm.id ? "Edit work order" : "Create work order"} subtitle="Keep the engineering package details in the project workspace." onClose={() => !saving && setOrderForm(null)} footer={<><button className={btnGhost} disabled={saving} onClick={() => setOrderForm(null)}>Cancel</button><button form="engineering-work-order-form" type="submit" className={btnPrimary} disabled={saving}>{saving ? "Saving…" : orderForm.id ? "Save changes" : "Create work order"}</button></>}>
      <form id="engineering-work-order-form" onSubmit={saveOrder} className="space-y-4"><ErrorBox error={formError} />
        <div className="grid gap-4 sm:grid-cols-2"><Field label="Work order number"><input className={inputCls} value={orderForm.wo_number} onChange={(event) => setOrderForm({ ...orderForm, wo_number: event.target.value })} placeholder="Generated if blank" /></Field><Field label="Code"><input className={inputCls} value={orderForm.code || ""} onChange={(event) => setOrderForm({ ...orderForm, code: event.target.value })} placeholder="Optional reference" /></Field></div>
        <Field label="Package / room"><input className={inputCls} required value={orderForm.room_name} onChange={(event) => setOrderForm({ ...orderForm, room_name: event.target.value })} placeholder="e.g. Lobby reception desk" /></Field>
        <Field label="Scope"><textarea className={inputCls} required rows={3} value={orderForm.scope} onChange={(event) => setOrderForm({ ...orderForm, scope: event.target.value })} placeholder="Describe the work included" /></Field>
        <div className="grid gap-4 sm:grid-cols-2"><Field label="Work type"><select className={inputCls} value={orderForm.work_type} onChange={(event) => setOrderForm({ ...orderForm, work_type: event.target.value })}><option>3D &amp; 2D</option><option>3D</option><option>2D</option></select></Field><Field label="Product type"><input className={inputCls} value={orderForm.product_type} onChange={(event) => setOrderForm({ ...orderForm, product_type: event.target.value })} placeholder="Optional" /></Field></div>
        <div className="grid gap-4 sm:grid-cols-3"><Field label="Due date"><input type="date" className={inputCls} value={orderForm.due_date} onChange={(event) => setOrderForm({ ...orderForm, due_date: event.target.value })} /></Field><Field label="Priority"><select className={inputCls} value={orderForm.priority} onChange={(event) => setOrderForm({ ...orderForm, priority: event.target.value })}><option>LOW</option><option>MEDIUM</option><option>HIGH</option><option>URGENT</option></select></Field><Field label="Quantity"><input type="number" min="1" className={inputCls} value={orderForm.quantity} onChange={(event) => setOrderForm({ ...orderForm, quantity: event.target.value })} /></Field></div>
      </form>
    </Modal>}
    {activityForm && <Modal title="Add WBS activity" subtitle={`Add a tracked activity to ${activityForm.order.room_name || activityForm.order.wo_number}.`} onClose={() => !saving && setActivityForm(null)} footer={<><button className={btnGhost} disabled={saving} onClick={() => setActivityForm(null)}>Cancel</button><button form="engineering-wbs-form" type="submit" className={btnPrimary} disabled={saving}>{saving ? "Saving…" : "Add activity"}</button></>}>
      <form id="engineering-wbs-form" onSubmit={saveActivity} className="space-y-4"><ErrorBox error={formError} /><Field label="Activity"><input autoFocus className={inputCls} required maxLength={160} value={activityForm.task_name} onChange={(event) => setActivityForm({ ...activityForm, task_name: event.target.value })} placeholder="e.g. Prepare elevation drawings" /></Field><div className="grid gap-4 sm:grid-cols-2"><Field label="Workstream"><select className={inputCls} value={activityForm.category} onChange={(event) => setActivityForm({ ...activityForm, category: event.target.value })}><option value="engineering">Engineering</option><option value="qc">Quality control</option></select></Field><Field label="Estimated hours"><input type="number" min="0" step="0.25" className={inputCls} value={activityForm.estimated_hours} onChange={(event) => setActivityForm({ ...activityForm, estimated_hours: event.target.value })} /></Field></div><div className="grid gap-4 sm:grid-cols-2"><Field label="Planned date"><input type="date" className={inputCls} value={activityForm.planned_date} onChange={(event) => setActivityForm({ ...activityForm, planned_date: event.target.value })} /></Field><Field label="Status"><select className={inputCls} value={activityForm.status} onChange={(event) => setActivityForm({ ...activityForm, status: event.target.value })}><option>Pending</option><option>In Progress</option><option>Ready for QC</option></select></Field></div></form>
    </Modal>}
  </>;
}

function WorkOrderBrowser({ project, me, canManage, orders, view, setView, term, setTerm, workType, setWorkType, status, setStatus, selected, setSelected, onCreate, onEdit, onAddActivity, onUpdateActivity }) {
  const filtered = useMemo(() => orders.filter((order) => {
    const query = term.trim().toLowerCase();
    const matchesText = !query || [order.room_name, order.title, order.code, order.work_order_number, order.rfi_ref, order.product_type, order.scope].some((value) => String(value || "").toLowerCase().includes(query));
    const matchesType = workType === "all" || String(order.work_type || "3D & 2D").toLowerCase() === workType;
    const state = `${order.status || ""} ${order.engineering_status || ""} ${order.qc_status || ""}`.toLowerCase();
    const matchesStatus = status === "all" || (status === "pending" ? /pending|draft|assigned/.test(state) : status === "progress" ? state.includes("progress") : status === "qc" ? /qc|review|ready/.test(state) : /approved|complete|done/.test(state));
    return matchesText && matchesType && matchesStatus;
  }), [orders, term, workType, status]);
  const active = orders.find((order) => order.id === selected);
  const modes = [["table", "Table"], ["wbs", "WBS"], ["queue", "Queue"]];

  return <Card className="overflow-hidden">
    <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-700/70 px-5 py-4">
      <div className="flex items-center gap-3"><span className="grid h-10 w-10 place-items-center rounded-xl bg-blue-500/10 text-blue-300"><ClipboardList size={19} /></span><div><h2 className="font-semibold text-white">Work orders &amp; WBS{project.project_number ? ` · ${project.project_number}` : ""}</h2><p className="text-sm text-slate-400">Engineering packages, QC progress and planned work</p></div></div>
      <div className="flex items-center gap-2"><span className="rounded-full border border-slate-700 bg-slate-900/60 px-3 py-1 text-xs text-slate-300">{filtered.length} of {orders.length} work orders</span>{canManage && <button type="button" onClick={onCreate} className={`${btnPrimary} !px-3 !py-2 text-xs`}><Plus size={14} /> New work order</button>}</div>
    </header>

    <div className="flex flex-col gap-3 border-b border-slate-700/60 bg-slate-900/20 p-4 lg:flex-row lg:items-center lg:justify-between">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[220px] flex-1 sm:flex-none"><Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" /><input aria-label="Search work orders" value={term} onChange={(event) => setTerm(event.target.value)} placeholder="Search room, code, RFI…" className={`${inputCls} !w-full !py-2 !pl-9 text-sm sm:!w-64`} /></div>
        <label className="sr-only" htmlFor="engineering-work-type">Filter work type</label><select id="engineering-work-type" value={workType} onChange={(event) => setWorkType(event.target.value)} className={`${inputCls} !w-auto !py-2 text-sm`}><option value="all">All work types</option><option value="3d & 2d">3D &amp; 2D</option><option value="3d">3D</option><option value="2d">2D</option></select>
        <label className="sr-only" htmlFor="engineering-work-status">Filter status</label><select id="engineering-work-status" value={status} onChange={(event) => setStatus(event.target.value)} className={`${inputCls} !w-auto !py-2 text-sm`}><option value="all">All statuses</option><option value="pending">Pending / assigned</option><option value="progress">In progress</option><option value="qc">Ready for QC</option><option value="approved">Approved / complete</option></select>
      </div>
      <div className="inline-flex w-fit items-center gap-1 rounded-lg border border-slate-700 bg-[#0D172A] p-1" role="tablist" aria-label="Work order view">
        {modes.map(([key, text]) => <button key={key} type="button" role="tab" aria-selected={view === key} onClick={() => setView(key)} className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${view === key ? "bg-blue-600 text-white" : "text-slate-400 hover:text-white"}`}>{text}</button>)}
      </div>
    </div>

    {filtered.length ? <>
      {view === "table" && <div className="overflow-x-auto"><table className="w-full min-w-[780px] text-left text-sm"><thead className="sticky top-0 border-b border-slate-700/70 bg-[#111C32] text-[11px] uppercase tracking-wide text-slate-400"><tr><th className="px-4 py-3">WO code</th><th className="px-4 py-3">Room / package</th><th className="px-4 py-3">Work type</th><th className="px-4 py-3 text-right">Engineering est. / actual</th><th className="px-4 py-3 text-right">QC est. / actual</th><th className="px-4 py-3">Status</th><th className="px-4 py-3">Due</th></tr></thead><tbody className="divide-y divide-slate-800/80">{filtered.map((order) => <tr key={order.id} onClick={() => setSelected(selected === order.id ? null : order.id)} className={`cursor-pointer transition-colors hover:bg-slate-800/40 ${selected === order.id ? "bg-blue-500/10" : ""}`}><td className="whitespace-nowrap px-4 py-3 font-mono text-xs font-semibold text-blue-300">{order.code || order.work_order_number || "—"}{order.is_mockup && <span className="ml-2 rounded bg-amber-500/10 px-1.5 py-0.5 font-sans text-[10px] text-amber-300">MOCKUP</span>}</td><td className="max-w-[220px] px-4 py-3"><p className="truncate font-medium text-slate-100">{order.room_name || order.title || order.scope || "Untitled package"}</p><p className="truncate text-xs text-slate-500">{[order.mod_number, order.level, order.product_type].filter(Boolean).join(" · ") || "Engineering package"}</p></td><td className="whitespace-nowrap px-4 py-3 text-xs text-slate-300">{order.work_type || "3D & 2D"}</td><td className="whitespace-nowrap px-4 py-3 text-right text-xs text-slate-400">{minutes(order.engineering_estimated_hours)}h <span className="text-slate-600">/</span> <span className="text-blue-300">{minutes(order.engineering_actual_hours)}h</span></td><td className="whitespace-nowrap px-4 py-3 text-right text-xs text-slate-400">{minutes(order.qc_estimated_hours)}h <span className="text-slate-600">/</span> <span className="text-blue-300">{minutes(order.qc_actual_hours)}h</span></td><td className="px-4 py-3"><StatusPill value={order.status} /></td><td className="whitespace-nowrap px-4 py-3 text-xs text-slate-400">{dateLabel(order.due_date)}</td></tr>)}</tbody></table></div>}

      {view === "wbs" && <div className="space-y-3 p-4">{filtered.map((order) => <WorkOrderCard key={order.id} order={order} onSelect={() => setSelected(selected === order.id ? null : order.id)} selected={selected === order.id} showBreakdowns />)}</div>}

      {view === "queue" && <div className="grid gap-4 p-4 md:grid-cols-2">{[["Engineering queue", (order) => !/complete|done|approved/i.test(order.engineering_status || order.status || "")], ["QC queue", (order) => !/complete|done|approved/i.test(order.qc_status || "")]].map(([heading, filterFn]) => <section key={heading} className="rounded-xl border border-slate-700/70 bg-[#0D172A] p-3"><h3 className="mb-3 flex items-center gap-2 px-1 text-sm font-semibold text-slate-200"><Filter size={14} className="text-blue-300" />{heading}</h3><div className="space-y-2">{filtered.filter(filterFn).map((order) => <button type="button" key={order.id} onClick={() => setSelected(selected === order.id ? null : order.id)} className={`w-full rounded-lg border p-3 text-left transition-colors ${selected === order.id ? "border-blue-500/50 bg-blue-500/10" : "border-slate-700/60 bg-slate-900/40 hover:border-slate-600"}`}><div className="flex items-center justify-between gap-2"><span className="truncate text-sm font-medium text-slate-100">{order.room_name || order.title || order.code}</span><StatusPill value={heading.startsWith("QC") ? order.qc_status : order.engineering_status || order.status} /></div><p className="mt-1 text-xs text-slate-500">{order.code || order.work_order_number || "Work order"} · due {dateLabel(order.due_date)}</p></button>)}{filtered.filter(filterFn).length === 0 && <p className="px-1 py-3 text-xs text-slate-500">Nothing pending in this queue.</p>}</div></section>)}</div>}
      {active && <WorkOrderDetails order={active} me={me} canManage={canManage} onClose={() => setSelected(null)} onEdit={() => onEdit(active)} onAddActivity={() => onAddActivity(active)} onUpdateActivity={onUpdateActivity} />}
    </> : <div className="p-8"><Empty title="No matching work orders" text="Adjust the search or filters to see other work orders." /></div>}
    <footer className="flex items-center gap-2 border-t border-slate-700/60 px-5 py-3 text-xs text-slate-500"><Clock3 size={13} /> Work orders and WBS activities are secured by your Supabase access</footer>
  </Card>;
}

function WorkOrderCard({ order, onSelect, selected, showBreakdowns = false }) {
  return <button type="button" onClick={onSelect} className={`w-full rounded-xl border p-4 text-left transition-colors ${selected ? "border-blue-500/50 bg-blue-500/5" : "border-slate-700/70 bg-[#0D172A] hover:border-slate-600"}`}><div className="flex flex-wrap items-start justify-between gap-3"><div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><span className="font-mono text-xs font-semibold text-blue-300">{order.code || order.work_order_number || "Work order"}</span><StatusPill value={order.status} />{order.is_mockup && <span className="rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10px] text-amber-300">Mockup</span>}</div><h3 className="mt-1 font-semibold text-white">{order.room_name || order.title || order.scope || "Untitled package"}</h3><p className="mt-1 text-xs text-slate-500">{[order.mod_number, order.level, order.product_type, order.work_type].filter(Boolean).join(" · ") || "Engineering package"}</p></div><div className="text-right text-xs text-slate-400">Due {dateLabel(order.due_date)}<p className="mt-1">{order.breakdowns.length} WBS activities</p></div></div>{showBreakdowns && <div className="mt-4 grid gap-2 sm:grid-cols-2">{order.breakdowns.map((item) => <div key={item.id} className="flex items-center justify-between gap-3 rounded-lg border border-slate-700/60 bg-slate-900/50 px-3 py-2"><span className="min-w-0 truncate text-xs text-slate-200">{item.task_name}</span><StatusPill value={item.status} /></div>)}{order.breakdowns.length === 0 && <p className="text-xs text-slate-500">No WBS activities recorded.</p>}</div>}</button>;
}

function WorkOrderDetails({ order, me, canManage, onClose, onEdit, onAddActivity, onUpdateActivity }) {
  const engineering = order.breakdowns.filter((item) => String(item.category).toLowerCase() === "engineering");
  const qc = order.breakdowns.filter((item) => String(item.category).toLowerCase() === "qc");
  return <section aria-label="Selected work order details" className="border-t border-slate-700/70 bg-[#0B1425] p-4 sm:p-5"><div className="mb-4 flex flex-wrap items-start justify-between gap-3"><div><p className="text-xs font-semibold uppercase tracking-wide text-blue-300">{order.code || order.work_order_number || "Work order"} · Details</p><h3 className="mt-1 text-lg font-semibold text-white">{order.room_name || order.title || order.scope || "Untitled package"}</h3></div><div className="flex gap-2">{canManage && <><button type="button" onClick={onEdit} className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-800">Edit work order</button><button type="button" onClick={onAddActivity} className="rounded-lg border border-blue-500/30 px-3 py-1.5 text-xs font-semibold text-blue-200 hover:bg-blue-500/10">Add WBS activity</button></>}<button type="button" onClick={onClose} className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800">Close details</button></div></div>
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4"><Info label="Work type" value={order.work_type || "3D & 2D"} /><Info label="Product / package" value={order.product_type || order.scope || "—"} /><Info label="Level / module" value={[order.level, order.mod_number].filter(Boolean).join(" · ") || "—"} /><Info label="Quantity" value={order.quantity ?? "—"} /><Info label="Due date" value={dateLabel(order.due_date)} /><Info label="Engineering planned" value={dateLabel(order.engineering_planned_date)} /><Info label="QC planned" value={dateLabel(order.qc_planned_date)} /><Info label="Priority" value={label(order.priority)} /><Info label="RFI reference" value={order.rfi_ref || "—"} /><Info label="Architectural plan" value={order.arch_plan_ref || "—"} /><Info label="Elevation reference" value={order.arch_elevation_ref || "—"} /><Info label="Similar elevation" value={order.similar_elevation_ref || "—"} /></div>
    <div className="mt-4 grid gap-4 lg:grid-cols-2"><BreakdownGroup title="Engineering WBS" items={engineering} canManage={canManage} me={me} onUpdateStatus={onUpdateActivity} /><BreakdownGroup title="QC breakdown" items={qc} canManage={canManage} me={me} onUpdateStatus={onUpdateActivity} /></div>
  </section>;
}

function BreakdownGroup({ title, items, canManage, me, onUpdateStatus }) {
  return <div className="overflow-hidden rounded-xl border border-slate-700/70"><div className="flex items-center justify-between border-b border-slate-700/60 bg-slate-900/40 px-3 py-2.5"><h4 className="text-xs font-semibold text-slate-200">{title}</h4><span className="text-[11px] text-slate-500">{items.length} items</span></div>{items.length ? <ul className="divide-y divide-slate-800">{items.map((item) => {
    const assigned = me?.role === "employee" ? item.assigned_engineer_id === me.id : me?.role === "qc" ? item.assigned_qc_id === me.id : false;
    const canUpdate = canManage || assigned;
    return <li key={item.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 px-3 py-2.5"><div className="min-w-0"><p className="truncate text-xs text-slate-200">{item.task_name}</p><p className="mt-1 text-[11px] text-slate-500">Planned {dateLabel(item.planned_date)} · {minutes(item.actual_hours)}h actual / {minutes(item.estimated_hours)}h estimated</p></div>{canUpdate ? <label className="sr-only" htmlFor={`wbs-status-${item.id}`}>Update {item.task_name} status</label> : null}{canUpdate ? <select id={`wbs-status-${item.id}`} value={item.status} onChange={(event) => onUpdateStatus(item, event.target.value)} className="max-w-36 rounded-lg border border-slate-700 bg-[#0D172A] px-2 py-1.5 text-[11px] text-slate-200"><option>Pending</option><option>In Progress</option><option>Ready for QC</option><option>Completed</option><option>Approved</option></select> : <StatusPill value={item.status} />}</li>;
  })}</ul> : <p className="px-3 py-4 text-xs text-slate-500">No activities recorded.</p>}</div>;
}

function Info({ label: title, value }) {
  return <div className="min-w-0 rounded-lg border border-slate-700/60 bg-slate-900/40 px-3 py-2.5"><p className="text-[11px] text-slate-500">{title}</p><p className="mt-1 break-words text-xs font-medium text-slate-200">{value}</p></div>;
}

function StatusPill({ value }) {
  return <span className={`inline-flex max-w-full items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium ${statusStyle(value)}`}>{["approved", "complete", "completed", "done"].includes(String(value || "").toLowerCase()) && <CheckCircle2 size={11} />}{label(value)}</span>;
}
