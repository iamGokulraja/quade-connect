
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Check, ChevronDown, Eye, FileText, FolderKanban, Search, UserRound, XCircle } from "lucide-react";
import { supabase } from "../../lib/supabaseClient";
import CanvasPdfViewer from "../../components/CanvasPdfViewer";

function managerPickerPlacement(anchor) {
  if (!anchor) return null;
  const rect = anchor.getBoundingClientRect();
  const gap = 8;
  const padding = 12;
  const below = window.innerHeight - rect.bottom - gap - padding;
  const above = rect.top - gap - padding;
  const openAbove = below < 280 && above > below;
  const maxHeight = Math.max(120, Math.min(380, openAbove ? above : below));
  const width = Math.min(rect.width, window.innerWidth - padding * 2);
  const left = Math.max(padding, Math.min(rect.left, window.innerWidth - width - padding));
  const top = openAbove ? Math.max(padding, rect.top - gap - maxHeight) : rect.bottom + gap;
  return { left, top, width, maxHeight, openAbove };
}

function ClientSubmissions() {
  const queryClient = useQueryClient();
  const internalProjectsRef = useRef(null);
  const managerPickerButtonRef = useRef(null);

  const [selectedRequest, setSelectedRequest] = useState(null);
  const [selectedManager, setSelectedManager] = useState("");
  const [managerPickerOpen, setManagerPickerOpen] = useState(false);
  const [managerPickerPosition, setManagerPickerPosition] = useState(null);
  const [managerSearch, setManagerSearch] = useState("");
  const [editingProject, setEditingProject] = useState(null);
  const [editForm, setEditForm] = useState({});
  const [message, setMessage] = useState("");
  const [previewFile, setPreviewFile] = useState(null);

  useEffect(() => {
    if (!selectedRequest) return undefined;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKeyDown = (event) => {
      if (event.key === "Escape") setSelectedRequest(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [selectedRequest]);

  useEffect(() => {
    if (!managerPickerOpen) return undefined;
    const updatePosition = () => {
      setManagerPickerPosition(managerPickerPlacement(managerPickerButtonRef.current));
    };
    updatePosition();
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    return () => {
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
    };
  }, [managerPickerOpen]);

  // Fetch client submissions
  const {
    data: requests = [],
    isLoading: requestsLoading,
    error: requestsError,
  } = useQuery({
    queryKey: ["admin-client-requests"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("client_project_requests")
        .select(`
          *,
          client:profiles!client_project_requests_created_by_fkey (
            id,
            full_name
          )
        `)
        .order("created_at", { ascending: false });

      if (error) throw error;
      return data || [];
    },
  });

  // Fetch Project Managers
  const {
    data: managers = [],
    isLoading: managersLoading,
    error: managersError,
  } = useQuery({
    queryKey: ["admin-project-managers"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("profiles")
        .select("id, full_name, is_active")
        .eq("role", "project_manager")
        .order("full_name");

      if (error) throw error;
      return data || [];
    },
  });

  const activeManagers = managers.filter((manager) => manager.is_active === true);
  // There is no separate availability field in profiles; active Project Managers
  // remain eligible even when they already own projects.
  const availableManagers = managersError ? [] : activeManagers;

  const { data: managerProjects = [], isLoading: managerProjectsLoading, error: managerProjectsError } = useQuery({
    queryKey: ["admin-manager-workloads"],
    queryFn: async () => {
      const pageSize = 500;
      const rows = [];
      for (let from = 0; ; from += pageSize) {
        const { data, error } = await supabase
          .from("projects")
          .select("id, name, status, due_date, project_manager_id")
          .not("project_manager_id", "is", null)
          .order("name")
          .range(from, from + pageSize - 1);
        if (error) throw error;
        rows.push(...(data || []));
        if (!data || data.length < pageSize) break;
      }
      return rows;
    },
  });

  const projectsByManager = managerProjects.reduce((map, project) => {
    if (!map[project.project_manager_id]) map[project.project_manager_id] = [];
    map[project.project_manager_id].push(project);
    return map;
  }, {});
  const filteredManagers = availableManagers.filter((manager) => {
    const search = managerSearch.trim().toLowerCase();
    if (!search) return true;
    const name = (manager.full_name || "").toLowerCase();
    const projects = (projectsByManager[manager.id] || []).some((project) => project.name?.toLowerCase().includes(search));
    return name.includes(search) || projects;
  });
  const selectedManagerRecord = availableManagers.find((manager) => manager.id === selectedManager);

  // Fetch internal projects and their related details
  const {
    data: internalProjects = [],
    isLoading: internalProjectsLoading,
    error: internalProjectsError,
  } = useQuery({
    queryKey: ["admin-internal-projects"],
    queryFn: async () => {
      const { data: projects, error: projectError } = await supabase
        .from("projects")
        .select("*")
        .not("source_request_id", "is", null)
        .order("created_at", { ascending: false });

      if (projectError) throw projectError;

      if (!projects?.length) return [];

      const { data: profiles, error: profileError } = await supabase
        .from("profiles")
        .select("id, full_name");

      if (profileError) throw profileError;

      const { data: submissions, error: submissionError } = await supabase
        .from("client_project_requests")
        .select(`
          id,
          name,
          client:profiles!client_project_requests_created_by_fkey (
            id,
            full_name
          )
        `);

      if (submissionError) throw submissionError;

      const profileMap = Object.fromEntries(
        (profiles || []).map((profile) => [profile.id, profile])
      );

      const submissionMap = Object.fromEntries(
        (submissions || []).map((submission) => [
          submission.id,
          submission,
        ])
      );

      return projects.map((project) => ({
        ...project,
        manager: profileMap[project.project_manager_id] || null,
        submission: submissionMap[project.source_request_id] || null,
      }));
    },
  });

  const convertedRequestIds = internalProjects.map(
    (project) => project.source_request_id
  );

  const isConverted = (requestId) =>
    convertedRequestIds.includes(requestId);

  const { data: requestFiles = [], isLoading: requestFilesLoading } = useQuery({
    queryKey: ["admin-request-files", selectedRequest?.id],
    enabled: !!selectedRequest?.id,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("client_project_request_files")
        .select("id,file_name,storage_path,content_type,size_bytes,created_at")
        .eq("request_id", selectedRequest.id)
        .order("created_at", { ascending: false });
      if (error) return [];
      return data || [];
    },
  });

  const openRequestFilePreview = async (file) => {
    const { data, error } = await supabase.storage.from("client-project-files").createSignedUrl(file.storage_path, 300);
    if (error || !data?.signedUrl) {
      setMessage(error?.message || "Could not open file preview.");
      return;
    }
    setPreviewFile({ url: data.signedUrl, name: file.file_name, mime: file.content_type || "application/pdf" });
  };

  const requestStatusMutation = useMutation({
    mutationFn: async ({ requestId, status }) => {
      const { error } = await supabase
        .from("client_project_requests")
        .update({ status })
        .eq("id", requestId);
      if (error) throw error;
      return status;
    },
    onSuccess: async (status) => {
      setMessage(status === "rejected" ? "Client submission rejected." : "Submission marked under review.");
      setSelectedRequest(null);
      await refreshProjectData();
    },
    onError: (err) => setMessage(err.message),
  });

  // Refresh related data after changes
  const refreshProjectData = async () => {
    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: ["admin-internal-projects"],
      }),
      queryClient.invalidateQueries({
        queryKey: ["admin-manager-workloads"],
      }),
      queryClient.invalidateQueries({
        queryKey: ["converted-client-requests"],
      }),
      queryClient.invalidateQueries({
        queryKey: ["admin-client-requests"],
      }),
      queryClient.invalidateQueries({
        queryKey: ["project-manager-projects"],
      }),
    ]);
  };

  // Create internal project
  const createProjectMutation = useMutation({
    mutationFn: async () => {
      if (!selectedRequest) {
        throw new Error("Please select a client submission.");
      }

      if (!selectedManager) {
        throw new Error("Please select a Project Manager.");
      }

      if (isConverted(selectedRequest.id)) {
        throw new Error("This submission has already been converted.");
      }

      const manager = availableManagers.find((row) => row.id === selectedManager);
      if (!manager) throw new Error("That Project Manager is no longer available. Refresh and choose another manager.");

      const { data: currentManager, error: managerError } = await supabase
        .from("profiles")
        .select("id, role, is_active")
        .eq("id", selectedManager)
        .maybeSingle();
      if (managerError) throw managerError;
      if (!currentManager || currentManager.role !== "project_manager" || currentManager.is_active !== true) {
        throw new Error("That Project Manager is no longer active. Refresh and choose another manager.");
      }

      const { data: existingProject, error: existingProjectError } = await supabase
        .from("projects")
        .select("id")
        .eq("source_request_id", selectedRequest.id)
        .limit(1);
      if (existingProjectError) throw existingProjectError;
      if (existingProject?.length) throw new Error("This submission already has an internal project.");

      const {
        data: { user },
        error: userError,
      } = await supabase.auth.getUser();

      if (userError) throw userError;
      if (!user) throw new Error("Admin session not found.");

      const { data, error } = await supabase
        .from("projects")
        .insert({
          name: selectedRequest.name,
          description: selectedRequest.description,
          priority: selectedRequest.priority,
          start_date: selectedRequest.start_date,
          due_date: selectedRequest.due_date,
          status: "planned",
          created_by: user.id,
          project_manager_id: selectedManager,
          source_request_id: selectedRequest.id,
        })
        .select()
        .single();

      if (error) throw error;
      return data;
    },

    onSuccess: async () => {
      setMessage("Internal project created and assigned successfully.");
      setSelectedRequest(null);
      setSelectedManager("");
      await refreshProjectData();
    },

    onError: (error) => {
      setMessage(error.message);
    },
  });

  // Update internal project
  const updateProjectMutation = useMutation({
    mutationFn: async () => {
      if (!editForm.name?.trim()) {
        throw new Error("Project name is required.");
      }

      if (!editForm.project_manager_id) {
        throw new Error("Please select a Project Manager.");
      }

      const { data, error } = await supabase
        .from("projects")
        .update({
          name: editForm.name.trim(),
          description: editForm.description?.trim() || null,
          priority: editForm.priority,
          start_date: editForm.start_date || null,
          due_date: editForm.due_date || null,
          project_manager_id: editForm.project_manager_id,
        })
        .eq("id", editingProject.id)
        .select()
        .single();

      if (error) throw error;
      return data;
    },

    onSuccess: async () => {
      setMessage("Internal project updated successfully.");
      setEditingProject(null);
      setEditForm({});
      await refreshProjectData();
    },

    onError: (error) => {
      setMessage(error.code === "23505" ? "This submission or Project Manager was just allocated. Refresh the page and try again." : error.message);
    },
  });

  // Delete internal project safely
  const deleteProjectMutation = useMutation({
    mutationFn: async (project) => {
      // Check whether tasks are linked to this project
      const { data: linkedTasks, error: taskError } = await supabase
        .from("tasks")
        .select("id")
        .eq("project_id", project.id)
        .limit(1);

      if (taskError) throw taskError;

      if (linkedTasks?.length) {
        throw new Error(
          "This project has tasks assigned to it. Reassign or remove those tasks before deleting the project."
        );
      }

      const { error } = await supabase
        .from("projects")
        .delete()
        .eq("id", project.id);

      if (error) throw error;
    },

    onSuccess: async () => {
      setMessage(
        "Internal project deleted. The original client submission is unchanged."
      );
      await refreshProjectData();
    },

    onError: (error) => {
      setMessage(error.message);
    },
  });

  const openEditForm = (project) => {
    setMessage("");
    setEditingProject(project);

    setEditForm({
      name: project.name || "",
      description: project.description || "",
      priority: project.priority || "medium",
      start_date: project.start_date || "",
      due_date: project.due_date || "",
      project_manager_id: project.project_manager_id || "",
    });
  };

  const handleDelete = (project) => {
    const confirmed = window.confirm(
      `Are you sure you want to delete "${project.name}"? The original client submission will remain unchanged.`
    );

    if (confirmed) {
      setMessage("");
      deleteProjectMutation.mutate(project);
    }
  };

  return (
    <>
      <main className="client-submissions-page min-h-screen bg-[#0B1120] p-5 text-white md:p-8">
        {/* Header */}
        <header className="mb-8">
          <p className="text-sm font-semibold uppercase tracking-[0.25em] text-blue-400">
            Projects
          </p>

          <h1 className="mt-2 text-3xl font-bold">
            Projects &amp; Client Requests
          </h1>

          <p className="mt-2 text-slate-400">
            Review what clients submit, turn a request into a project, and assign managers and teams in one place.
          </p>
        </header>

        {/* Message */}
        {message && (
          <div className="mb-5 flex items-center justify-between rounded-lg border border-blue-500/30 bg-blue-500/10 p-4 text-sm text-blue-300">
            <span>{message}</span>
            <button
              onClick={() => setMessage("")}
              className="ml-4 font-semibold underline"
            >
              Close
            </button>
          </div>
        )}

        {/* Summary Cards */}
        <section className="mb-7 grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <div className="rounded-xl border border-slate-800 bg-slate-900 p-5">
            <p className="text-sm text-slate-400">
              Client Submissions
            </p>
            <h2 className="mt-2 text-3xl font-bold">
              {requests.length}
            </h2>
          </div>

          <button
            type="button"
            onClick={() =>
              internalProjectsRef.current?.scrollIntoView({
                behavior: "smooth",
                block: "start",
              })
            }
            className="rounded-xl border border-emerald-500/30 bg-slate-900 p-5 text-left transition hover:border-emerald-400 hover:bg-slate-800"
          >
            <p className="text-sm text-slate-400">
              Converted Projects
            </p>
            <h2 className="mt-2 text-3xl font-bold text-emerald-400">
              {internalProjects.length}
            </h2>
            <p className="mt-2 text-xs text-emerald-400">
              Click to view internal projects ↓
            </p>
          </button>

          <div className="rounded-xl border border-slate-800 bg-slate-900 p-5">
            <p className="text-sm text-slate-400">Total Project Managers</p>
            <h2 className="mt-2 text-3xl font-bold text-white">
              {managersLoading || managersError ? "—" : managers.length}
            </h2>
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-900 p-5">
            <p className="text-sm text-slate-400">
              Available Project Managers
            </p>
            <h2 className="mt-2 text-3xl font-bold text-blue-400">
              {managersLoading || managersError ? "—" : availableManagers.length}
            </h2>
            {managersError && <p className="mt-2 text-xs text-red-300">Availability could not be loaded.</p>}
          </div>
        </section>

        {/* Client Submissions */}
        <section className="overflow-hidden rounded-xl border border-slate-800 bg-slate-900">
          <div className="border-b border-slate-800 p-5">
            <h2 className="text-lg font-semibold">
              Client Project Submissions
            </h2>
            <p className="mt-1 text-sm text-slate-400">
              Select a submission to create its internal project.
            </p>
          </div>

          {requestsLoading ? (
            <p className="p-6 text-slate-400">
              Loading submissions...
            </p>
          ) : requestsError ? (
            <p className="p-6 text-red-400">
              {requestsError.message}
            </p>
          ) : requests.length === 0 ? (
            <p className="p-6 text-slate-400">
              No client submissions found.
            </p>
          ) : (
            <div className="divide-y divide-slate-800">
              {requests.map((request) => {
                const converted = isConverted(request.id);

                return (
                  <div
                    key={request.id}
                    className="flex flex-col justify-between gap-4 p-5 md:flex-row md:items-center"
                  >
                    <div>
                      <h3 className="font-semibold">
                        {request.name}
                      </h3>

                      <p className="mt-1 text-sm text-slate-400">
                        Client: {request.client?.full_name || "Unknown"}
                      </p>


                      <div className="mt-3 flex flex-wrap gap-3 text-xs text-slate-400">
                        <span>Priority: {request.priority}</span>
                        <span>
                          Status: {request.status?.replace(/_/g, " ")}
                        </span>
                        <span>
                          Due: {request.due_date || "Not specified"}
                        </span>
                      </div>
                    </div>

                    {converted ? (
                      <span className="rounded-full bg-emerald-500/10 px-4 py-2 text-xs font-medium text-emerald-400">
                        Internal Project Created
                      </span>
                    ) : (
                      <button
                        onClick={() => {
                          setMessage("");
                          setSelectedRequest(request);
                          setSelectedManager("");
                          setManagerPickerOpen(false);
                          setManagerSearch("");
                          setEditingProject(null);
                        }}
                        className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium hover:bg-blue-500"
                      >
                        Select Project
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Allocation Modal */}
        {selectedRequest && (
          <div className="client-allocation-backdrop fixed inset-0 z-[90] flex items-center justify-center overflow-y-auto bg-slate-950/75 p-3 backdrop-blur-sm sm:p-6" onMouseDown={(event) => { if (event.target === event.currentTarget && !createProjectMutation.isPending) setSelectedRequest(null); }}>
            <section role="dialog" aria-modal="true" aria-labelledby="allocation-title" className="client-allocation-dialog relative my-auto w-full max-w-2xl overflow-hidden rounded-2xl border border-slate-700 bg-[#111C32] shadow-2xl">
              <header className="flex items-start justify-between border-b border-slate-700/80 p-5 sm:p-6">
                <div>
                  <p className="text-xs font-semibold uppercase tracking-[0.18em] text-blue-400">Client request allocation</p>
                  <h2 id="allocation-title" className="mt-1 text-xl font-bold text-white">Select Project Manager</h2>
                  <p className="mt-1 text-sm text-slate-400">Review the request and assign an available manager.</p>
                </div>
                <button type="button" aria-label="Close allocation dialog" disabled={createProjectMutation.isPending} onClick={() => setSelectedRequest(null)} className="grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-slate-700 text-slate-300 hover:bg-white/5 hover:text-white disabled:opacity-50">×</button>
              </header>

              <div className="max-h-[65vh] space-y-5 overflow-y-auto p-5 sm:p-6">
                <div className="rounded-xl border border-slate-700 bg-slate-950/50 p-4">
                  <h3 className="text-lg font-semibold text-white">{selectedRequest.name}</h3>
                  <div className="mt-3 grid gap-3 text-sm sm:grid-cols-2">
                    <p><span className="text-slate-500">Client</span><br /><span className="text-slate-200">{selectedRequest.client?.full_name || "Unknown"}</span></p>
                    <p><span className="text-slate-500">Priority</span><br /><span className="capitalize text-slate-200">{selectedRequest.priority || "Not set"}</span></p>
                    <p><span className="text-slate-500">Due date</span><br /><span className="text-slate-200">{selectedRequest.due_date || "Not specified"}</span></p>
                  </div>
                  {selectedRequest.description && <p className="mt-4 border-t border-slate-800 pt-3 text-sm leading-relaxed text-slate-300"><span className="mb-1 block text-xs font-medium uppercase tracking-wide text-slate-500">Project description</span>{selectedRequest.description}</p>}
                </div>

                {/* Attached Client Files */}
                <div className="rounded-xl border border-slate-700 bg-slate-950/50 p-4">
                  <div className="mb-2 flex items-center justify-between">
                    <span className="text-xs font-semibold uppercase tracking-wide text-slate-400">Submitted Files ({requestFiles.length})</span>
                  </div>
                  {requestFilesLoading ? (
                    <p className="text-xs text-slate-500">Loading attached files…</p>
                  ) : requestFiles.length === 0 ? (
                    <p className="text-xs text-slate-500">No files attached to this client submission.</p>
                  ) : (
                    <ul className="divide-y divide-slate-800">
                      {requestFiles.map((f) => (
                        <li key={f.id} className="flex items-center justify-between gap-2 py-2 text-xs">
                          <span className="flex min-w-0 items-center gap-2 text-slate-200">
                            <FileText size={14} className="shrink-0 text-blue-400" />
                            <span className="truncate">{f.file_name}</span>
                          </span>
                          <button type="button" onClick={() => openRequestFilePreview(f)} className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-blue-600/20 px-2.5 py-1 font-semibold text-blue-300 hover:bg-blue-600 hover:text-white">
                            <Eye size={12} /> Preview
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div>
                  <label id="allocation-manager-label" className="mb-2 block text-sm font-medium text-slate-200">Available Project Manager</label>
                  <div className="relative">
                    <button ref={managerPickerButtonRef} type="button" aria-labelledby="allocation-manager-label" aria-haspopup="listbox" aria-expanded={managerPickerOpen} onClick={() => {
                      if (managerPickerOpen) {
                        setManagerPickerOpen(false);
                      } else {
                        setManagerPickerPosition(managerPickerPlacement(managerPickerButtonRef.current));
                        setManagerPickerOpen(true);
                      }
                    }} disabled={managersLoading || !!managersError || !availableManagers.length} className="flex min-h-12 w-full items-center justify-between gap-3 rounded-xl border border-slate-700 bg-slate-950 px-4 py-3 text-left text-sm text-white outline-none transition hover:border-slate-600 focus-visible:ring-2 focus-visible:ring-blue-500 disabled:cursor-not-allowed disabled:opacity-60">
                      <span className={selectedManagerRecord ? "text-white" : "text-slate-400"}>{managersLoading ? "Loading managers…" : managersError ? "Could not load managers" : selectedManagerRecord ? selectedManagerRecord.full_name || "Unnamed Project Manager" : availableManagers.length ? "Choose an available manager" : "No Project Managers currently available."}</span>
                      <ChevronDown size={17} className={`shrink-0 text-slate-400 transition-transform ${managerPickerOpen ? "rotate-180" : ""}`} />
                    </button>
                    {managerPickerOpen && managerPickerPosition && createPortal(
                      <div role="listbox" aria-labelledby="allocation-manager-label" onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); setManagerPickerOpen(false); managerPickerButtonRef.current?.focus(); } }} style={{ position: "fixed", left: managerPickerPosition.left, top: managerPickerPosition.top, width: managerPickerPosition.width, maxHeight: managerPickerPosition.maxHeight, zIndex: 120, transformOrigin: managerPickerPosition.openAbove ? "bottom center" : "top center" }} className="manager-picker-pop flex flex-col overflow-hidden rounded-xl border border-slate-600 bg-[#0D172A] shadow-[0_24px_70px_rgba(0,0,0,0.7)] ring-1 ring-black/30">
                        <div className="shrink-0 border-b border-slate-700/80 bg-[#0D172A] p-3">
                          <div className="relative">
                            <Search size={15} aria-hidden="true" className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
                            <input value={managerSearch} onChange={(event) => setManagerSearch(event.target.value)} placeholder="Search managers or projects" aria-label="Search managers or projects" className="w-full rounded-lg border border-slate-700 bg-slate-950 py-2 pl-9 pr-3 text-sm text-white outline-none placeholder:text-slate-500 focus:border-blue-500" />
                          </div>
                          <p className="mt-2 text-[11px] text-slate-500">{availableManagers.length} active manager{availableManagers.length === 1 ? "" : "s"} · project workload</p>
                        </div>
                        <div style={{ maxHeight: Math.max(80, managerPickerPosition.maxHeight - 82) }} className="overflow-y-auto overscroll-contain p-2">
                          {managerProjectsLoading && <p className="p-3 text-xs text-slate-400">Loading manager projects…</p>}
                          {managerProjectsError && <p className="p-3 text-xs text-amber-300">Project workload could not be loaded. You can still choose a manager.</p>}
                          {!filteredManagers.length && !managersLoading && <p className="p-4 text-center text-sm text-slate-400">{availableManagers.length ? "No managers or projects match your search." : "No Project Managers currently available."}</p>}
                          {filteredManagers.map((manager) => {
                            const projects = projectsByManager[manager.id] || [];
                            const currentProjects = projects.filter((project) => !["completed", "cancelled"].includes(project.status?.toLowerCase()));
                            return <button key={manager.id} type="button" role="option" aria-selected={selectedManager === manager.id} onClick={() => { setSelectedManager(manager.id); setManagerPickerOpen(false); }} className={`mb-2 w-full rounded-lg border p-3 text-left transition last:mb-0 ${selectedManager === manager.id ? "border-blue-500/60 bg-blue-500/10" : "border-slate-800 bg-slate-900/70 hover:border-slate-600 hover:bg-slate-800/80"}`}>
                              <div className="flex items-start gap-3">
                                <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-blue-500/10 text-blue-300"><UserRound size={17} aria-hidden="true" /></span>
                                <span className="min-w-0 flex-1">
                                  <span className="flex items-center gap-2 font-semibold text-white"><span className="truncate">{manager.full_name || "Unnamed Project Manager"}</span>{selectedManager === manager.id && <Check size={15} className="shrink-0 text-blue-300" aria-hidden="true" />}</span>
                                  <span className="mt-2 flex flex-wrap items-center gap-2 text-[11px]">
                                    <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 font-medium text-emerald-300">Active</span>
                                    <span className="text-slate-400">{projects.length} total · {currentProjects.length} active project{currentProjects.length === 1 ? "" : "s"}</span>
                                  </span>
                                </span>
                              </div>
                              <span className="mt-3 block border-t border-slate-800 pt-2.5">
                                <span className="mb-1.5 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide text-slate-500"><FolderKanban size={12} aria-hidden="true" /> Assigned projects</span>
                                {managerProjectsLoading ? <span className="text-xs text-slate-500">Loading project details…</span> : managerProjectsError ? <span className="text-xs text-amber-300">Project details unavailable.</span> : projects.length ? <span className="grid gap-1.5">{projects.map((project) => <span key={project.id} className="flex min-w-0 items-center justify-between gap-2 text-xs"><span className="truncate text-slate-300">{project.name}</span><span className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] capitalize ${["completed", "cancelled"].includes(project.status?.toLowerCase()) ? "bg-slate-800 text-slate-400" : "bg-blue-500/10 text-blue-300"}`}>{project.status?.replace(/_/g, " ") || "Status unknown"}{project.due_date ? ` · ${project.due_date}` : ""}</span></span>)}</span> : <span className="text-xs text-slate-500">No projects assigned yet.</span>}
                              </span>
                            </button>;
                          })}
                        </div>
                      </div>,
                      document.body,
                    )}
                  </div>
                  {!availableManagers.length && !managersLoading && !managersError && <p className="mt-2 text-xs text-amber-300">No Project Managers currently available.</p>}
                </div>
                {message && <p role="alert" className="rounded-lg border border-red-500/25 bg-red-500/10 px-3 py-2 text-sm text-red-300">{message}</p>}
              </div>

              <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-700/80 p-5 sm:p-6">
                <div className="flex flex-wrap gap-2">
                  <button type="button" disabled={requestStatusMutation.isPending || createProjectMutation.isPending} onClick={() => requestStatusMutation.mutate({ requestId: selectedRequest.id, status: "under_review" })} className="rounded-xl border border-amber-500/35 bg-amber-500/10 px-3.5 py-2.5 text-xs font-semibold text-amber-300 hover:bg-amber-500/20 disabled:opacity-50">
                    Mark Under Review
                  </button>
                  <button type="button" disabled={requestStatusMutation.isPending || createProjectMutation.isPending} onClick={() => { if (window.confirm(`Reject "${selectedRequest.name}"?`)) requestStatusMutation.mutate({ requestId: selectedRequest.id, status: "rejected" }); }} className="inline-flex items-center gap-1.5 rounded-xl border border-red-500/35 bg-red-500/10 px-3.5 py-2.5 text-xs font-semibold text-red-300 hover:bg-red-500/20 disabled:opacity-50">
                    <XCircle size={14} /> Reject
                  </button>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button type="button" disabled={createProjectMutation.isPending} onClick={() => { setSelectedRequest(null); setSelectedManager(""); }} className="rounded-xl border border-slate-700 px-5 py-2.5 text-sm font-semibold text-slate-300 hover:bg-white/5 disabled:opacity-50">Cancel</button>
                  <button type="button" disabled={!selectedManager || createProjectMutation.isPending || managersLoading || !!managersError} onClick={() => createProjectMutation.mutate()} className="rounded-xl bg-blue-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-50">{createProjectMutation.isPending ? "Allocating project…" : "Confirm Allocation"}</button>
                </div>
              </footer>
            </section>
          </div>
        )}

        {previewFile && (
          <div className="fixed inset-0 z-[130] flex items-center justify-center bg-slate-950/85 p-4 backdrop-blur-sm" onClick={() => setPreviewFile(null)}>
            <div className="w-full max-w-5xl" onClick={(e) => e.stopPropagation()}>
              <div className="mb-2 flex justify-end">
                <button type="button" onClick={() => setPreviewFile(null)} className="rounded-lg border border-slate-700 bg-[#111C32] px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800">Close Preview</button>
              </div>
              <CanvasPdfViewer url={previewFile.url} fileName={previewFile.name} mimeType={previewFile.mime} heightClass="h-[78vh]" />
            </div>
          </div>
        )}

        {/* Internal Projects */}
        <section
          ref={internalProjectsRef}
          className="mt-9 scroll-mt-6 overflow-hidden rounded-xl border border-emerald-500/20 bg-slate-900"
        >
          <div className="flex flex-col justify-between gap-3 border-b border-slate-800 p-5 sm:flex-row sm:items-center">
            <div>
              <h2 className="text-xl font-semibold">
                Internal Projects
              </h2>
              <p className="mt-1 text-sm text-slate-400">
                Manage converted projects and their Project Manager assignments.
              </p>
            </div>

            <span className="rounded-full bg-emerald-500/10 px-4 py-2 text-xs font-medium text-emerald-400">
              {internalProjects.length} Projects
            </span>
          </div>

          {internalProjectsLoading ? (
            <p className="p-6 text-slate-400">
              Loading internal projects...
            </p>
          ) : internalProjectsError ? (
            <p className="p-6 text-red-400">
              {internalProjectsError.message}
            </p>
          ) : internalProjects.length === 0 ? (
            <p className="p-6 text-slate-400">
              No internal projects have been created yet.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[1050px] text-left text-sm">
                <thead className="bg-slate-800/70 text-xs uppercase text-slate-400">
                  <tr>
                    <th className="p-4">Project</th>
                    <th className="p-4">Client</th>
                    <th className="p-4">Assigned Project Manager</th>
                    <th className="p-4">Priority</th>
                    <th className="p-4">Status</th>
                    <th className="p-4">Due Date</th>
                    <th className="p-4">Actions</th>
                  </tr>
                </thead>

                <tbody className="divide-y divide-slate-800">
                  {internalProjects.map((project) => (
                    <tr
                      key={project.id}
                      className="transition hover:bg-slate-800/40"
                    >
                      <td className="p-4">
                        <p className="font-semibold text-white">
                          {project.name}
                        </p>
                        <p className="mt-1 max-w-[200px] truncate text-xs text-slate-500">
                          {project.description || "No description"}
                        </p>
                      </td>

                      <td className="p-4">
                        <p className="text-slate-200">
                          {project.submission?.client?.full_name || "Unknown"}
                        </p>
                      </td>

                      <td className="p-4">
                        <p className="text-slate-200">
                          {project.manager?.full_name || "Not assigned"}
                        </p>
                      </td>

                      <td className="p-4 capitalize text-slate-300">
                        {project.priority}
                      </td>

                      <td className="p-4">
                        <span className="rounded-full bg-blue-500/10 px-3 py-1.5 text-xs capitalize text-blue-400">
                          {project.status?.replace(/_/g, " ")}
                        </span>
                      </td>

                      <td className="p-4 text-slate-400">
                        {project.due_date || "Not set"}
                      </td>

                      <td className="p-4">
                        <div className="flex items-center gap-2">
                          <button
                            onClick={() => openEditForm(project)}
                            className="rounded-lg border border-blue-500/30 px-3 py-2 text-xs text-blue-400 hover:bg-blue-500/10"
                          >
                            Edit
                          </button>

                          <button
                            onClick={() => handleDelete(project)}
                            disabled={deleteProjectMutation.isPending}
                            className="rounded-lg border border-red-500/30 px-3 py-2 text-xs text-red-400 hover:bg-red-500/10 disabled:opacity-50"
                          >
                            Delete
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* Edit Project Modal */}
        {editingProject && (
          <div className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-black/70 p-4">
            <div className="my-auto w-full max-w-2xl rounded-2xl border border-slate-700 bg-slate-900 p-6 shadow-2xl">
              <div className="mb-6 flex items-center justify-between">
                <div>
                  <h2 className="text-xl font-semibold">
                    Edit Internal Project
                  </h2>
                  <p className="mt-1 text-sm text-slate-400">
                    Update project details and assignment.
                  </p>
                </div>

                <button
                  onClick={() => setEditingProject(null)}
                  className="text-xl text-slate-400 hover:text-white"
                >
                  ×
                </button>
              </div>

              <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
                <div className="sm:col-span-2">
                  <label className="mb-2 block text-sm text-slate-400">
                    Project Name
                  </label>
                  <input
                    value={editForm.name}
                    onChange={(e) =>
                      setEditForm({
                        ...editForm,
                        name: e.target.value,
                      })
                    }
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-4 py-3 text-white outline-none focus:border-blue-500"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label className="mb-2 block text-sm text-slate-400">
                    Description
                  </label>
                  <textarea
                    rows={3}
                    value={editForm.description}
                    onChange={(e) =>
                      setEditForm({
                        ...editForm,
                        description: e.target.value,
                      })
                    }
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-4 py-3 text-white outline-none focus:border-blue-500"
                  />
                </div>

                <div>
                  <label className="mb-2 block text-sm text-slate-400">
                    Priority
                  </label>
                  <select
                    value={editForm.priority}
                    onChange={(e) =>
                      setEditForm({
                        ...editForm,
                        priority: e.target.value,
                      })
                    }
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-4 py-3 text-white"
                  >
                    <option value="low">Low</option>
                    <option value="medium">Medium</option>
                    <option value="high">High</option>
                    <option value="urgent">Urgent</option>
                  </select>
                </div>

                <div>
                  <label className="mb-2 block text-sm text-slate-400">
                    Assign Project Manager
                  </label>
                  <select
                    value={editForm.project_manager_id}
                    onChange={(e) =>
                      setEditForm({
                        ...editForm,
                        project_manager_id: e.target.value,
                      })
                    }
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-4 py-3 text-white"
                  >
                    <option value="">Select Project Manager</option>

                    {managers.map((manager) => (
                      <option
                        key={manager.id}
                        value={manager.id}
                        disabled={!manager.is_active}
                      >
                        {manager.full_name || "Unnamed Project Manager"}
                        {!manager.is_active ? " (Inactive)" : ""}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="mb-2 block text-sm text-slate-400">
                    Start Date
                  </label>
                  <input
                    type="date"
                    value={editForm.start_date}
                    onChange={(e) =>
                      setEditForm({
                        ...editForm,
                        start_date: e.target.value,
                      })
                    }
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-4 py-3 text-white"
                  />
                </div>

                <div>
                  <label className="mb-2 block text-sm text-slate-400">
                    Due Date
                  </label>
                  <input
                    type="date"
                    value={editForm.due_date}
                    onChange={(e) =>
                      setEditForm({
                        ...editForm,
                        due_date: e.target.value,
                      })
                    }
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-4 py-3 text-white"
                  />
                </div>
              </div>

              <div className="mt-7 flex flex-wrap justify-end gap-3">
                <button
                  onClick={() => setEditingProject(null)}
                  className="rounded-lg border border-slate-700 px-5 py-3 text-sm text-slate-300 hover:bg-slate-800"
                >
                  Cancel
                </button>

                <button
                  onClick={() => updateProjectMutation.mutate()}
                  disabled={updateProjectMutation.isPending}
                  className="rounded-lg bg-blue-600 px-5 py-3 text-sm font-semibold hover:bg-blue-500 disabled:opacity-50"
                >
                  {updateProjectMutation.isPending
                    ? "Saving..."
                    : "Save Changes"}
                </button>
              </div>
            </div>
          </div>
        )}

        <footer className="mt-8 border-t border-slate-800 pt-5 text-xs text-slate-500">
          QUADE Connect Workspace
        </footer>
      </main>
    </>
  );
}

export default ClientSubmissions;
