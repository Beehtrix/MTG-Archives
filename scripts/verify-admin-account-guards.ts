import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { PrismaClient, UserRole } from "@prisma/client";
import { updateAdminAccount } from "../lib/admin-account-update";

async function main() {
  const database = new URL(process.env.DATABASE_URL ?? "").pathname;
  assert.ok(process.env.MTG_LOCAL_PILOT_TEST === "1" && ["/import_integrity", "/admin_account_1154"].includes(database));
  const db = new PrismaClient();
  const ids = [randomUUID(), randomUUID()];
  try {
    assert.equal(await db.user.count(), 0, "Use an empty fixture for last-administrator checks");
    const edit = (id: string) => ({
      username: id, displayName: id, email: null, role: UserRole.ADMIN as UserRole,
      isActive: true, forcePasswordChange: false,
    });
    for (const id of ids) {
      await db.player.create({ data: { id, name: id, displayName: id } });
      await db.user.create({ data: { ...edit(id), id, playerId: id, passwordHash: "fixture-only",
        authSessions: { create: { tokenHash: randomUUID(), credentialHash: "fixture-only", expiresAt: new Date(Date.now() + 60000) } },
      } });
    }
    assert.match(await updateAdminAccount(db, ids[0], ids[0], { ...edit(ids[0]), isActive: false }), /your own account/);
    assert.equal(await db.authSession.count(), 2);
    const results = await Promise.all(ids.map(id => updateAdminAccount(db, id, id, { ...edit(id), role: UserRole.PLAYER })));
    assert.equal(results.filter(result => result === "").length, 1);
    assert.equal(results.filter(result => result.includes("one active administrator")).length, 1);
    const keeper = await db.user.findFirstOrThrow({ where: { role: UserRole.ADMIN, isActive: true } });
    const other = ids.find(id => id !== keeper.id)!;
    assert.equal(await db.authSession.count({ where: { userId: keeper.id } }), 1);
    assert.equal(await db.authSession.count({ where: { userId: other } }), 0);
    assert.equal(await updateAdminAccount(db, keeper.id, other, { ...edit(other), role: UserRole.PLAYER, isActive: false }), "");
    assert.equal((await db.player.findUniqueOrThrow({ where: { id: other } })).active, false);
    console.log("PASS self-deactivation preserved both sessions; concurrent demotions preserved one active administrator and its login; an authorized account edit updated both user and owner.");
  } finally {
    await db.user.deleteMany({ where: { id: { in: ids } } });
    await db.player.deleteMany({ where: { id: { in: ids } } });
    await db.$disconnect();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
