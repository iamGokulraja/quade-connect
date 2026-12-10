import { supabase } from "./supabaseClient";

export const CLIENT_PROJECT_FILES_BUCKET = "client-project-files";
export const CLIENT_PROJECT_FILE_MAX_BYTES = 25 * 1024 * 1024;

export async function uploadClientProjectFiles(requestId, clientId, files) {
  const tooLarge = files.find((file) => file.size > CLIENT_PROJECT_FILE_MAX_BYTES);
  if (tooLarge) throw new Error(`${tooLarge.name} is larger than the 25 MB limit.`);

  let uploadedCount = 0;
  for (const file of files) {
    const safeName = file.name.replace(/[^\w.() -]/g, "_").slice(-120);
    const path = `${clientId}/${requestId}/${crypto.randomUUID()}-${safeName}`;
    const { error: storageError } = await supabase.storage.from(CLIENT_PROJECT_FILES_BUCKET).upload(path, file, {
      contentType: file.type || "application/octet-stream",
      upsert: false,
    });
    if (storageError) {
      const error = new Error(storageError.message || "Could not upload project files.");
      error.uploadedCount = uploadedCount;
      throw error;
    }

    const { error: rowError } = await supabase.from("client_project_request_files").insert({
      request_id: requestId,
      client_id: clientId,
      file_name: file.name,
      storage_path: path,
      content_type: file.type || null,
      size_bytes: file.size,
    });
    if (rowError) {
      await supabase.storage.from(CLIENT_PROJECT_FILES_BUCKET).remove([path]);
      const error = new Error(rowError.message || "Could not save the project file record.");
      error.uploadedCount = uploadedCount;
      throw error;
    }
    uploadedCount += 1;
  }
  return uploadedCount;
}
