import { supabase } from "./supabaseClient";

const WORK_ORDER_FIELDS = "id,project_id,wo_number,code,title,scope,room_name,room_number,mod_number,level,quantity,is_mockup,rfi_ref,arch_plan_ref,arch_elevation_ref,similar_elevation_ref,work_type,product_type,status,eng_status,qc_status,priority,due_date,target_date,eng_estimated_hours,qc_estimated_hours,eng_actual_hours,qc_actual_hours,eng_planned_date,qc_planned_date";

const databaseSetupError = (error) => {
  if (["42P01", "PGRST205"].includes(error?.code)) {
    return new Error("Work order data has not been added to Supabase yet. Apply the work order schema SQL, then refresh.");
  }
  return error;
};

function mapBreakdown(item) {
  return { id: item.id, category: item.category, task_name: item.task_name, status: item.status, estimated_hours: item.estimated_hours, actual_hours: item.actual_hours, planned_date: item.planned_date, assigned_engineer_id: item.assigned_engineer_id, assigned_qc_id: item.assigned_qc_id };
}

function mapWorkOrder(item, breakdowns) {
  return {
    id: item.id, project_id: item.project_id, code: item.code, title: item.title,
    work_order_number: item.wo_number, scope: item.scope, room_name: item.room_name,
    room_number: item.room_number, mod_number: item.mod_number, level: item.level,
    quantity: item.quantity, is_mockup: item.is_mockup, rfi_ref: item.rfi_ref,
    arch_plan_ref: item.arch_plan_ref, arch_elevation_ref: item.arch_elevation_ref,
    similar_elevation_ref: item.similar_elevation_ref, work_type: item.work_type,
    product_type: item.product_type, status: item.status, engineering_status: item.eng_status,
    qc_status: item.qc_status, priority: item.priority, due_date: item.due_date || item.target_date,
    engineering_estimated_hours: item.eng_estimated_hours, qc_estimated_hours: item.qc_estimated_hours,
    engineering_actual_hours: item.eng_actual_hours, qc_actual_hours: item.qc_actual_hours,
    engineering_planned_date: item.eng_planned_date, qc_planned_date: item.qc_planned_date,
    breakdowns: breakdowns.map(mapBreakdown),
  };
}

// Requests use the signed-in Supabase client; RLS controls project and row visibility.
export async function getEngineeringWorkOrders(projectId) {
  const { data: orders, error } = await supabase.from("engineering_work_orders").select(WORK_ORDER_FIELDS)
    .eq("project_id", projectId).order("due_date", { ascending: true, nullsFirst: false }).limit(500);
  if (error) throw databaseSetupError(error);
  const orderIds = (orders || []).map((order) => order.id);
  let breakdowns = [];
  if (orderIds.length) {
    const result = await supabase.from("engineering_work_order_breakdowns").select("id,work_order_id,category,task_name,status,estimated_hours,actual_hours,planned_date,sequence_order,assigned_engineer_id,assigned_qc_id")
      .in("work_order_id", orderIds).order("sequence_order", { ascending: true });
    if (result.error) throw databaseSetupError(result.error);
    breakdowns = result.data || [];
  }
  const byOrder = new Map();
  for (const row of breakdowns) byOrder.set(row.work_order_id, [...(byOrder.get(row.work_order_id) || []), row]);
  return { project_linked: true, identity_linked: true, items: (orders || []).map((order) => mapWorkOrder(order, byOrder.get(order.id) || [])) };
}

export async function getEngineeringAdminSummary() {
  const today = new Date();
  const end = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const start = new Date(end);
  start.setDate(start.getDate() - 6);
  const iso = (date) => date.getFullYear() + "-" + String(date.getMonth() + 1).padStart(2, "0") + "-" + String(date.getDate()).padStart(2, "0");
  const dates = Array.from({ length: 7 }, (_, index) => {
    const day = new Date(start);
    day.setDate(day.getDate() + index);
    return { date: iso(day), day: day.toLocaleDateString(undefined, { weekday: "short" }) };
  });
  const [projectsResult, ordersResult, logsResult] = await Promise.all([
    supabase.from("projects").select("id"),
    supabase.from("engineering_work_orders").select("id,project_id,status,qc_status"),
    supabase.from("engineering_work_order_time_logs").select("hours,work_date").gte("work_date", dates[0].date).lte("work_date", dates[6].date),
  ]);
  const failed = [projectsResult, ordersResult, logsResult].find((result) => result.error);
  if (failed) throw databaseSetupError(failed.error);
  const projects = projectsResult.data || [];
  const orders = ordersResult.data || [];
  const logs = logsResult.data || [];
  const byDate = new Map(dates.map(({ date }) => [date, 0]));
  for (const row of logs) byDate.set(row.work_date, (byDate.get(row.work_date) || 0) + Number(row.hours || 0));
  const closed = new Set(["approved", "qc approved", "completed", "complete", "done", "cancelled", "canceled", "archived", "closed"]);
  const linked = new Set(orders.map((order) => order.project_id));
  return {
    linked_project_count: linked.size,
    unlinked_project_count: Math.max(0, projects.length - linked.size),
    active_work_orders: orders.filter((order) => !closed.has(String(order.status || "").toLowerCase())).length,
    pending_qc: orders.filter((order) => !closed.has(String(order.qc_status || "pending").toLowerCase())).length,
    total_hours: logs.reduce((sum, row) => sum + Number(row.hours || 0), 0),
    weekly_hours: dates.map(({ date, day }) => ({ date, day, hours: byDate.get(date) || 0 })),
  };
}
