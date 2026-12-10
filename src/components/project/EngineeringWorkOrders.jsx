import { useQuery } from "@tanstack/react-query";
import { AlertCircle, CalendarDays, CheckCircle2, ClipboardList, Clock3, Layers3, LoaderCircle } from "lucide-react";
import { getEngineeringWorkOrders } from "../../lib/engineeringApi";
import { Card, Empty } from "../ui";

const label = (value) => String(value || "Pending").replaceAll("_", " ");
const dateLabel = (value) => value ? new Date(`${value}T00:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : "No due date";
const statusStyle = (value) => {
  const status = String(value || "").toLowerCase();
  if (status.includes("complete") || status === "done" || status === "approved") return "border-emerald-500/30 bg-emerald-500/10 text-emerald-300";
  if (status.includes("progress") || status.includes("review")) return "border-blue-500/30 bg-blue-500/10 text-blue-300";
  if (status.includes("blocked") || status.includes("rework") || status.includes("overdue")) return "border-rose-500/30 bg-rose-500/10 text-rose-300";
  return "border-slate-600 bg-slate-800/70 text-slate-300";
};

function Hours({ value }) {
  return <span>{Number(value || 0).toLocaleString(undefined, { maximumFractionDigits: 1 })}h</span>;
}

export default function EngineeringWorkOrders({ project }) {
  const query = useQuery({
    queryKey: ["engineering-work-orders", project.id],
    queryFn: () => getEngineeringWorkOrders(project.id),
    enabled: Boolean(project.id),
    staleTime: 30_000,
    refetchOnWindowFocus: true,
  });

  if (query.isPending) return <Card className="p-8"><div className="flex items-center justify-center gap-3 text-sm text-slate-400"><LoaderCircle size={18} className="animate-spin" /> Loading engineering work orders…</div></Card>;
  if (query.isError) return <Card className="p-6"><div role="alert" className="flex items-start gap-3 text-sm text-rose-300"><AlertCircle size={18} className="mt-0.5 shrink-0" /><div><p className="font-semibold">Work orders are temporarily unavailable</p><p className="mt-1 text-slate-400">{query.error.message}</p><button className="mt-3 rounded-lg border border-slate-600 px-3 py-1.5 text-slate-200 hover:bg-slate-800" onClick={() => query.refetch()}>Try again</button></div></div></Card>;

  const data = query.data;
  if (!data?.project_linked) return <Card className="p-8"><Empty title="Engineering workspace not linked" text="This QUADE Connect project has not been mapped to an engineering project yet." /></Card>;
  if (!data.items?.length) return <Card className="p-8"><Empty title="No work orders yet" text={data.identity_linked ? "There are no engineering work orders available for this project." : "Your account has not been linked to an engineering workspace identity."} /></Card>;

  return (
    <Card className="overflow-hidden">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-700/70 px-5 py-4">
        <div className="flex items-center gap-3"><span className="grid h-10 w-10 place-items-center rounded-xl bg-blue-500/10 text-blue-300"><ClipboardList size={19} /></span><div><h2 className="font-semibold text-white">Engineering work orders</h2><p className="text-sm text-slate-400">Live data from the linked engineering workspace</p></div></div>
        <span className="rounded-full border border-slate-700 bg-slate-900/60 px-3 py-1 text-xs text-slate-300">{data.items.length} {data.items.length === 1 ? "work order" : "work orders"}</span>
      </header>
      <div className="space-y-3 p-4 sm:p-5">
        {data.items.map((order) => (
          <details key={order.id} className="group rounded-xl border border-slate-700/70 bg-[#0D172A] open:border-blue-500/40">
            <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-4 p-4 [&::-webkit-details-marker]:hidden">
              <div className="min-w-0 flex-1"><div className="flex flex-wrap items-center gap-2"><span className="text-xs font-semibold uppercase tracking-wide text-blue-300">{order.code || "Work order"}</span><span className={`rounded-full border px-2 py-0.5 text-xs ${statusStyle(order.status)}`}>{label(order.status)}</span></div><h3 className="mt-1 truncate font-semibold text-white">{order.title || order.room_name || order.code || "Untitled work order"}</h3><p className="mt-1 text-sm text-slate-400">{[order.room_name, order.room_number && `Room ${order.room_number}`, order.work_type, order.product_type].filter(Boolean).join(" · ") || "Engineering package"}</p></div>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-slate-400"><span className="inline-flex items-center gap-1.5"><CalendarDays size={14} />{dateLabel(order.due_date)}</span><span className="inline-flex items-center gap-1.5"><Layers3 size={14} />{order.breakdowns.length} activities</span><span className="font-medium text-blue-300 transition group-open:rotate-180">⌄</span></div>
            </summary>
            <div className="border-t border-slate-700/60 px-4 pb-4 pt-3">
              <div className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
                <Metric label="Engineering" status={order.engineering_status} estimate={order.engineering_estimated_hours} actual={order.engineering_actual_hours} />
                <Metric label="Quality control" status={order.qc_status} estimate={order.qc_estimated_hours} actual={order.qc_actual_hours} />
                {order.engineer_name && <p className="text-slate-400">Engineer <span className="ml-1 text-slate-200">{order.engineer_name}</span></p>}
                {order.qc_name && <p className="text-slate-400">QC reviewer <span className="ml-1 text-slate-200">{order.qc_name}</span></p>}
              </div>
              {order.breakdowns.length > 0 && <div className="mt-4 overflow-x-auto rounded-lg border border-slate-700/60"><table className="w-full min-w-[620px] text-left text-sm"><thead className="bg-slate-800/60 text-xs uppercase tracking-wide text-slate-400"><tr><th className="px-3 py-2.5 font-medium">Activity</th><th className="px-3 py-2.5 font-medium">Stage</th><th className="px-3 py-2.5 font-medium">Status</th><th className="px-3 py-2.5 font-medium">Hours</th><th className="px-3 py-2.5 font-medium">Planned</th></tr></thead><tbody className="divide-y divide-slate-800">{order.breakdowns.map((item) => <tr key={item.id}><td className="px-3 py-2.5 text-slate-200">{item.task_name}</td><td className="px-3 py-2.5 capitalize text-slate-400">{label(item.category)}</td><td className="px-3 py-2.5"><span className={`rounded-full border px-2 py-0.5 text-xs ${statusStyle(item.status)}`}>{label(item.status)}</span></td><td className="px-3 py-2.5 text-slate-400"><Hours value={item.actual_hours} /> / <Hours value={item.estimated_hours} /></td><td className="px-3 py-2.5 text-slate-400">{dateLabel(item.planned_date)}</td></tr>)}</tbody></table></div>}
            </div>
          </details>
        ))}
      </div>
      <div className="flex items-center gap-2 border-t border-slate-700/60 px-5 py-3 text-xs text-slate-500"><Clock3 size={13} /> Synced from the linked engineering database</div>
    </Card>
  );
}

function Metric({ label: title, status, estimate, actual }) {
  const done = ["done", "complete", "completed", "approved"].includes(String(status || "").toLowerCase());
  return <div className="rounded-lg border border-slate-700/50 bg-slate-900/50 p-3"><p className="text-xs text-slate-400">{title}</p><p className="mt-1 flex items-center gap-1.5 font-medium text-slate-200">{done && <CheckCircle2 size={14} className="text-emerald-400" />}{label(status)}</p><p className="mt-1 text-xs text-slate-500"><Hours value={actual} /> actual · <Hours value={estimate} /> estimated</p></div>;
}
