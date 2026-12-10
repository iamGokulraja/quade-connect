import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "../lib/supabaseClient";

const MISSING_CODE = new Set(["42P01", "PGRST205"]);
const isMissingTable = (err) => MISSING_CODE.has(err?.code);

const lsGet = (key, fallback) => {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
};
const lsSet = (key, value) => {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // ignore storage quota
  }
};

export const INTERNAL_QC_ITEMS = [
  { key: "title_block", label: "Title Block Complete (Project, Room, Job#, Mod#, Sheet#)" },
  { key: "sheet_sequence", label: "Sheet Numbering & Index Sequence Verified" },
  { key: "dimensions", label: "All Overall & Critical Millwork Dimensions Shown" },
  { key: "scale_callouts", label: "Scale Annotations & View IDs Present on Every Detail" },
  { key: "arch_references", label: "Architectural Plan & Elevation References Validated" },
  { key: "material_hardware", label: "Material Finish & Hardware Tags (AWI / Blum / Hafele) Consistent" },
  { key: "sections_details", label: "Joinery, Backing, Blocking & Section Cuts Complete" },
];

export function useLearningProgress(userId) {
  const qc = useQueryClient();
  const key = ["learning-progress", userId];
  const query = useQuery({
    queryKey: key,
    enabled: !!userId,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("learning_progress")
        .select("*")
        .eq("user_id", userId);
      if (error) {
        if (isMissingTable(error)) return lsGet(`qc_learning_${userId}`, []);
        throw error;
      }
      return data || [];
    },
  });

  const updateProgress = useMutation({
    mutationFn: async ({ courseId, progress }) => {
      const pct = Math.max(0, Math.min(100, Math.round(progress)));
      const payload = {
        user_id: userId,
        course_id: courseId,
        progress: pct,
        completed_at: pct >= 100 ? new Date().toISOString() : null,
        updated_at: new Date().toISOString(),
      };
      const { data, error } = await supabase
        .from("learning_progress")
        .upsert(payload, { onConflict: "user_id,course_id" })
        .select()
        .single();
      if (error) {
        if (isMissingTable(error)) {
          const cur = lsGet(`qc_learning_${userId}`, []);
          const next = [...cur.filter((r) => r.course_id !== courseId), payload];
          lsSet(`qc_learning_${userId}`, next);
          return payload;
        }
        throw error;
      }
      return data;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: key }),
  });

  return { ...query, updateProgress };
}

export function useProjectStickyNotes(projectId) {
  const qc = useQueryClient();
  const key = ["project-sticky-notes", projectId];
  const query = useQuery({
    queryKey: key,
    enabled: !!projectId,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("project_sticky_notes")
        .select("*")
        .eq("project_id", projectId)
        .order("created_at", { ascending: false });
      if (error) {
        if (isMissingTable(error)) return lsGet(`qc_notes_${projectId}`, []);
        throw error;
      }
      return data || [];
    },
  });

  const addNote = useMutation({
    mutationFn: async ({ userId, authorName, content, color }) => {
      const row = {
        id: crypto.randomUUID(),
        project_id: projectId,
        user_id: userId,
        author_name: authorName,
        content,
        color,
        created_at: new Date().toISOString(),
      };
      const { data, error } = await supabase
        .from("project_sticky_notes")
        .insert({ project_id: projectId, user_id: userId, author_name: authorName, content, color })
        .select()
        .single();
      if (error) {
        if (isMissingTable(error)) {
          const cur = lsGet(`qc_notes_${projectId}`, []);
          lsSet(`qc_notes_${projectId}`, [row, ...cur]);
          return row;
        }
        throw error;
      }
      return data;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: key }),
  });

  const deleteNote = useMutation({
    mutationFn: async (noteId) => {
      const { error } = await supabase.from("project_sticky_notes").delete().eq("id", noteId);
      if (error) {
        if (isMissingTable(error)) {
          const cur = lsGet(`qc_notes_${projectId}`, []);
          lsSet(`qc_notes_${projectId}`, cur.filter((n) => n.id !== noteId));
          return;
        }
        throw error;
      }
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: key }),
  });

  return { ...query, addNote, deleteNote };
}

export function useInternalQc(workOrderId, projectId) {
  const qc = useQueryClient();
  const key = ["internal-qc", workOrderId];
  const query = useQuery({
    queryKey: key,
    enabled: !!workOrderId,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("engineering_work_order_internal_qc")
        .select("*")
        .eq("work_order_id", workOrderId);
      if (error) {
        if (isMissingTable(error)) return lsGet(`qc_int_${workOrderId}`, []);
        throw error;
      }
      return data || [];
    },
  });

  const saveChecklist = useMutation({
    mutationFn: async ({ items, userId }) => {
      const rows = items.map((item) => ({
        work_order_id: workOrderId,
        project_id: projectId,
        item_key: item.item_key,
        item_label: item.item_label,
        status: item.status,
        comment: item.comment || "",
        updated_by: userId,
        updated_at: new Date().toISOString(),
      }));
      const { error } = await supabase
        .from("engineering_work_order_internal_qc")
        .upsert(rows, { onConflict: "work_order_id,item_key" });
      if (error) {
        if (isMissingTable(error)) {
          lsSet(`qc_int_${workOrderId}`, rows);
          return rows;
        }
        throw error;
      }
      return rows;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: key }),
  });

  return { ...query, saveChecklist };
}

export function useTechnicalQuestions(userId) {
  const qc = useQueryClient();
  const key = ["technical-questions"];
  const query = useQuery({
    queryKey: key,
    enabled: !!userId,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("engineering_technical_questions")
        .select("*")
        .order("created_at", { ascending: false })
        .limit(50);
      if (error) {
        if (isMissingTable(error)) return lsGet("qc_tech_questions", []);
        throw error;
      }
      return data || [];
    },
  });

  const createQuestion = useMutation({
    mutationFn: async ({ projectId, workOrderCode, askedBy, askedByName, title, description, isBlocking }) => {
      const row = {
        id: crypto.randomUUID(),
        project_id: projectId || null,
        work_order_code: workOrderCode || null,
        asked_by: askedBy,
        asked_by_name: askedByName,
        title,
        description,
        is_blocking: !!isBlocking,
        status: "Open",
        replies: [],
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      const { data, error } = await supabase
        .from("engineering_technical_questions")
        .insert({
          project_id: row.project_id,
          work_order_code: row.work_order_code,
          asked_by: row.asked_by,
          asked_by_name: row.asked_by_name,
          title: row.title,
          description: row.description,
          is_blocking: row.is_blocking,
        })
        .select()
        .single();
      if (error) {
        if (isMissingTable(error)) {
          const cur = lsGet("qc_tech_questions", []);
          lsSet("qc_tech_questions", [row, ...cur]);
          return row;
        }
        throw error;
      }
      return data;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: key }),
  });

  const addReply = useMutation({
    mutationFn: async ({ question, authorName, message }) => {
      const nextReplies = [
        ...(Array.isArray(question.replies) ? question.replies : []),
        { id: crypto.randomUUID(), author: authorName, message, created_at: new Date().toISOString() },
      ];
      const { data, error } = await supabase
        .from("engineering_technical_questions")
        .update({ replies: nextReplies, status: "Answered", updated_at: new Date().toISOString() })
        .eq("id", question.id)
        .select()
        .single();
      if (error) {
        if (isMissingTable(error)) {
          const cur = lsGet("qc_tech_questions", []);
          const next = cur.map((q) =>
            q.id === question.id ? { ...q, replies: nextReplies, status: "Answered" } : q
          );
          lsSet("qc_tech_questions", next);
          return next.find((q) => q.id === question.id);
        }
        throw error;
      }
      return data;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: key }),
  });

  return { ...query, createQuestion, addReply };
}
