import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertCircle, CheckCircle2, ClipboardList, Clock3, Filter, LoaderCircle, Search } from "lucide-react";
import { getEngineeringWorkOrders } from "../../lib/engineeringApi";
import { Card, Empty, inputCls } from "../ui";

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

export default function EngineeringWorkOrders({ project }) {
  const [view, setView] = useState("table");
  const [term, setTerm] = useState("");
  const [workType, setWorkType] = useState("all");
  const [status, setStatus] = useState("all");
  const [selected, setSelected] = useState(null);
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
  if (!payload?.project_linked) return <Card className="p-8"><Empty title="Engineering workspace not linked" text="This QUADE Connect project has not been mapped to an engineering project yet." /></Card>;
  if (!payload.items?.length) return <Card className="p-8"><Empty title="No work orders yet" text={payload.identity_linked ? "There are no engineering work orders available for this project." : "Your account has not been linked to an engineering workspace identity."} /></Card>;

  return <WorkOrderBrowser project={project} orders={payload.items} view={view} setView={setView} term={term} setTerm={setTerm} workType={workType} setWorkType={setWorkType} status={status} setStatus={setStatus} selected={selected} setSelected={setSelected} />;
}

function WorkOrderBrowser({ project, orders, view, setView, term, setTerm, workType, setWorkType, status, setStatus, selected, setSelected }) {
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
      <span className="rounded-full border border-slate-700 bg-slate-900/60 px-3 py-1 text-xs text-slate-300">{filtered.length} of {orders.length} work orders</span>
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
      {active && <WorkOrderDetails order={active} onClose={() => setSelected(null)} />}
    </> : <div className="p-8"><Empty title="No matching work orders" text="Adjust the search or filters to see other work orders." /></div>}
    <footer className="flex items-center gap-2 border-t border-slate-700/60 px-5 py-3 text-xs text-slate-500"><Clock3 size={13} /> Synced from the linked engineering database</footer>
  </Card>;
}

function WorkOrderCard({ order, onSelect, selected, showBreakdowns = false }) {
  return <button type="button" onClick={onSelect} className={`w-full rounded-xl border p-4 text-left transition-colors ${selected ? "border-blue-500/50 bg-blue-500/5" : "border-slate-700/70 bg-[#0D172A] hover:border-slate-600"}`}><div className="flex flex-wrap items-start justify-between gap-3"><div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><span className="font-mono text-xs font-semibold text-blue-300">{order.code || order.work_order_number || "Work order"}</span><StatusPill value={order.status} />{order.is_mockup && <span className="rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10px] text-amber-300">Mockup</span>}</div><h3 className="mt-1 font-semibold text-white">{order.room_name || order.title || order.scope || "Untitled package"}</h3><p className="mt-1 text-xs text-slate-500">{[order.mod_number, order.level, order.product_type, order.work_type].filter(Boolean).join(" · ") || "Engineering package"}</p></div><div className="text-right text-xs text-slate-400">Due {dateLabel(order.due_date)}<p className="mt-1">{order.breakdowns.length} WBS activities</p></div></div>{showBreakdowns && <div className="mt-4 grid gap-2 sm:grid-cols-2">{order.breakdowns.map((item) => <div key={item.id} className="flex items-center justify-between gap-3 rounded-lg border border-slate-700/60 bg-slate-900/50 px-3 py-2"><span className="min-w-0 truncate text-xs text-slate-200">{item.task_name}</span><StatusPill value={item.status} /></div>)}{order.breakdowns.length === 0 && <p className="text-xs text-slate-500">No WBS activities recorded.</p>}</div>}</button>;
}

function WorkOrderDetails({ order, onClose }) {
  const engineering = order.breakdowns.filter((item) => String(item.category).toLowerCase() === "engineering");
  const qc = order.breakdowns.filter((item) => String(item.category).toLowerCase() === "qc");
  return <section aria-label="Selected work order details" className="border-t border-slate-700/70 bg-[#0B1425] p-4 sm:p-5"><div className="mb-4 flex flex-wrap items-start justify-between gap-3"><div><p className="text-xs font-semibold uppercase tracking-wide text-blue-300">{order.code || order.work_order_number || "Work order"} · Details</p><h3 className="mt-1 text-lg font-semibold text-white">{order.room_name || order.title || order.scope || "Untitled package"}</h3></div><button type="button" onClick={onClose} className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800">Close details</button></div>
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4"><Info label="Work type" value={order.work_type || "3D & 2D"} /><Info label="Product / package" value={order.product_type || order.scope || "—"} /><Info label="Level / module" value={[order.level, order.mod_number].filter(Boolean).join(" · ") || "—"} /><Info label="Quantity" value={order.quantity ?? "—"} /><Info label="Due date" value={dateLabel(order.due_date)} /><Info label="Engineering planned" value={dateLabel(order.engineering_planned_date)} /><Info label="QC planned" value={dateLabel(order.qc_planned_date)} /><Info label="Priority" value={label(order.priority)} /><Info label="RFI reference" value={order.rfi_ref || "—"} /><Info label="Architectural plan" value={order.arch_plan_ref || "—"} /><Info label="Elevation reference" value={order.arch_elevation_ref || "—"} /><Info label="Similar elevation" value={order.similar_elevation_ref || "—"} /></div>
    <div className="mt-4 grid gap-4 lg:grid-cols-2"><BreakdownGroup title="Engineering WBS" items={engineering} /><BreakdownGroup title="QC breakdown" items={qc} /></div>
  </section>;
}

function BreakdownGroup({ title, items }) {
  return <div className="overflow-hidden rounded-xl border border-slate-700/70"><div className="flex items-center justify-between border-b border-slate-700/60 bg-slate-900/40 px-3 py-2.5"><h4 className="text-xs font-semibold text-slate-200">{title}</h4><span className="text-[11px] text-slate-500">{items.length} items</span></div>{items.length ? <ul className="divide-y divide-slate-800">{items.map((item) => <li key={item.id} className="grid grid-cols-[minmax(0,1fr)_auto] gap-3 px-3 py-2.5"><div className="min-w-0"><p className="truncate text-xs text-slate-200">{item.task_name}</p><p className="mt-1 text-[11px] text-slate-500">Planned {dateLabel(item.planned_date)} · {minutes(item.actual_hours)}h actual / {minutes(item.estimated_hours)}h estimated</p></div><StatusPill value={item.status} /></li>)}</ul> : <p className="px-3 py-4 text-xs text-slate-500">No activities recorded.</p>}</div>;
}

function Info({ label: title, value }) {
  return <div className="min-w-0 rounded-lg border border-slate-700/60 bg-slate-900/40 px-3 py-2.5"><p className="text-[11px] text-slate-500">{title}</p><p className="mt-1 break-words text-xs font-medium text-slate-200">{value}</p></div>;
}

function StatusPill({ value }) {
  return <span className={`inline-flex max-w-full items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium ${statusStyle(value)}`}>{["approved", "complete", "completed", "done"].includes(String(value || "").toLowerCase()) && <CheckCircle2 size={11} />}{label(value)}</span>;
}
