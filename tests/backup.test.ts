import assert from "node:assert/strict";
import { unlinkSync } from "node:fs";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  copyBackupAppdata,
  getApplicationBackupDir,
  getBackupDir,
  applyRetention,
  reserveBackupWorkspace,
  getCompletedBackup,
  saveUploadedBackupArchive,
  getBackupPathForFilename,
  listBackups,
  getDefaultAppdataPaths,
  parseDatabaseUrl,
  restoreBackup,
  sanitizeManifest,
  timestampForFilename,
  resolveRestoreAppdataTarget,
  assertSafeRestoreTarget,
  buildRestoreSchemaPrelude,
  readManifestFromBackup,
  type BackupManifest,
} from "../lib/backup";
import { homedir } from "node:os";
import { resolve, parse } from "node:path";
import { randomBytes } from "node:crypto";
import { gzipSync } from "node:zlib";

function tarEntry(name: string, data: Buffer, type = "0") {
  const header = Buffer.alloc(512);
  header.write(name, 0, "utf8");
  header.write("0000644\0", 100, "ascii");
  header.write("0000000\0", 108, "ascii");
  header.write("0000000\0", 116, "ascii");
  header.write(`${data.length.toString(8).padStart(11, "0")}\0`, 124, "ascii");
  header.write("00000000000\0", 136, "ascii");
  header.write("        ", 148, "ascii");
  header.write(type, 156, "ascii");
  header.write("ustar\0", 257, "ascii");
  header.write("00", 263, "ascii");
  const checksum = header.reduce((sum, byte) => sum + byte, 0);
  header.write(`${checksum.toString(8).padStart(6, "0")}\0 `, 148, "ascii");
  const padding = Buffer.alloc((512 - (data.length % 512)) % 512);
  return Buffer.concat([header, data, padding]);
}

const manifestFixture = { app: "mtg-archives", createdAt: "2026-12-10T20:00:00.000Z" };

function completeBundle() {
  const manifest = { app: "MTG Archives", backupVersion: 1, createdAt: manifestFixture.createdAt,
    database: { name: "fixture", format: "pg_dump_custom", filename: "database.dump" },
    included: { database: true, appdata: false }, appdata: [] };
  return gzipSync(Buffer.concat([
    tarEntry("manifest.json", Buffer.from(JSON.stringify(manifest))),
    tarEntry("database.dump", randomBytes(256 * 1024)), Buffer.alloc(1024),
  ]));
}

test("simultaneous backup starts reserve distinct canonical names without touching an existing archive", async () => {
  const dir = await mkdtemp(join(tmpdir(), "backup-collision-"));
  try {
    const now = new Date("2026-12-12T00:00:00Z");
    const original = join(dir, "mtg-archives-backup-20261212-000000.tar.gz");
    await writeFile(original, "keep");
    const reservations = await Promise.all([reserveBackupWorkspace(dir, now), reserveBackupWorkspace(dir, now)]);
    assert.deepEqual(reservations.map(row => row.finalPath).sort(), [
      join(dir, "mtg-archives-backup-20261212-000001.tar.gz"), join(dir, "mtg-archives-backup-20261212-000002.tar.gz"),
    ]);
    assert.equal(await readFile(original, "utf8"), "keep");
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("partial archives stay out of listing, download, upload replacement and retention", async () => {
  const root = await mkdtemp(join(tmpdir(), "backup-publish-"));
  const env = { BACKUP_DIR: process.env.BACKUP_DIR, BACKUP_RETENTION_COUNT: process.env.BACKUP_RETENTION_COUNT, BACKUP_RETENTION_DAYS: process.env.BACKUP_RETENTION_DAYS };
  Object.assign(process.env, { BACKUP_DIR: root, BACKUP_RETENTION_COUNT: "2", BACKUP_RETENTION_DAYS: "0" });
  const name = (n: number) => `mtg-archives-backup-20261212-00000${n}.tar.gz`;
  try {
    const dir = join(root, "application");
    await mkdir(dir);
    const good = completeBundle(), truncated = good.subarray(0, Math.floor(good.length / 2));
    for (const i of [1, 2]) await writeFile(join(dir, name(i)), good);
    await writeFile(join(dir, name(3)), truncated);
    await writeFile(join(dir, name(4)), good.subarray(0, good.length - 1));
    assert.equal((await readManifestFromBackup(join(dir, name(3)))).app, "MTG Archives");
    assert.deepEqual((await listBackups(dir)).map(entry => entry.filename), [name(2), name(1)]);
    await assert.rejects(getCompletedBackup(name(3)), /Completed backup not found/);
    await assert.rejects(saveUploadedBackupArchive(truncated, name(2)));
    assert.deepEqual(await readFile(join(dir, name(2))), good);
    assert.deepEqual(await applyRetention(dir), []);
    // A damaged current archive cannot shadow a completed legacy copy.
    await writeFile(join(root, name(3)), good);
    assert.equal((await getCompletedBackup(name(3))).path, join(root, name(3)));
    // A file that changes after verification loses its proof even under the same name.
    await writeFile(join(dir, name(2)), truncated);
    assert.deepEqual((await listBackups(dir)).map(entry => entry.filename), [name(1)]);
    assert.ok(!(await readdir(dir)).some(entry => entry.startsWith(".upload-")));
  } finally {
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    await rm(root, { recursive: true, force: true });
  }
});

test("backup manifest is read from the archive head without decompressing the payload", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mtg-manifest-head-"));
  try {
    const archive = gzipSync(
      Buffer.concat([
        tarEntry("manifest.json", Buffer.from(JSON.stringify(manifestFixture))),
        tarEntry("database.dump", randomBytes(4 * 1024 * 1024)),
        Buffer.alloc(1024),
      ]),
    );
    // Cut the stream short: a full decompression would fail on this file.
    const path = join(dir, "mtg-archives-backup-20261210-200000.tar.gz");
    await writeFile(path, archive.subarray(0, Math.floor(archive.length / 2)));
    assert.deepEqual(await readManifestFromBackup(path), manifestFixture);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("backup manifest head reader skips leading pax metadata entries", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mtg-manifest-pax-"));
  try {
    const path = join(dir, "mtg-archives-backup-20261210-200001.tar.gz");
    await writeFile(
      path,
      gzipSync(
        Buffer.concat([
          tarEntry("./PaxHeaders/manifest.json", Buffer.from("20 mtime=1765396800\n"), "x"),
          tarEntry("./manifest.json", Buffer.from(JSON.stringify(manifestFixture))),
          Buffer.alloc(1024),
        ]),
      ),
    );
    assert.deepEqual(await readManifestFromBackup(path), manifestFixture);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("backup listing excludes files that are not gzip archives", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mtg-manifest-junk-"));
  try {
    const name = "mtg-archives-backup-20261210-200002.tar.gz";
    await writeFile(join(dir, name), "not a gzip archive");
    assert.deepEqual(await listBackups(dir), []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("restore provisions the app's trigram dependency after schema reset and safely quotes its namespace", () => {
  assert.ok(
    buildRestoreSchemaPrelude("public").endsWith(
    'DROP SCHEMA IF EXISTS "public" CASCADE; CREATE SCHEMA "public"; CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA "public";\n',
  ));
  assert.ok(
    buildRestoreSchemaPrelude('odd"schema').endsWith(
    'DROP SCHEMA IF EXISTS "odd""schema" CASCADE; CREATE SCHEMA "odd""schema"; CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA "odd""schema";\n',
  ));
});

test("restore appdata requires current configuration, never archive-provided source paths", () => {
  const entry = {
    envName: "UPLOADS_DATA_PATH",
    archivePath: "appdata/uploads",
    sourcePath: "/unrelated/original-machine",
  };
  assert.throws(() => resolveRestoreAppdataTarget(entry, {}), /Configure/);
  assert.equal(
    resolveRestoreAppdataTarget(entry, {
      UPLOADS_DATA_PATH: "test-restore/uploads",
    }),
    resolve("test-restore/uploads"),
  );
  assert.equal(
    resolveRestoreAppdataTarget(
      { envName: "BACKUP_APPDATA_PATHS_1", archivePath: "appdata/custom-1" },
      { BACKUP_APPDATA_PATHS: "test-restore/custom" },
    ),
    resolve("test-restore/custom"),
  );
  assert.throws(
    () =>
      resolveRestoreAppdataTarget(
        { envName: "HOME", archivePath: "appdata/uploads" },
        { HOME: "/danger" },
      ),
    /Unsupported/,
  );
  assert.throws(
    () =>
      resolveRestoreAppdataTarget(
        { envName: "UPLOADS_DATA_PATH", archivePath: "appdata/../../outside" },
        { UPLOADS_DATA_PATH: "test-restore/uploads" },
      ),
    /Unsupported/,
  );
});

test("restore appdata rejects filesystem/home/workspace roots and both directions of backup overlap", () => {
  const original = process.env.BACKUP_DIR;
  process.env.BACKUP_DIR = resolve("test-restore/backups");
  try {
    for (const path of [
      parse(process.cwd()).root,
      homedir(),
      process.cwd(),
      resolve("test-restore"),
      resolve("test-restore/backups"),
      resolve("test-restore/backups/child"),
    ])
      assert.throws(() => assertSafeRestoreTarget(path), /Refusing/);
    assert.doesNotThrow(() =>
      assertSafeRestoreTarget(resolve("test-restore/uploads")),
    );
  } finally {
    if (original === undefined) delete process.env.BACKUP_DIR;
    else process.env.BACKUP_DIR = original;
  }
});

test("restore stages all payloads before using one fail-fast database transaction", async () => {
  const source = await readFile("lib/backup.ts", "utf8");
  const restore = source.slice(
    source.indexOf("export async function restoreBackup("),
    source.indexOf("export async function readManifestFromBackup("),
  );
  assert.ok(
    restore.indexOf("prepareRestoreAppdata") <
      restore.indexOf("requireRestoreConfirmation"),
  );
  assert.match(restore, /--single-transaction/);
  assert.match(restore, /ON_ERROR_STOP=1/);
  assert.match(restore, /finally/);
  assert.match(restore, /buildRestoreSchemaPrelude\(schema\)/);
});

test("package exposes backup CLI scripts", async () => {
  const pkg = JSON.parse(await readFile("package.json", "utf8"));

  assert.equal(pkg.scripts["backup:create"], "tsx scripts/backup-create.ts");
  assert.equal(pkg.scripts["backup:list"], "tsx scripts/backup-list.ts");
  assert.equal(pkg.scripts["backup:restore"], "tsx scripts/backup-restore.ts");
});

test("backup directory is configurable with safe default", () => {
  assert.equal(getBackupDir({}), "/app/backups");
  assert.equal(getBackupDir({ BACKUP_DIR: "/backups" }), "/backups");
  assert.equal(
    getBackupDir({
      BACKUPS_DATA_PATH: "/mnt/user/appdata/mtg-archive/backups",
    }),
    "/mnt/user/appdata/mtg-archive/backups",
  );
});

test("new application archives use a child of the MTG Archives backup root", () => {
  assert.equal(
    getApplicationBackupDir({ BACKUP_DIR: "/app/backups" }),
    join("/app/backups", "application"),
  );
});

test("application backup listing keeps existing root archives available", async () => {
  const root = await mkdtemp(join(tmpdir(), "mtg-application-backups-"));
  const previous = process.env.BACKUP_DIR;
  process.env.BACKUP_DIR = root;
  try {
    const currentDir = join(root, "application");
    await mkdir(currentDir);
    const legacyName = "mtg-archives-backup-20260814-192158.tar.gz";
    const currentName = "mtg-archives-backup-20260926-120000.tar.gz";
    await writeFile(join(root, legacyName), completeBundle());
    await writeFile(join(currentDir, currentName), completeBundle());
    assert.equal(getBackupPathForFilename(legacyName), join(root, legacyName));
    assert.equal(
      getBackupPathForFilename(currentName),
      join(currentDir, currentName),
    );
    assert.deepEqual(
      (await listBackups()).map((entry) => entry.filename),
      [currentName, legacyName],
    );
  } finally {
    if (previous === undefined) delete process.env.BACKUP_DIR;
    else process.env.BACKUP_DIR = previous;
    await rm(root, { recursive: true, force: true });
  }
});

test("database URL parsing keeps credentials out of manifest-safe fields", () => {
  const parsed = parseDatabaseUrl(
    "postgresql://mtginventory:secret-password@postgres:5432/mtginventory?schema=public",
  );

  assert.equal(parsed.database, "mtginventory");
  assert.equal(parsed.host, "postgres");
  assert.equal(parsed.port, 5432);
  assert.equal(parsed.schema, "public");
});

test("manifest JSON does not include database passwords or DATABASE_URL", () => {
  const manifest: BackupManifest = {
    app: "MTG Archives",
    createdAt: "2026-06-18T12:00:00.000Z",
    backupVersion: 1,
    backupToolVersion: "1",
    appVersion: "git-sha",
    database: {
      type: "postgres",
      format: "pg_dump_custom",
      filename: "database.dump",
      name: "mtginventory",
      host: "postgres",
      port: 5432,
      schema: "public",
    },
    runtime: {
      hostname: "container",
      containerName: null,
      nodeEnv: "production",
    },
    included: {
      database: true,
      appdata: true,
    },
    appdata: [
      {
        envName: "UPLOADS_DATA_PATH",
        sourcePath: "/app/uploads",
        archivePath: "appdata/uploads",
      },
    ],
  };

  const json = sanitizeManifest(manifest);

  assert.doesNotMatch(json, /secret-password/);
  assert.doesNotMatch(json, /DATABASE_URL/);
  assert.doesNotMatch(json, /postgresql:\/\//);
});

test("appdata defaults include persistent app directories but not backups", () => {
  const paths = getDefaultAppdataPaths({
    UPLOADS_DATA_PATH: "/app/uploads",
    IMPORTS_DATA_PATH: "/app/imports",
    EXPORTS_DATA_PATH: "/app/exports",
    BACKUP_DIR: "/app/backups",
    SCRYFALL_CONTAINER_DATA_PATH: "/app/data/scryfall",
  });

  assert.deepEqual(
    paths.map((entry) => entry.archivePath),
    [
      "appdata/uploads",
      "appdata/imports",
      "appdata/exports",
      "appdata/scryfall",
    ],
  );
  assert.equal(
    paths.some((entry) => entry.sourcePath.includes("backups")),
    false,
  );
});

test("timestamped backup names use UTC compact format", () => {
  assert.equal(
    timestampForFilename(new Date("2026-06-18T12:34:56.000Z")),
    "20260618-123456",
  );
});

test("restore rejects missing backup files before destructive work", async () => {
  await assert.rejects(
    () => restoreBackup("does-not-exist.tar.gz", { force: true }),
    /ENOENT|no such file|cannot find/i,
  );
});

test("restore CLI requires explicit --force", async () => {
  const source = await readFile("scripts/backup-restore.ts", "utf8");

  assert.match(source, /--force/);
  assert.match(source, /restoreBackup\(backupPath, \{ force \}\)/);
});

test("backup filename resolution rejects traversal and non-backup names", () => {
  assert.equal(
    getBackupPathForFilename(
      "mtg-archives-backup-20260618-120000.tar.gz",
      "/app/backups",
    ),
    join("/app/backups", "mtg-archives-backup-20260618-120000.tar.gz"),
  );

  assert.throws(
    () =>
      getBackupPathForFilename("../mtg-archives-backup-20260618-120000.tar.gz"),
    /Invalid backup filename/,
  );
  assert.throws(
    () => getBackupPathForFilename("not-a-backup.tar.gz"),
    /Invalid backup filename/,
  );
});

test("Docker image installs PostgreSQL client tools and copies backup scripts", async () => {
  const dockerfile = await readFile("Dockerfile", "utf8");

  assert.match(dockerfile, /apk add --no-cache postgresql16-client/);
  assert.match(dockerfile, /\/app\/scripts \.\/scripts/);
});

test("Compose and docs include backup run instructions", async () => {
  const compose = await readFile("docker-compose.yml", "utf8");
  const unraidFlatCompose = await readFile(
    "docker-compose.unraid.flat.yml",
    "utf8",
  );
  const readme = await readFile("README.md", "utf8");
  const flatBackupBlock = unraidFlatCompose.slice(
    unraidFlatCompose.indexOf("  backup:"),
  );

  assert.match(compose, /backup:/);
  assert.match(compose, /npm run backup:create/);
  assert.match(compose, /tail -f \/dev\/null/);
  assert.match(flatBackupBlock, /tail -f \/dev\/null/);
  assert.doesNotMatch(flatBackupBlock, /profiles:/);
  assert.match(readme, /docker compose run --rm web npm run backup:create/);
  assert.match(readme, /docker compose exec backup npm run backup:create/);
});

test("admin backup page is admin-mode protected and exposes create UI", async () => {
  const page = await readFile("app/admin/backups/page.tsx", "utf8");

  assert.match(page, /requireAdminMode/);
  const form = await readFile("app/admin/backups/CreateBackupForm.tsx", "utf8");
  assert.match(page, /<CreateBackupForm action=\{createBackupAction\}/);
  assert.match(form, /Create Backup/);
  assert.match(form, /role="alert"/);
  assert.match(page, /Upload Backup/);
  assert.match(page, /Restore Backup/);
  assert.match(page, /Delete Backup/);
  assert.match(page, /confirmFilename/);
  assert.match(page, /RESTORE/);
  assert.match(page, /DELETE/);
});

test("admin backup upload route requires admin mode and validates archives", async () => {
  const route = await readFile("app/api/admin/backups/upload/route.ts", "utf8");
  const middleware = await readFile("middleware.ts", "utf8");

  assert.match(route, /isAdminModeEnabled/);
  assert.match(route, /saveUploadedBackupArchive/);
  assert.match(route, /\.tar\.gz/);
  assert.match(middleware, /"\/api\/admin"/);
});

test("Next config allows large GUI backup uploads", async () => {
  const config = await readFile("next.config.ts", "utf8");

  assert.match(config, /middlewareClientMaxBodySize/);
  assert.match(config, /1gb/);
});

test("admin backup download route requires admin mode and streams archives", async () => {
  const route = await readFile(
    "app/api/admin/backups/download/[filename]/route.ts",
    "utf8",
  );
  const page = await readFile("app/admin/backups/page.tsx", "utf8");

  assert.match(route, /isAdminModeEnabled/);
  assert.match(route, /getCompletedBackup/);
  assert.match(route, /Content-Disposition/);
  assert.match(route, /createReadStream/);
  assert.match(page, /Download/);
  assert.match(page, /encodeURIComponent/);
});

test("backup deletion uses the shared filename guard", async () => {
  const source = await readFile("lib/backup.ts", "utf8");
  const page = await readFile("app/admin/backups/page.tsx", "utf8");

  assert.match(source, /deleteBackupByFilename/);
  assert.match(source, /getBackupPathForFilename\(filename, backupDir\)/);
  assert.match(source, /await getCompletedBackup\(filename\)/);
  assert.match(source, /Refusing to delete a backup outside BACKUP_DIR/);
  assert.match(page, /deleteBackupAction/);
  assert.match(page, /deleteBackupByFilename/);
});

test("a scan photo can expire after enumeration without losing the other backup entries", async t => {
  const root = await mkdtemp(join(tmpdir(), "mtg-live-scan-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, "appdata"), uploads = join(source, "uploads");
  const photos = join(uploads, "acquisition-v1"), dest = join(root, "staged");
  await mkdir(photos, { recursive: true });
  const expired = join(photos, "expired.original");
  await Promise.all([
    writeFile(expired, "old scan"), writeFile(join(photos, "live.preview.jpg"), "complete photo"),
    writeFile(join(photos, "writing.part"), "partial"), writeFile(join(uploads, "notes.part"), "ordinary user data"),
  ]);
  let expiredDuringCopy = false;
  await copyBackupAppdata(source, dest, uploads, path => {
    if (path === expired) {
      unlinkSync(path);
      expiredDuringCopy = true;
    }
    return true;
  });
  assert.equal(expiredDuringCopy, true);
  const stagedPhotos = join(dest, "uploads", "acquisition-v1");
  assert.deepEqual(await readdir(stagedPhotos), ["live.preview.jpg"]);
  assert.equal(await readFile(join(stagedPhotos, "live.preview.jpg"), "utf8"), "complete photo");
  assert.equal(await readFile(join(dest, "uploads", "notes.part"), "utf8"), "ordinary user data");
});

test("a backup still fails on destination errors or missing files outside live scan storage", async t => {
  const root = await mkdtemp(join(tmpdir(), "mtg-live-scan-errors-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const uploads = join(root, "uploads"), photos = join(uploads, "acquisition-v1"), dest = join(root, "staged");
  await mkdir(photos, { recursive: true });
  await writeFile(join(photos, "scan.original"), "preserve");
  await mkdir(join(dest, "acquisition-v1", "scan.original"), { recursive: true });
  await assert.rejects(copyBackupAppdata(uploads, dest, uploads, () => true));
  assert.equal(await readFile(join(photos, "scan.original"), "utf8"), "preserve");
  const durable = join(uploads, "ledger.csv");
  await writeFile(durable, "durable");
  await assert.rejects(copyBackupAppdata(uploads, join(root, "retry"), uploads, path => {
    if (path === durable) unlinkSync(path);
    return true;
  }), { code: "ENOENT" });
});
