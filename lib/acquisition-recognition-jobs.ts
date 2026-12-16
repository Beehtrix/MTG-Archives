import { CATALOG_RECONCILIATION_STAGE } from "./acquisition-catalog-status";
import { PRINTING_STAGE } from "./acquisition-printing";
import { VISUAL_STAGE } from "./acquisition-visual";
import { acquisitionRecognitionDto, type RecognitionResponse } from "./acquisition-recognition-dto";

type EvidenceJob = {id: string; stage: string; status: RecognitionResponse["status"]; output: unknown; input?: unknown; createdAt?: Date | string};

// A catalog job depends on one specific OCR result. A timestamp tie can put
// that parent first because UUID order is independent of execution order.
function newestSource<T extends EvidenceJob>(sources: T[]): T | undefined {
  const first = sources[0];
  if (!first?.createdAt || first.stage === CATALOG_RECONCILIATION_STAGE) return first;
  return sources.find(job => job.stage === CATALOG_RECONCILIATION_STAGE &&
    job.createdAt?.valueOf() === first.createdAt?.valueOf() &&
    (job.input as {recognitionJobId?: string} | null)?.recognitionJobId === first.id) ?? first;
}
// Callers provide newest-first, owner-authorized jobs for this immutable photo.
// A failed/pending supplemental check retains prior photos and suggestions.
export function acquisitionRecognitionSelection<T extends EvidenceJob>(
  jobs: T[], visualEnabled: boolean, printingEnabled: boolean,
) {
  const visual = jobs.find(j=>j.stage === VISUAL_STAGE);
  const visualStatus = visual?.status ?? (visualEnabled ? "WAITING" : undefined);
  const sources = jobs.filter(j=>j.stage !== VISUAL_STAGE && j.stage !== PRINTING_STAGE&&
    (j.output as {referenceAdmission?:{status?:string}}|null)?.referenceAdmission?.status!=="SKIPPED");
  const latest = newestSource(sources);
  const completed = newestSource(sources.filter(j => j.status === "COMPLETE"));
  const printing = completed?.stage === CATALOG_RECONCILIATION_STAGE
    ? jobs.find(j=>j.stage === PRINTING_STAGE &&
      (j.output as {sourceCatalogJobId?: string} | null)?.sourceCatalogJobId === completed.id)
    : undefined;
  // Pending jobs store their source identity in input, which is not exposed by
  // the DTO. Find that run's latest printing job through the supplied input.
  const pending = completed?.stage === CATALOG_RECONCILIATION_STAGE
    ? jobs.find(j=>j.stage === PRINTING_STAGE &&
      (j as T & {input?: {catalogJobId?: string}}).input?.catalogJobId === completed.id)
    : undefined;
  const currentPrinting = pending ?? printing;
  const printingStatus = currentPrinting?.status ?? (printingEnabled ? "WAITING" : undefined);
  const job = currentPrinting?.status === "COMPLETE" ? currentPrinting : completed;
  return {job, latest, completed, visualStatus, printingStatus};
}

export function acquisitionRecognitionJobs<T extends EvidenceJob>(
  jobs: T[], visualEnabled: boolean, printingEnabled: boolean,
) {
  const {job, latest, completed, visualStatus, printingStatus} =
    acquisitionRecognitionSelection(jobs, visualEnabled, printingEnabled);
  // Older OCR observations contain a CHECKING placeholder, even before a
  // catalog job exists. Only catalog/printing jobs supply catalog evidence.
  // Preserve the stored observation and its suggestions without claiming work.
  const raw = job?.output;
  const displayOutput = job && job.stage !== CATALOG_RECONCILIATION_STAGE && job.stage !== PRINTING_STAGE &&
    raw && typeof raw === "object" && !Array.isArray(raw)
    ? {...raw, catalog: null} : raw;
  const evidence = acquisitionRecognitionDto(job?.status ?? "WAITING", displayOutput, visualStatus, printingStatus);
  if (latest && latest.id !== completed?.id) {
    evidence.status = latest.status;
    evidence.catalog = latest.status === "FAILED"
      ? latest.stage === CATALOG_RECONCILIATION_STAGE
        ? {status: "PROVIDER_ERROR", printingCoverage: "UNRESOLVED"} : null
      : latest.stage === CATALOG_RECONCILIATION_STAGE
        ? {status: "CHECKING", printingCoverage: "UNRESOLVED"} : null;
    if (evidence.result) {
      evidence.result.automaticAcceptance = false;
      if (evidence.result.status === "STRONG_MATCH") evidence.result.status = "REVIEW_REQUIRED";
    }
  }
  return {job, evidence, visualStatus, printingStatus};
}
