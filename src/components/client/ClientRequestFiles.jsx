import { useState } from "react";
import { Download, FileText, LoaderCircle, Paperclip, Upload } from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { supabase } from "../../lib/supabaseClient";
import toast from "../../lib/toast";

const BUCKET = "client-project-files";
const MAX_BYTES = 25 * 1024 * 1024;
const prettySize = (bytes = 0) => bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

export default function ClientRequestFiles({ requestId }) {
  const queryClient = useQueryClient();
  const [uploading, setUploading] = useState(false);
  const filesQ = useQuery({
    queryKey: ["client-request-files", requestId],
    queryFn: async () => {
      const { data, error } = await supabase.from("client_project_request_files").select("id,file_name,storage_path,content_type,size_bytes,created_at").eq("request_id", requestId).order("created_at", { ascending: false });
      if (error) throw error;
      return data || [];
    },
  });

  const upload = async (event) => {
    const chosen = [...(event.target.files || [])];
    event.target.value = "";
    if (!chosen.length) return;
    const tooLarge = chosen.find((file) => file.size > MAX_BYTES);
    if (tooLarge) return toast.error(`${tooLarge.name} is larger than the 25 MB limit.`);
    setUploading(true);
    try {
      const { data: { user }, error: authError } = await supabase.auth.getUser();
      if (authError || !user) throw new Error("Please sign in again before uploading.");
      for (const file of chosen) {
        const safeName = file.name.replace(/[^\w.() -]/g, "_").slice(-120);
        const path = `${user.id}/${requestId}/${crypto.randomUUID()}-${safeName}`;
        const { error: storageError } = await supabase.storage.from(BUCKET).upload(path, file, { contentType: file.type || "application/octet-stream", upsert: false });
        if (storageError) throw storageError;
        const { error: rowError } = await supabase.from("client_project_request_files").insert({
          request_id: requestId, client_id: user.id, file_name: file.name, storage_path: path,
          content_type: file.type || null, size_bytes: file.size,
        });
        if (rowError) {
          await supabase.storage.from(BUCKET).remove([path]);
          throw rowError;
        }
      }
      await queryClient.invalidateQueries({ queryKey: ["client-request-files", requestId] });
      toast.success(chosen.length === 1 ? "File uploaded to the project." : `${chosen.length} files uploaded to the project.`);
    } catch (error) {
      toast.error(error.message || "Could not upload the project files.");
    } finally {
      setUploading(false);
    }
  };

  const download = async (file) => {
    const { data, error } = await supabase.storage.from(BUCKET).createSignedUrl(file.storage_path, 60);
    if (error) return toast.error(error.message || "Could not open this file.");
    window.open(data.signedUrl, "_blank", "noopener,noreferrer");
  };

  return (
    <section className="mt-4 rounded-xl border border-slate-700/70 bg-[#0D172A]/70 p-3.5" aria-label="Project files">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm font-semibold text-slate-200"><Paperclip size={15} className="text-sky-300" /> Project files <span className="rounded-full bg-slate-800 px-2 py-0.5 text-[11px] text-slate-400">{filesQ.data?.length || 0}</span></div>
        <label className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-600 px-2.5 py-1.5 text-xs font-semibold text-slate-200 transition hover:border-sky-400/50 hover:bg-sky-400/10 ${uploading ? "pointer-events-none opacity-60" : ""}`}>
          {uploading ? <LoaderCircle size={13} className="animate-spin" /> : <Upload size={13} />}{uploading ? "Uploading…" : "Upload files"}
          <input className="sr-only" type="file" multiple disabled={uploading} onChange={upload} aria-label="Upload files to this project" />
        </label>
      </div>
      <p className="mt-1 text-[11px] text-slate-500">PDF, Office documents, drawings and other project files · up to 25 MB each</p>
      {filesQ.isLoading ? <div className="flex justify-center py-4"><LoaderCircle size={16} className="animate-spin text-slate-500" /></div> : filesQ.error ? <p className="mt-3 rounded-lg border border-amber-400/20 bg-amber-400/[0.06] px-3 py-2 text-xs text-amber-200">Project uploads need the private storage setup to be enabled. Ask your administrator to apply the SQL setup.</p> : filesQ.data?.length ? (
        <ul className="mt-3 divide-y divide-slate-800/80">
          {filesQ.data.map((file) => <li key={file.id} className="flex items-center gap-2 py-2 first:pt-0 last:pb-0"><FileText size={15} className="shrink-0 text-slate-500" /><span className="min-w-0 flex-1 truncate text-xs text-slate-200" title={file.file_name}>{file.file_name}<span className="ml-2 text-slate-500">{prettySize(file.size_bytes)}</span></span><button type="button" onClick={() => download(file)} className="rounded-md p-1.5 text-sky-300 transition hover:bg-sky-400/10" aria-label={`Download ${file.file_name}`}><Download size={15} /></button></li>)}
        </ul>
      ) : <p className="mt-3 text-xs text-slate-500">No files added yet.</p>}
    </section>
  );
}
