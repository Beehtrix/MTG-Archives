import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { spawn } from "node:child_process";
import {
  access,
  cp,
  mkdir,
  open,
  mkdtemp,
  readdir,
  rmdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
  lstat,
  realpath,
} from "node:fs/promises";
import { createReadStream, existsSync, readFileSync } from "node:fs";
import { constants } from "node:fs";
import { createGunzip } from "node:zlib";
import { basename, dirname, join, parse, resolve, sep } from "node:path";
import { tmpdir, homedir } from "node:os";
import { beginCorrectionBackup, buildCorrectionRemovalPrelude, buildCorrectionRestoreFence } from "./acquisition-correction-backup";

const BACKUP_PREFIX = "mtg-archives-backup-";
const BACKUP_SUFFIX = ".tar.gz";
const DB_DUMP_FILENAME = "database.dump";
const MANIFEST_FILENAME = "manifest.json";
const RESTORE_README_FILENAME = "README-restore.txt";
const APPDATA_ARCHIVE_FILENAME = "appdata.tar.gz";

export type BackupManifest = {
  app: "MTG Archives";
  createdAt: string;
  backupVersion: 1;
  backupToolVersion: string;
  appVersion: string | null;
  database: {
    type: "postgres";
    format: "pg_dump_custom";
    filename: typeof DB_DUMP_FILENAME;
    name: string;
    host: string;
    port: number;
    schema: string | null;
  };
  runtime: {
    hostname: string | null;
    containerName: string | null;
    nodeEnv: string | null;
  };
  included: {
    database: true;
    appdata: boolean;
  };
  appdata: Array<{
    envName: string;
    sourcePath: string;
    archivePath: string;
  }>;
};

type PgConnection = {
  database: string;
  host: string;
  port: number;
  user: string;
  password?: string;
  schema: string | null;
};

type CommandResult = {
  stdout: string;
  stderr: string;
};

export type BackupListEntry = {
  path: string;
  filename: string;
  sizeBytes: number;
  createdAt: string | null;
  manifest: BackupManifest | null;
};

export type RestoreOptions = {
  force?: boolean;
  confirmation?: string;
};

export function loadEnvFile(path = ".env") {
  try {
    const text = readFileSync(path, "utf8");
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const index = line.indexOf("=");
      if (index === -1) continue;
      const key = line.slice(0, index).trim();
      const value = line
        .slice(index + 1)
        .trim()
        .replace(/^["']|["']$/g, "");
      if (key && process.env[key] === undefined) process.env[key] = value;
    }
  } catch (error: any) {
    if (error?.code !== "ENOENT") throw error;
  }
}

export function getBackupDir(
  env: Record<string, string | undefined> = process.env,
) {
  return env.BACKUP_DIR || env.BACKUPS_DATA_PATH || "/app/backups";
}

export function getApplicationBackupDir(
  env: Record<string, string | undefined> = process.env,
) {
  return join(getBackupDir(env), "application");
}

export function getDefaultAppdataPaths(
  env: Record<string, string | undefined> = process.env,
) {
  const configured = env.BACKUP_APPDATA_PATHS;
  if (configured) {
    const paths = configured
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean)
      .map((sourcePath, index) => ({
        envName: `BACKUP_APPDATA_PATHS_${index + 1}`,
        sourcePath,
        archivePath: `appdata/custom-${index + 1}`,
      }));
    const uploads = env.UPLOADS_DATA_PATH;
    if (uploads && !paths.some(entry => isInsidePath(resolve(uploads), resolve(entry.sourcePath)))) {
      // A custom subdirectory is subsumed by the required uploads root; do not
      // create overlapping restore targets for the same private files.
      const covered = paths.filter(entry => !isInsidePath(resolve(entry.sourcePath), resolve(uploads)));
      covered.push({ envName: "UPLOADS_DATA_PATH", sourcePath: uploads, archivePath: "appdata/uploads" });
      return covered;
    }
    return paths;
  }

  return [
    ["UPLOADS_DATA_PATH", "uploads"],
    ["IMPORTS_DATA_PATH", "imports"],
    ["EXPORTS_DATA_PATH", "exports"],
    ["SCRYFALL_CONTAINER_DATA_PATH", "scryfall"],
  ]
    .map(([envName, archiveName]) => {
      const sourcePath = env[envName];
      if (!sourcePath) return null;
      return {
        envName,
        sourcePath,
        archivePath: `appdata/${archiveName}`,
      };
    })
    .filter((value): value is NonNullable<typeof value> => Boolean(value));
}

export function parseDatabaseUrl(databaseUrl: string): PgConnection {
  if (!databaseUrl) throw new Error("DATABASE_URL is required.");
  const parsed = new URL(databaseUrl);
  if (!["postgres:", "postgresql:"].includes(parsed.protocol)) {
    throw new Error("DATABASE_URL must be a PostgreSQL connection string.");
  }
  const database = decodeURIComponent(parsed.pathname.replace(/^\//, ""));
  if (!database) throw new Error("DATABASE_URL must include a database name.");
  return {
    database,
    host: parsed.hostname || "localhost",
    port: parsed.port ? Number(parsed.port) : 5432,
    user: decodeURIComponent(parsed.username || ""),
    password: parsed.password ? decodeURIComponent(parsed.password) : undefined,
    schema: parsed.searchParams.get("schema"),
  };
}

export function buildPgEnv(connection: PgConnection) {
  return {
    ...process.env,
    PGHOST: connection.host,
    PGPORT: String(connection.port),
    PGDATABASE: connection.database,
    PGUSER: connection.user,
    ...(connection.password ? { PGPASSWORD: connection.password } : {}),
  };
}

export function timestampForFilename(date = new Date()) {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(
    date.getUTCDate(),
  )}-${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(
    date.getUTCSeconds(),
  )}`;
}

export function sanitizeManifest(manifest: BackupManifest) {
  return JSON.stringify(manifest);
}

// Claim the timestamp on the backup share before writing. All creators use the
// canonical filename accepted by restore tools, including simultaneous requests.
export async function reserveBackupWorkspace(directory: string, started = new Date()) {
  for (let time = started.getTime(); ; time += 1000) {
    const stamp = timestampForFilename(new Date(time));
    const finalPath = join(directory, `${BACKUP_PREFIX}${stamp}${BACKUP_SUFFIX}`);
    const workspace = join(directory, ".creating-" + stamp);
    try {
      await mkdir(workspace, { mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
      throw error;
    }
    if (!existsSync(finalPath)) return { workspace, finalPath };
    await rmdir(workspace);
  }
}

export async function createBackup() {
  loadEnvFile();
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL is required.");

  const connection = parseDatabaseUrl(databaseUrl);
  await assertMatchingDumpClient(connection);
  const backupDir = resolve(getApplicationBackupDir());
  await mkdir(backupDir, { recursive: true });

  const { workspace, finalPath } = await reserveBackupWorkspace(backupDir);
  let protection: Awaited<ReturnType<typeof beginCorrectionBackup>> | undefined;
  const failures: unknown[] = [];
  let result!: { path: string; sizeBytes: number; manifest: BackupManifest };
  try {
    protection = await beginCorrectionBackup();
    const bundleRoot = join(workspace, "bundle");
    await mkdir(bundleRoot, { recursive: true });

    const dumpPath = join(bundleRoot, DB_DUMP_FILENAME);
    await runCommand(
      "pg_dump",
      [
        "--format=custom",
        "--file",
        dumpPath,
        "--no-owner",
        "--no-acl",
        "--schema",
        connection.schema || "public",
      ],
      {
        env: buildPgEnv(connection),
      },
    );

    const appdataEntries = await prepareAppdataArchive(bundleRoot);
    const manifest = await buildManifest(connection, appdataEntries);
    await writeFile(
      join(bundleRoot, MANIFEST_FILENAME),
      `${JSON.stringify(manifest, null, 2)}\n`,
    );
    await writeFile(join(bundleRoot, RESTORE_README_FILENAME), restoreReadme());

    const stagedPath = join(workspace, "archive.tar.gz");
    await runCommand("tar", [
      "-czf",
      stagedPath,
      "-C",
      bundleRoot,
      MANIFEST_FILENAME,
      DB_DUMP_FILENAME,
      ...(manifest.included.appdata ? [APPDATA_ARCHIVE_FILENAME] : []),
      RESTORE_README_FILENAME,
    ]);

    const sizeBytes = (await stat(stagedPath)).size;
    await rename(stagedPath, finalPath);
    await rememberPublishedArchive(finalPath);
    await applyRetention(backupDir);
    result = { path: finalPath, sizeBytes, manifest };
  } catch (error) {
    failures.push(error);
  } finally {
    try { await protection?.release(); } catch (error) { failures.push(error); }
    try { await rm(workspace, { recursive: true, force: true }); } catch (error) { failures.push(error); }
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) {
    const first = failures[0];
    const message = first instanceof Error ? first.message : "Backup failed or cleanup incomplete.";
    throw new AggregateError(failures, `${message} (${failures.length} failures retained.)`, { cause: first });
  }
  return result;
}

// Store the completion proof separately from the archive. Copying or changing an
// archive invalidates it. Existing installations verify each unchanged legacy
// archive once, including its payload, before using the fast manifest reader.
const verifiedArchives = new Map<string, string>();
const proofPath = (path: string) => join(dirname(path), "." + basename(path) + ".complete");

async function archiveIdentity(path: string) {
  const info = await lstat(path, { bigint: true });
  if (!info.isFile()) return null;
  return { signature: [1, info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(":"), size: Number(info.size) };
}

async function hasCompletionRecord(path: string, signature: string) {
  if (verifiedArchives.get(path) === signature) return true;
  // Bound reads even if the optional record on a mounted share is malformed.
  const proof = proofPath(path);
  const info = await lstat(proof).catch(() => null);
  if (!info?.isFile() || info.size !== signature.length) return false;
  const handle = await open(proof, "r").catch(() => null);
  if (!handle) return false;
  try {
    const buffer = Buffer.alloc(signature.length + 1);
    const { bytesRead } = await handle.read(buffer);
    return bytesRead === signature.length && buffer.toString("utf8", 0, bytesRead) === signature;
  } finally { await handle.close(); }
}

async function rememberPublishedArchive(path: string, signature?: string) {
  const stamp = signature ?? (await archiveIdentity(path))?.signature;
  if (!stamp) return;
  verifiedArchives.set(path, stamp);
  const proof = proofPath(path);
  const tmp = proof + "." + randomUUID();
  try {
    await writeFile(tmp, stamp, { flag: "wx", mode: 0o600 });
    await rename(tmp, proof);
  } catch {
    // A read-only legacy directory can still be verified for this process.
    await rm(tmp, { force: true }).catch(() => {});
  }
}

async function removeCompletionRecord(path: string) {
  verifiedArchives.delete(path);
  await rm(proofPath(path), { force: true });
}

async function verifyWholeArchive(path: string, manifest: BackupManifest) {
  const listing = (await runCommand("tar", ["-tzf", path])).stdout;
  const names = new Set(listing.split(/\r?\n/).map(name => name.replace(/^\.\//, "")));
  if (!names.has(MANIFEST_FILENAME) || !names.has(DB_DUMP_FILENAME) ||
      (manifest.included?.appdata && !names.has(APPDATA_ARCHIVE_FILENAME))) {
    throw new Error("The backup archive is incomplete.");
  }
}

async function completedBackup(path: string): Promise<BackupListEntry | null> {
  const before = await archiveIdentity(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (!before) return null;
  let manifest: BackupManifest;
  try {
    manifest = await readManifestFromBackup(path);
    if (!manifest || typeof manifest !== "object") return null;
    if (!(await hasCompletionRecord(path, before.signature))) {
      await verifyWholeArchive(path, manifest);
      if ((await archiveIdentity(path))?.signature !== before.signature) return null;
      await rememberPublishedArchive(path, before.signature);
    }
  } catch (error) {
    // Never let an unavailable verification tool authorize retention.
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" && !existsSync(path)) return null;
    if (code && code !== "Z_DATA_ERROR" && code !== "Z_BUF_ERROR") throw error;
    return null;
  }
  return { path, filename: basename(path), manifest, sizeBytes: before.size,
    createdAt: manifest.createdAt ?? timestampFromBackupFilename(basename(path)) };
}

export async function getCompletedBackup(filename: string): Promise<BackupListEntry> {
  for (const directory of [getApplicationBackupDir(), getBackupDir()]) {
    const entry = await completedBackup(getBackupPathForFilename(filename, resolve(directory)));
    if (entry) return entry;
  }
  throw new Error("Completed backup not found.");
}

export async function listBackups(
  backupDir?: string,
): Promise<BackupListEntry[]> {
  const directories = backupDir
    ? [backupDir]
    : [resolve(getApplicationBackupDir()), resolve(getBackupDir())];
  const entries: BackupListEntry[] = [];
  const seen = new Set<string>();
  for (const directory of directories) {
    await mkdir(directory, { recursive: true });
    const files = await readdir(directory);
    for (const filename of files.filter(
      (file) => file.startsWith(BACKUP_PREFIX) && file.endsWith(BACKUP_SUFFIX),
    )) {
      if (seen.has(filename)) continue;
      const entry = await completedBackup(join(directory, filename));
      if (entry) {
        entries.push(entry);
        seen.add(filename);
      }
    }
  }
  return entries.sort((a, b) => b.filename.localeCompare(a.filename));
}

export function getBackupPathForFilename(filename: string, backupDir?: string) {
  const cleanFilename = filename.trim();
  if (
    !cleanFilename ||
    cleanFilename !== basename(cleanFilename) ||
    !cleanFilename.startsWith(BACKUP_PREFIX) ||
    !cleanFilename.endsWith(BACKUP_SUFFIX)
  ) {
    throw new Error("Invalid backup filename.");
  }
  if (backupDir) return join(backupDir, cleanFilename);
  const current = join(resolve(getApplicationBackupDir()), cleanFilename);
  return existsSync(current)
    ? current
    : join(resolve(getBackupDir()), cleanFilename);
}

export async function saveUploadedBackupArchive(
  content: Buffer,
  originalFilename: string,
) {
  loadEnvFile();
  if (content.byteLength === 0) throw new Error("Uploaded backup is empty.");
  const backupDir = resolve(getApplicationBackupDir());
  await mkdir(backupDir, { recursive: true });
  const filename = uploadedBackupFilename(originalFilename);
  const finalPath = getBackupPathForFilename(filename, backupDir);
  const workspace = await mkdtemp(join(backupDir, ".upload-"));
  const tempPath = join(workspace, "archive.tar.gz");

  try {
    await writeFile(tempPath, content, { flag: "wx", mode: 0o600 });
    const manifest = await readManifestFromBackup(tempPath);
    validateManifest(manifest);
    await verifyWholeArchive(tempPath, manifest);
    await rename(tempPath, finalPath);
    await rememberPublishedArchive(finalPath);
    return {
      path: finalPath,
      filename,
      manifest,
      sizeBytes: (await stat(finalPath)).size,
    };
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
}

export async function deleteBackupByFilename(filename: string) {
  loadEnvFile();
  const { path: backupPath } = await getCompletedBackup(filename);
  if (
    ![resolve(getBackupDir()), resolve(getApplicationBackupDir())].includes(
      resolve(dirname(backupPath)),
    )
  ) {
    throw new Error("Refusing to delete a backup outside BACKUP_DIR.");
  }
  await rm(backupPath, { force: false });
  await removeCompletionRecord(backupPath);
  return backupPath;
}

export async function applyRetention(
  backupDir = resolve(getApplicationBackupDir()),
) {
  const count = Number(process.env.BACKUP_RETENTION_COUNT || 0);
  const days = Number(process.env.BACKUP_RETENTION_DAYS || 0);
  if (!count && !days) return [];

  const entries = await listBackups(backupDir);
  const keep = new Set<string>();
  const deleted: string[] = [];
  if (count > 0) {
    for (const entry of entries.slice(0, count)) keep.add(entry.path);
  }
  const cutoff =
    days > 0
      ? Date.now() - days * 24 * 60 * 60 * 1000
      : Number.NEGATIVE_INFINITY;

  for (const entry of entries) {
    if (keep.has(entry.path)) continue;
    const createdAt = entry.createdAt ? Date.parse(entry.createdAt) : NaN;
    const isExpiredByAge =
      days > 0 && Number.isFinite(createdAt) && createdAt < cutoff;
    const isExpiredByCount = count > 0 && entries.indexOf(entry) >= count;
    if (!isExpiredByAge && !isExpiredByCount) continue;
    if (resolve(dirname(entry.path)) !== resolve(backupDir)) {
      throw new Error("Refusing to delete a backup outside BACKUP_DIR.");
    }
    await rm(entry.path, { force: true });
    await removeCompletionRecord(entry.path);
    deleted.push(entry.path);
  }
  return deleted;
}

export async function restoreBackup(
  backupPath: string,
  options: RestoreOptions = {},
) {
  loadEnvFile();
  if (!backupPath) throw new Error("Backup path is required.");
  const fullBackupPath = resolve(backupPath);
  await access(fullBackupPath, constants.R_OK);

  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL is required.");
  const connection = parseDatabaseUrl(databaseUrl);
  const workspace = await mkdtemp(join(tmpdir(), "mtg-archives-restore-"));
  try {
    const extractDir = join(workspace, "extract");
    await mkdir(extractDir, { recursive: true });
    await validateArchiveMembers(fullBackupPath, (name) =>
      [
        MANIFEST_FILENAME,
        DB_DUMP_FILENAME,
        APPDATA_ARCHIVE_FILENAME,
        RESTORE_README_FILENAME,
      ].includes(name),
    );
    await runCommand("tar", ["-xzf", fullBackupPath, "-C", extractDir]);

    const manifest = JSON.parse(
      await readFile(join(extractDir, MANIFEST_FILENAME), "utf8"),
    ) as BackupManifest;
    validateManifest(manifest);
    const schema = connection.schema || "public";
    if ((manifest.database.schema || "public") !== schema) {
      throw new Error("Backup schema must match the configured target schema.");
    }
    const dumpPath = join(extractDir, DB_DUMP_FILENAME);
    if (!(await lstat(dumpPath)).isFile())
      throw new Error("Database dump must be a regular file.");
    const listing = await runCommand("pg_restore", ["--list", dumpPath]);
    const dumpMajor = Number(
      listing.stdout.match(/Dumped by pg_dump version: (\d+)/)?.[1],
    );
    const serverMajor = await getServerMajor(connection);
    if (!dumpMajor || dumpMajor > serverMajor)
      throw new Error(
        "Backup was created by a newer or unknown PostgreSQL client; assess compatibility before restoring.",
      );
    // Fully read/decompress the dump before any destructive step. This SQL file
    // is then executed with the schema replacement in ONE database transaction.
    const sqlPath = join(workspace, "restore.sql");
    await runCommand("pg_restore", [
      "--no-owner",
      "--no-acl",
      "--schema",
      schema,
      "--file",
      sqlPath,
      dumpPath,
    ]);
    const appdataPlan = manifest.included.appdata
      ? await prepareRestoreAppdata(extractDir, manifest)
      : [];

    if (!options.force) {
      return {
        dryRun: true as const,
        manifest,
        message:
          "Restore was not run. Re-run with --force and type RESTORE to replace the current database.",
      };
    }

    await requireRestoreConfirmation(options.confirmation);
    const prelude = join(workspace, "replace-schema.sql");
    await writeFile(
      prelude,
      // Schema-filtered dumps omit extension definitions. Dropping the schema
      // also drops its pg_trgm extension, required by the app's catalog indexes.
      buildRestoreSchemaPrelude(schema),
    );
    const credentialFence = join(
      workspace,
      "revalidate-restored-credentials.sql",
    );
    await writeFile(credentialFence, buildRestoreRuntimeFence(schema));
    await runCommand(
      "psql",
      [
        "--no-psqlrc",
        "--single-transaction",
        "--set",
        "ON_ERROR_STOP=1",
        "--file",
        prelude,
        "--file",
        sqlPath,
        "--file",
        credentialFence,
      ],
      { env: buildPgEnv(connection) },
    );

    await applyRestoreAppdata(appdataPlan);
    return {
      dryRun: false as const,
      manifest,
      credentialsRevalidated: true as const,
      workerClaimsInvalidated: true as const,
    };
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
}

export function buildRestoreSchemaPrelude(schema: string) {
  const target = quotePgIdentifier(schema);
  return buildCorrectionRemovalPrelude(schema) + `DROP SCHEMA IF EXISTS ${target} CASCADE; CREATE SCHEMA ${target}; CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA ${target};\n`;
}

/** Runs after the dump, inside the same fail-fast replacement transaction.
 * Legacy archives without authentication/scanner tables remain compatible. */
export function buildRestoreCredentialFence(schema: string) {
  const table = (name: string) =>
    `${quotePgIdentifier(schema)}.${quotePgIdentifier(name)}`;
  // Escape strings explicitly rather than relying on session string settings or
  // a dollar-quote delimiter that could occur in a configured schema name.
  const literal = (value: string) =>
    `E'${value.replaceAll("\\", "\\\\").replaceAll("'", "''")}'`;
  const statement = (name: string, action: string) =>
    `IF to_regclass(${literal(table(name))}) IS NOT NULL THEN ${action}; END IF;`;
  const body = `BEGIN
${statement("AuthSession", `DELETE FROM ${table("AuthSession")}`)}
${statement("ScanConnectorGrant", `UPDATE ${table("ScanConnectorGrant")} SET "revokedAt" = CURRENT_TIMESTAMP WHERE "revokedAt" IS NULL`)}
${statement("ScannerPairing", `DELETE FROM ${table("ScannerPairing")}`)}
${statement("ScannerAgent", `UPDATE ${table("ScannerAgent")} SET "revokedAt" = CURRENT_TIMESTAMP WHERE "revokedAt" IS NULL`)}
END;`;
  return `DO ${literal(body)};\n`;
}

/** Invalidates pre-restore publication authority without resetting retries,
 * saved results, human review or completed cache entries. Runs only inside the
 * same replacement transaction as the restored schema and credential fence. */
export function buildRestoreWorkerLeaseFence(schema: string) {
  const table = (name: string) =>
    `${quotePgIdentifier(schema)}.${quotePgIdentifier(name)}`;
  const literal = (value: string) =>
    `E'${value.replaceAll("\\", "\\\\").replaceAll("'", "''")}'`;
  const jobs = table("AcquisitionProcessingJob");
  const lookup = table("AcquisitionCatalogLookup");
  const body = `BEGIN
IF to_regclass(${literal(jobs)}) IS NOT NULL THEN
  UPDATE ${jobs} SET status='PENDING', "leaseToken"=NULL,
    "leaseExpiresAt"=NULL, "availableAt"=CURRENT_TIMESTAMP,
    "errorCode"='RESTORE_INTERRUPTED', "updatedAt"=CURRENT_TIMESTAMP
    WHERE status='RUNNING' AND attempts<"maxAttempts";
  UPDATE ${jobs} SET status='FAILED', "leaseToken"=NULL,
    "leaseExpiresAt"=NULL, "availableAt"=CURRENT_TIMESTAMP,
    "errorCode"='RESTORE_INTERRUPTED', "updatedAt"=CURRENT_TIMESTAMP
    WHERE status='RUNNING' AND attempts>="maxAttempts";
END IF;
IF to_regclass(${literal(lookup)}) IS NOT NULL THEN
  UPDATE ${lookup} SET status='PENDING', "leaseToken"=NULL,
    "leaseExpiresAt"=NULL, "expiresAt"=NULL, "updatedAt"=CURRENT_TIMESTAMP
    WHERE status='RUNNING';
END IF;
END;`;
  return `DO ${literal(body)};\n`;
}

export function buildRestoreRuntimeFence(schema: string) {
  return buildRestoreCredentialFence(schema) + buildRestoreWorkerLeaseFence(schema) + buildCorrectionRestoreFence(schema);
}

const TAR_BLOCK_SIZE = 512;
const MAX_LEADING_MANIFEST_BYTES = 1024 * 1024;
const TAR_METADATA_TYPES = new Set(["x", "g", "L", "K"]);

function parseTarOctal(field: Buffer) {
  const text = field.toString("ascii").replace(/\0/g, "").trim();
  const value = text ? Number.parseInt(text, 8) : 0;
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error("Backup archive has an invalid tar header.");
  }
  return value;
}

function tarEntryName(header: Buffer) {
  const field = (start: number, end: number) => {
    const raw = header.subarray(start, end);
    const nul = raw.indexOf(0);
    return raw.subarray(0, nul === -1 ? raw.length : nul).toString("utf8");
  };
  const name = field(0, 100);
  const isUstar = header.subarray(257, 262).toString("ascii") === "ustar";
  const prefix = isUstar ? field(345, 500) : "";
  return (prefix ? `${prefix}/${name}` : name).replace(/^\.\//, "");
}

/**
 * Reads one entry from the start of a .tar.gz without decompressing the rest
 * of the archive. Backup bundles are written with manifest.json first, so
 * listing and downloading backups stays fast however large the dump or appdata
 * payload is. Returns null when the wanted file is not the leading entry.
 */
async function readLeadingTarEntry(archivePath: string, wanted: string) {
  const source = createReadStream(archivePath);
  const gunzip = createGunzip();
  source.on("error", (error) => gunzip.destroy(error));
  source.pipe(gunzip);
  let buffered = Buffer.alloc(0);
  let offset = 0;
  let metadataEntries = 0;
  try {
    for await (const chunk of gunzip) {
      buffered = Buffer.concat([buffered, chunk as Buffer]);
      while (buffered.length >= offset + TAR_BLOCK_SIZE) {
        const header = buffered.subarray(offset, offset + TAR_BLOCK_SIZE);
        if (header.every((byte) => byte === 0)) return null;
        const size = parseTarOctal(header.subarray(124, 136));
        const type = header[156] === 0 ? "0" : String.fromCharCode(header[156]);
        const dataStart = offset + TAR_BLOCK_SIZE;
        if (type === "0" && tarEntryName(header) === wanted) {
          if (size > MAX_LEADING_MANIFEST_BYTES) {
            throw new Error("Backup manifest is too large.");
          }
          if (buffered.length < dataStart + size) break;
          return Buffer.from(buffered.subarray(dataStart, dataStart + size));
        }
        if (!TAR_METADATA_TYPES.has(type) || ++metadataEntries > 8) return null;
        offset = dataStart + Math.ceil(size / TAR_BLOCK_SIZE) * TAR_BLOCK_SIZE;
        if (offset > MAX_LEADING_MANIFEST_BYTES) return null;
      }
      if (buffered.length > 2 * MAX_LEADING_MANIFEST_BYTES + 4 * TAR_BLOCK_SIZE) {
        return null;
      }
    }
    return null;
  } finally {
    source.destroy();
    gunzip.destroy();
  }
}

export async function readManifestFromBackup(backupPath: string) {
  const leading = await readLeadingTarEntry(backupPath, MANIFEST_FILENAME);
  if (leading) return JSON.parse(leading.toString("utf8")) as BackupManifest;

  // Archives repacked by hand may not lead with the manifest: extract it.
  const workspace = await mkdtemp(join(tmpdir(), "mtg-archives-manifest-"));
  try {
    await runCommand("tar", [
      "-xzf",
      backupPath,
      "-C",
      workspace,
      MANIFEST_FILENAME,
    ]);
    return JSON.parse(
      await readFile(join(workspace, MANIFEST_FILENAME), "utf8"),
    ) as BackupManifest;
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
}

export function formatBytes(sizeBytes: number) {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let size = sizeBytes;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${size.toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`;
}

async function buildManifest(
  connection: PgConnection,
  appdata: BackupManifest["appdata"],
): Promise<BackupManifest> {
  return {
    app: "MTG Archives",
    createdAt: new Date().toISOString(),
    backupVersion: 1,
    backupToolVersion: "1",
    appVersion: await getGitSha(),
    database: {
      type: "postgres",
      format: "pg_dump_custom",
      filename: DB_DUMP_FILENAME,
      name: connection.database,
      host: connection.host,
      port: connection.port,
      schema: connection.schema,
    },
    runtime: {
      hostname: process.env.HOSTNAME || null,
      containerName: process.env.CONTAINER_NAME || null,
      nodeEnv: process.env.NODE_ENV || null,
    },
    included: {
      database: true,
      appdata: appdata.length > 0,
    },
    appdata,
  };
}

async function prepareAppdataArchive(bundleRoot: string) {
  const configured = getDefaultAppdataPaths();
  const backupRoot = resolve(getBackupDir());
  const existing: BackupManifest["appdata"] = [];
  const stagingRoot = join(bundleRoot, "appdata");
  for (const entry of configured) {
    const sourcePath = resolve(entry.sourcePath);
    const info = await stat(sourcePath).catch(() => null);
    if (!info?.isDirectory() || isInsidePath(sourcePath, backupRoot)) continue;
    await mkdir(dirname(join(bundleRoot, entry.archivePath)), {
      recursive: true,
    });
    await copyBackupDirectory(sourcePath, join(bundleRoot, entry.archivePath), backupRoot);
    existing.push({ ...entry, sourcePath });
  }
  if (existing.length === 0) return [];
  await runCommand("tar", [
    "-czf",
    join(bundleRoot, APPDATA_ARCHIVE_FILENAME),
    "-C",
    bundleRoot,
    "appdata",
  ]);
  await rm(stagingRoot, { recursive: true, force: true });
  return existing;
}

// A custom appdata root can contain the backup share. Walk just the ancestors
// of that share so fs.cp never receives a destination inside its source.
async function copyBackupDirectory(source: string, destination: string, backupRoot: string) {
  const include = (path: string) => !(process.env.UPLOADS_DATA_PATH &&
    isInsidePath(path, resolve(process.env.UPLOADS_DATA_PATH, "correction-library-v1")) &&
    basename(path) === "temporary");
  if (!include(source)) return;
  if (isInsidePath(backupRoot, source)) {
    await mkdir(destination, { recursive: true });
    for (const child of await readdir(source)) {
      const path = join(source, child);
      if (path !== backupRoot) await copyBackupDirectory(path, join(destination, child), backupRoot);
    }
    return;
  }
  await copyBackupAppdata(source, destination, process.env.UPLOADS_DATA_PATH, include);
}

// Acquisition publishes immutable originals and previews and independently expires them.
// Copy that directory one entry at a time so an expired photo cannot abort its siblings.
export async function copyBackupAppdata(source: string, destination: string, uploadsRoot: string | undefined,
  include: (path: string) => boolean) {
  const photos = uploadsRoot ? resolve(uploadsRoot, "acquisition-v1") : null;
  let photoDestination: string | undefined;
  await cp(source, destination, {
    recursive: true, dereference: false,
    filter: (path, target) => {
      if (!include(path)) return false;
      if (path !== photos) return true;
      photoDestination = target;
      return false;
    },
  });
  if (!photos || !photoDestination) return;
  if (!(await lstat(photos)).isDirectory()) throw new Error("Private photo storage must be a directory.");
  await mkdir(photoDestination, { recursive: true });
  for (const name of await readdir(photos)) {
    if (name.endsWith(".part")) continue;
    const path = join(photos, name);
    try {
      await cp(path, join(photoDestination, name), { recursive: true, dereference: false, filter: include });
    } catch (error) {
      // A missing destination or an unrelated I/O error must still fail the backup.
      const cause = error as NodeJS.ErrnoException;
      if (cause.code !== "ENOENT" || cause.path !== path) throw error;
      try { await lstat(path); } catch (check) {
        if ((check as NodeJS.ErrnoException).code === "ENOENT") continue;
        throw check;
      }
      throw error;
    }
  }
}

type RestoreAppdataEntry = { sourcePath: string; targetPath: string };

async function validateArchiveMembers(
  archive: string,
  allowed: (name: string) => boolean,
) {
  const names = (await runCommand("tar", ["-tzf", archive])).stdout
    .trim()
    .split("\n");
  const seen = new Set<string>();
  for (const raw of names) {
    const name = raw.replace(/\/$/, "");
    if (
      !name ||
      /[\\\x00-\x1f]/.test(name) ||
      name.startsWith("/") ||
      name.split("/").some((part) => !part || part === "." || part === "..") ||
      !allowed(name) ||
      seen.has(name)
    ) {
      throw new Error(
        "Backup archive contains an unexpected or unsafe member.",
      );
    }
    seen.add(name);
  }
  const verbose = (await runCommand("tar", ["-tvzf", archive])).stdout
    .trim()
    .split("\n");
  if (verbose.some((line) => !["-", "d"].includes(line[0]))) {
    throw new Error(
      "Backup archives may contain only regular files and directories, not links or special files.",
    );
  }
}

export function resolveRestoreAppdataTarget(
  entry: { envName: string; archivePath: string },
  env: Record<string, string | undefined> = process.env,
) {
  const known = new Set([
    "UPLOADS_DATA_PATH",
    "IMPORTS_DATA_PATH",
    "EXPORTS_DATA_PATH",
    "SCRYFALL_CONTAINER_DATA_PATH",
  ]);
  if (
    (!known.has(entry.envName) &&
      !/^BACKUP_APPDATA_PATHS_[1-9]\d*$/.test(entry.envName)) ||
    !/^appdata\/(uploads|imports|exports|scryfall|custom-[1-9]\d*)$/.test(
      entry.archivePath,
    )
  ) {
    throw new Error("Unsupported appdata mapping in backup manifest.");
  }
  const configured =
    env[entry.envName] ||
    getDefaultAppdataPaths(env).find((item) => item.envName === entry.envName)
      ?.sourcePath;
  if (!configured)
    throw new Error(
      `Configure ${entry.envName} before restoring appdata; archive source paths are never restore targets.`,
    );
  return resolve(configured);
}

async function canonicalTarget(path: string): Promise<string> {
  const info = await lstat(path).catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (info) {
    if (!info.isDirectory() || info.isSymbolicLink())
      throw new Error(
        "Appdata target must be a directory, not a file or symbolic link.",
      );
    return realpath(path);
  }
  return join(await canonicalTarget(dirname(path)), basename(path));
}

async function prepareRestoreAppdata(
  extractDir: string,
  manifest: BackupManifest,
) {
  const roots = manifest.appdata.map((entry) => entry.archivePath);
  // Validate all mappings before extracting any inner payload or touching targets.
  const targets = manifest.appdata.map((entry) =>
    resolveRestoreAppdataTarget(entry),
  );
  await validateArchiveMembers(
    join(extractDir, APPDATA_ARCHIVE_FILENAME),
    (name) =>
      name === "appdata" ||
      roots.some((root) => name === root || name.startsWith(`${root}/`)),
  );
  await runCommand("tar", [
    "-xzf",
    join(extractDir, APPDATA_ARCHIVE_FILENAME),
    "-C",
    extractDir,
  ]);
  const plan: RestoreAppdataEntry[] = [];
  const canonicalBackupDir = await canonicalTarget(resolve(getBackupDir()));
  for (const [index, entry] of manifest.appdata.entries()) {
    const targetPath = await canonicalTarget(targets[index]);
    assertSafeRestoreTarget(targetPath);
    if (
      isInsidePath(targetPath, canonicalBackupDir) ||
      isInsidePath(canonicalBackupDir, targetPath)
    )
      throw new Error("Restore target overlaps the backup directory.");
    if (
      isInsidePath(extractDir, targetPath) ||
      isInsidePath(targetPath, extractDir)
    )
      throw new Error("Restore target overlaps the restore workspace.");
    if (
      plan.some(
        (other) =>
          isInsidePath(targetPath, other.targetPath) ||
          isInsidePath(other.targetPath, targetPath),
      )
    )
      throw new Error("Appdata restore targets must not overlap.");
    const sourcePath = join(extractDir, entry.archivePath);
    if (!(await lstat(sourcePath)).isDirectory())
      throw new Error("An appdata payload is missing or is not a directory.");
    plan.push({ sourcePath, targetPath });
  }
  return plan;
}

async function applyRestoreAppdata(plan: RestoreAppdataEntry[]) {
  for (const { sourcePath, targetPath } of plan) {
    await mkdir(targetPath, { recursive: true });
    for (const child of await readdir(targetPath)) {
      await rm(join(targetPath, child), { recursive: true, force: true });
    }
    await cp(sourcePath, targetPath, {
      recursive: true,
    });
  }
}

export function assertSafeRestoreTarget(targetPath: string) {
  targetPath = resolve(targetPath);
  const parsed = parse(targetPath);
  if (
    targetPath === parsed.root ||
    targetPath.length < parsed.root.length + 4 ||
    isInsidePath(process.cwd(), targetPath) ||
    isInsidePath(homedir(), targetPath)
  ) {
    throw new Error(
      `Refusing to restore appdata into unsafe path: ${targetPath}`,
    );
  }
  if (
    isInsidePath(resolve(getBackupDir()), targetPath) ||
    isInsidePath(targetPath, resolve(getBackupDir()))
  ) {
    throw new Error("Refusing to restore appdata into the backup directory.");
  }
}

function validateManifest(manifest: BackupManifest) {
  if (
    manifest.app !== "MTG Archives" ||
    manifest.backupVersion !== 1 ||
    manifest.database?.format !== "pg_dump_custom" ||
    manifest.database?.filename !== DB_DUMP_FILENAME ||
    manifest.included?.database !== true ||
    typeof manifest.included?.appdata !== "boolean" ||
    !Array.isArray(manifest.appdata) ||
    manifest.included.appdata !== manifest.appdata.length > 0
  ) {
    throw new Error(
      "Backup manifest is not compatible with this restore tool.",
    );
  }
}

async function getServerMajor(connection: PgConnection) {
  const result = await runCommand(
    "psql",
    [
      "--no-psqlrc",
      "--tuples-only",
      "--no-align",
      "--set",
      "ON_ERROR_STOP=1",
      "--command",
      "SHOW server_version_num",
    ],
    { env: buildPgEnv(connection) },
  );
  const major = Math.floor(Number(result.stdout.trim()) / 10000);
  if (!Number.isInteger(major) || major < 10)
    throw new Error("Cannot determine supported PostgreSQL server version.");
  return major;
}

async function assertMatchingDumpClient(connection: PgConnection) {
  const client = (await runCommand("pg_dump", ["--version"])).stdout;
  const major = Number(client.match(/PostgreSQL\) (\d+)/)?.[1]);
  if (major !== (await getServerMajor(connection)))
    throw new Error(
      "Backup requires pg_dump matching the PostgreSQL server major version. Update the backup image before creating an archive.",
    );
}

async function requireRestoreConfirmation(confirmation?: string) {
  if (confirmation === "RESTORE") return;
  if (process.env.BACKUP_RESTORE_CONFIRM === "RESTORE") return;
  const rl = createInterface({ input, output });
  try {
    const answer = await rl.question(
      "Type RESTORE to replace the current MTG Archives database: ",
    );
    if (answer !== "RESTORE") throw new Error("Restore confirmation failed.");
  } finally {
    rl.close();
  }
}

function quotePgIdentifier(value: string) {
  return `"${value.replace(/"/g, '""')}"`;
}

async function getGitSha() {
  const envSha = process.env.GIT_SHA || process.env.VERCEL_GIT_COMMIT_SHA;
  if (envSha) return envSha;
  try {
    const result = await runCommand("git", [
      "-c",
      `safe.directory=${process.cwd().replace(/\\/g, "/")}`,
      "rev-parse",
      "HEAD",
    ]);
    return result.stdout.trim() || null;
  } catch {
    return null;
  }
}

function timestampFromBackupFilename(filename: string) {
  const match = filename.match(
    /^mtg-archives-backup-(\d{8})-(\d{6})\.tar\.gz$/,
  );
  if (!match) return null;
  const [, date, time] = match;
  return `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(
    6,
    8,
  )}T${time.slice(0, 2)}:${time.slice(2, 4)}:${time.slice(4, 6)}Z`;
}

function uploadedBackupFilename(originalFilename: string) {
  const cleanName = basename(originalFilename.trim());
  if (
    cleanName.startsWith(BACKUP_PREFIX) &&
    cleanName.endsWith(BACKUP_SUFFIX)
  ) {
    return cleanName;
  }
  return `${BACKUP_PREFIX}${timestampForFilename()}-uploaded${BACKUP_SUFFIX}`;
}

function restoreReadme() {
  return `MTG Archives backup restore

This archive contains a PostgreSQL custom-format dump created with pg_dump -Fc.

Restore from the application container or a backup utility container:

  npm run backup:restore -- /path/to/mtg-archives-backup-YYYYMMDD-HHMMSS.tar.gz --force

The restore command requires typing RESTORE and replaces the configured target
database schema. Backups may include sensitive user, inventory, deck, import,
audit, and appdata records. Store them on persistent private storage.
Successful application restore clears saved website sessions and scanner pairing
codes and revokes restored scanner connections. Sign in again and explicitly pair
the helper. Scan history, originals, user passwords and Inventory are retained.
`;
}

async function runCommand(
  command: string,
  args: string[],
  options: { env?: NodeJS.ProcessEnv } = {},
): Promise<CommandResult> {
  return new Promise((resolveCommand, reject) => {
    const child = spawn(command, args, {
      env: options.env ?? process.env,
      stdio: ["ignore", "pipe", "pipe"],
      shell: false,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolveCommand({ stdout, stderr });
      else
        reject(new Error(`${command} exited with ${code}: ${stderr.trim()}`));
    });
  });
}

function isInsidePath(candidate: string, parent: string) {
  const resolvedCandidate = resolve(candidate);
  const resolvedParent = resolve(parent);
  return (
    resolvedCandidate === resolvedParent ||
    resolvedCandidate.startsWith(`${resolvedParent}${sep}`)
  );
}
