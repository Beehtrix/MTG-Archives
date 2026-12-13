import assert from "node:assert/strict";
import test from "node:test";
import bcrypt from "bcryptjs";
import { bootstrapAdmin } from "../lib/admin-bootstrap";

function fixture(
  existing: object | null = null,
  usedNames: string[] = [],
  usedDisplays: string[] = [],
) {
  const writes: any[] = [];
  const reads: any[] = [];
  let locks = 0;
  let provisioned = false;
  const tx = {
    $queryRaw: async (sql: TemplateStringsArray) => {
      if (sql[0].includes("pg_advisory_xact_lock")) locks++;
      return [];
    },
    initialAdminProvisioning: {
      findUnique: async () => provisioned ? { id: 1 } : null,
      create: async () => { provisioned = true; return { id: 1 }; },
    },
    user: {
      findFirst: async (query: any) => {
        reads.push(query);
        return existing;
      },
      create: async (query: any) => {
        writes.push(query.data);
        return { id: "new-admin" };
      },
    },
    player: {
      findUnique: async ({ where }: any) =>
        usedNames.includes(where.name) ||
        usedDisplays.includes(where.displayName)
          ? { id: "taken" }
          : null,
    },
  };
  return {
    db: { $transaction: async (run: any) => run(tx) } as any,
    writes,
    reads,
    locks: () => locks,
  };
}

const options = {
  username: "Admin",
  password: "fixture-only-secret",
  displayName: "Administrator",
};

test("bootstrap creates a new admin and owner atomically with a hashed temporary password", async () => {
  const f = fixture();
  assert.deepEqual(await bootstrapAdmin(f.db, options), {
    created: true,
    userId: "new-admin",
  });
  assert.equal(f.locks(), 1);
  assert.equal(f.writes.length, 1);
  const created = f.writes[0];
  assert.equal(created.role, "ADMIN");
  assert.equal(created.forcePasswordChange, true);
  assert.equal(created.isActive, true);
  assert.equal(
    await bcrypt.compare(options.password, created.passwordHash),
    true,
  );
  assert.equal(created.player.create.name, "administrator");
  assert.equal(created.player.create.isAdmin, undefined);
});

test("bootstrap leaves every existing account field unchanged, including disabled or non-admin accounts", async () => {
  for (const role of ["ADMIN", "PLAYER"]) {
    for (const isActive of [false, true]) {
      const original = {
        id: "existing",
        role,
        isActive,
        forcePasswordChange: false,
        passwordHash: "operator-hash",
        displayName: "Custom",
        playerId: null,
      };
      const f = fixture(Object.freeze(original));
      assert.deepEqual(await bootstrapAdmin(f.db, options), {
        created: false,
      });
      assert.deepEqual(f.writes, []);
      assert.equal(original.passwordHash, "operator-hash");
      assert.equal(original.forcePasswordChange, false);
      assert.equal(f.reads[0].where, undefined);
      assert.deepEqual(await bootstrapAdmin(f.db, {...options, password: undefined}), {created: false});
      assert.equal(f.reads.length, 1);
    }
  }
});

test("bootstrap chooses an unused owner name without changing an existing owner", async () => {
  const f = fixture(
    null,
    ["administrator", "administrator-1"],
    ["Administrator"],
  );
  await bootstrapAdmin(f.db, options);
  assert.equal(f.writes[0].player.create.name, "administrator-2");
  assert.equal(f.writes[0].player.create.displayName, "Administrator (1)");
});

test("fresh provisioning requires an explicit private password and can be retried", async () => {
  const f = fixture();
  for (const password of [undefined, "", "  ", "admin123", "change-me", "CHANGE_ME"]) {
    await assert.rejects(bootstrapAdmin(f.db, {...options, password}), /Set SEED_ADMIN_PASSWORD/);
  }
  assert.equal(f.writes.length, 0);
  assert.equal((await bootstrapAdmin(f.db, options)).created, true);
  assert.equal((await bootstrapAdmin(f.db, {...options, username: "another", password: undefined})).created, false);
  assert.equal(f.writes.length, 1);
});
