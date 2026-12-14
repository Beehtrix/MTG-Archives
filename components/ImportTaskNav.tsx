import type { ReactNode } from "react";

const tasks = [
  { id: "batches", label: "Scan batches", href: "/imports/batches" },
  { id: "scan", label: "Scan cards", href: "/imports/scan?input=scanner" },
  { id: "quick", label: "Quick add", href: "/imports/quick" },
  { id: "add", label: "Add one card", href: "/imports?view=add" },
  { id: "csv", label: "Import a file", href: "/imports?view=csv" },
  { id: "camera", label: "Camera", href: "/imports/scan?input=camera" },
  { id: "photos", label: "Upload photos", href: "/imports/scan?input=photos" },
  { id: "corrections", label: "Correction photos", href: "/imports/corrections" },
  { id: "history", label: "CSV import history", href: "/imports?view=history" },
  { id: "export", label: "Export inventory", href: "/imports?view=export" },
];

export function ImportTaskNav({ selected, children }: { selected: string; children?: ReactNode }) {
  return (
    <nav aria-label="Import tasks" className="import-task-nav">
      {tasks.map(({ id, label, href }) => (
        <a key={id} href={href} aria-current={selected === id ? "page" : undefined}>
          {label}
        </a>
      ))}
      {children}
    </nav>
  );
}
