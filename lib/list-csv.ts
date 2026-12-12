import Papa from "papaparse";

// Preserve signed numeric fields. Text that a spreadsheet could interpret as a formula stays literal.
export function buildCsv(headers: string[], rows: unknown[][]) {
  return (
    Papa.unparse(
      { fields: headers, data: rows },
      {
        newline: "\n",
        escapeFormulae: /^(?:[\t\r\n]|\s*[=+@-])/,
      },
    ) + "\n"
  );
}

export function csvDownload(filename: string, csv: string) {
  return new Response(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "private, no-store",
    },
  });
}

export function listExportHref(
  path: string,
  filters: Record<string, string | undefined>,
) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (value) query.set(key, value);
  }
  return query.size ? `${path}?${query}` : path;
}
