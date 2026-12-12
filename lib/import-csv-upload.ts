export const CSV_MAX_MIB = 16;
export const CSV_MAX_BYTES = CSV_MAX_MIB * 1024 * 1024;
const MULTIPART_MAX_BYTES = CSV_MAX_BYTES + 64 * 1024;

export const csvUploadErrors = {
  size: `Choose a CSV file of ${CSV_MAX_MIB} MiB or less.`,
  file: "Choose a nonempty CSV file.",
  owner: "Choose an active inventory owner before uploading.",
  format: "The CSV could not be read. Check the header, column count, and quoted fields.",
} as const;

export class CsvUploadError extends Error {
  constructor(readonly code: keyof typeof csvUploadErrors) { super(csvUploadErrors[code]); }
}

export async function readCsvUpload(request: Request) {
  const contentType = request.headers.get("content-type") ?? "";
  if (!request.body || !/^multipart\/form-data\s*;/i.test(contentType))
    throw new CsvUploadError("file");
  if (Number(request.headers.get("content-length")) > MULTIPART_MAX_BYTES)
    throw new CsvUploadError("size");

  let bytes = 0;
  const body = request.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      bytes += chunk.byteLength;
      if (bytes > MULTIPART_MAX_BYTES) throw new CsvUploadError("size");
      controller.enqueue(chunk);
    },
  }));
  let form: FormData;
  try {
    form = await new Response(body, { headers: { "Content-Type": contentType } }).formData();
  } catch {
    throw new CsvUploadError(bytes > MULTIPART_MAX_BYTES ? "size" : "file");
  }
  const file = form.get("csvFile");
  if (!file || typeof file === "string" || !file.size) throw new CsvUploadError("file");
  if (file.size > CSV_MAX_BYTES) throw new CsvUploadError("size");
  return { form, file };
}
