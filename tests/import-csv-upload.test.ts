import assert from "node:assert/strict";
import test from "node:test";
import { CSV_MAX_BYTES, CsvUploadError, readCsvUpload } from "../lib/import-csv-upload";

function multipart(bytes: number) {
  const form = new FormData();
  form.set("duplicateBehavior", "preview");
  form.set("csvFile", new Blob([new Uint8Array(bytes)]), "collection.csv");
  return new Request("http://localhost/api/imports/preview", { method: "POST", body: form });
}

test("the multipart reader accepts a multi-MiB file and the exact CSV limit", async () => {
  for (const bytes of [2 * 1024 * 1024, CSV_MAX_BYTES]) {
    const { file, form } = await readCsvUpload(multipart(bytes));
    assert.equal(file.size, bytes);
    assert.equal(file.name, "collection.csv");
    assert.equal(form.get("duplicateBehavior"), "preview");
  }
});

test("CSV and multipart limits apply with or without a declared request size", async () => {
  const tooLarge = (error: unknown) => error instanceof CsvUploadError && error.code === "size";
  await assert.rejects(readCsvUpload(multipart(CSV_MAX_BYTES + 1)), tooLarge);
  // Use a wire-format body here. Cancelling Node's outgoing FormData encoder
  // mid-iteration is different from cancelling an incoming request stream.
  const encoded = multipart(CSV_MAX_BYTES + 65536);
  const incoming = new Request(encoded.url, {
    method: "POST", headers: encoded.headers, body: await encoded.arrayBuffer(),
  });
  await assert.rejects(readCsvUpload(incoming), tooLarge);
  const overHeader = multipart(1);
  overHeader.headers.set("content-length", String(CSV_MAX_BYTES + 65537));
  await assert.rejects(readCsvUpload(overHeader), tooLarge);
});

test("missing or empty uploads return a file error", async () => {
  for (const request of [multipart(0), new Request("http://localhost/", { method: "POST", body: "plain" })])
    await assert.rejects(readCsvUpload(request), (error: unknown) => error instanceof CsvUploadError && error.code === "file");
});
