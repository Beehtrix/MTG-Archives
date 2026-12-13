import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import { PrismaClient } from "@prisma/client";
import { bootstrapAdmin } from "../lib/admin-bootstrap";

async function main() {
  const url = new URL(process.env.DATABASE_URL || "http://invalid");
  if (process.env.MTG_LOCAL_PILOT_TEST !== "1" || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
    || url.pathname !== "/admin_bootstrap_verify")
    throw new Error("Use the isolated local admin_bootstrap_verify database.");
  const db = new PrismaClient();
  try {
    assert.equal(await db.user.count(), 0);
    assert.equal(await db.player.count(), 0);
    assert.equal(await db.initialAdminProvisioning.count(), 0);
    const options = { username: "fixture-" + randomUUID(), displayName: "Bootstrap fixture", password: randomUUID() };
    await assert.rejects(bootstrapAdmin(db, {...options, password: undefined}), /Set SEED_ADMIN_PASSWORD/);
    assert.equal(await db.initialAdminProvisioning.count(), 0);
    const results = await Promise.all([
      bootstrapAdmin(db, options),
      bootstrapAdmin(db, { ...options, username: options.username.toUpperCase() }),
    ]);
    assert.equal(results.filter(r => r.created).length, 1);
    const user = await db.user.findFirstOrThrow({include: {player: true}});
    assert.equal(await db.user.count(), 1);
    assert.equal(await db.player.count(), 1);
    assert.equal(await db.initialAdminProvisioning.count(), 1);
    assert.equal(user.player?.isAdmin, false);
    assert.equal(user.role, "ADMIN");
    assert.equal(user.forcePasswordChange, true);
    assert.ok(await bcrypt.compare(options.password, user.passwordHash));

    const renamed = await db.user.update({where: {id: user.id}, data: {username: "renamed-" + randomUUID()},
      include: {player: true}});
    assert.equal((await bootstrapAdmin(db, {...options, password: undefined})).created, false);
    assert.deepEqual(await db.user.findMany({include: {player: true}}), [renamed]);
    await db.user.delete({where: {id: user.id}});
    assert.equal((await bootstrapAdmin(db, options)).created, false);
    assert.equal(await db.user.count(), 0);
    assert.equal(await db.player.count(), 1);
    assert.equal(await db.initialAdminProvisioning.count(), 1);
    console.log("Fresh password retry, concurrent provisioning, rename, deletion and restart passed.");
  } finally {
    await db.$disconnect();
  }
}

main().catch(() => {
  console.error("Bootstrap verification failed. Inspect the isolated fixture locally.");
  process.exitCode = 1;
});
