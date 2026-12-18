import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { ensureOwnerForUser, updateAdminAccount } from "../lib/admin-account-update";
import { createAdminAccount } from "../lib/admin-account-create";
import { normalizePublicDisplayName } from "../lib/account-names";
import { loadServerActions } from "./helpers/server-actions";

type FakeUser = {
  id: string;
  username: string;
  email: string | null;
  role: string;
  isActive: boolean;
  forcePasswordChange: boolean;
  playerId: string | null;
};

type FakePlayer = { id: string; name?: string; displayName: string };

function matchesUser(user: FakeUser, where: any): boolean {
  if (!where) return true;
  for (const [key, value] of Object.entries(where)) {
    if (key === "OR") {
      if (!(value as any[]).some((clause) => matchesUser(user, clause))) return false;
      continue;
    }
    if (key === "id") {
      if (value && typeof value === "object" && "not" in value) {
        if (user.id === (value as any).not) return false;
        continue;
      }
      if (user.id !== value) return false;
      continue;
    }
    if (key === "username" || key === "email") {
      const field = user[key];
      const expected =
        value && typeof value === "object" && "equals" in value
          ? String((value as any).equals).toLowerCase()
          : String(value).toLowerCase();
      if (!field || field.toLowerCase() !== expected) return false;
      continue;
    }
    if ((user as any)[key] !== value) return false;
  }
  return true;
}

function matchesPlayer(player: FakePlayer, where: any): boolean {
  if (!where) return true;
  for (const [key, value] of Object.entries(where)) {
    if (key === "id") {
      if (value && typeof value === "object" && "not" in value) {
        if (player.id === (value as any).not) return false;
        continue;
      }
      if (player.id !== value) return false;
      continue;
    }
    if (key === "displayName" || key === "name") {
      const field = (player as any)[key];
      const expected =
        value && typeof value === "object" && "equals" in value
          ? String((value as any).equals)
          : String(value);
      if (field !== expected) return false;
      continue;
    }
    if ((player as any)[key] !== value) return false;
  }
  return true;
}

const actor: FakeUser = {
  id: "actor",
  username: "admin",
  email: "admin@example.com",
  role: "ADMIN",
  isActive: true,
  forcePasswordChange: false,
  playerId: "p-admin",
};

const target: FakeUser = {
  id: "target",
  username: "alice",
  email: null,
  role: "PLAYER",
  isActive: true,
  forcePasswordChange: false,
  playerId: "p-target",
};

function fixture(options: {
  users?: FakeUser[];
  players?: FakePlayer[];
  failPlayerUpdate?: boolean;
} = {}) {
  const users = [actor, target, ...(options.users ?? [])];
  const players: FakePlayer[] = options.players ?? [
    { id: "p-admin", name: "admin", displayName: "Admin" },
    { id: "p-target", name: "alice", displayName: "Alice" },
  ];
  const writes: Array<{ table: string; data?: any }> = [];
  const tx = {
    $queryRaw: async () => [{ pg_advisory_xact_lock: "" }],
    user: {
      findUnique: async ({ where }: any) =>
        users.find((user) => user.id === where.id) ?? null,
      findFirst: async ({ where }: any) =>
        users.find((user) => matchesUser(user, where)) ?? null,
      update: async ({ where, data }: any) => {
        writes.push({ table: "user-update", data });
        return { id: where.id, ...data };
      },
    },
    player: {
      findUnique: async ({ where }: any) => {
        if (where.name !== undefined)
          return players.find((player) => player.name === where.name) ?? null;
        if (where.displayName !== undefined)
          return (
            players.find((player) => player.displayName === where.displayName) ??
            null
          );
        return null;
      },
      findFirst: async ({ where }: any) =>
        players.find((player) => matchesPlayer(player, where)) ?? null,
      create: async ({ data }: any) => {
        writes.push({ table: "player-create", data });
        const player = { id: "p-new", ...data };
        players.push(player);
        return player;
      },
      update: async ({ where, data }: any) => {
        if (options.failPlayerUpdate)
          throw Object.assign(
            new Error("Unique constraint failed on the fields: (`displayName`)"),
            { code: "P2002" },
          );
        writes.push({ table: "player-update", data });
        return { id: where.id, ...data };
      },
    },
  };
  const db: any = {
    $transaction: async (run: (client: any) => Promise<unknown>) => run(tx),
  };
  return { db, writes };
}

const baseEdit = {
  username: "alice",
  displayName: "Alice",
  email: null as string | null,
  role: "PLAYER" as any,
  isActive: true,
  forcePasswordChange: false,
};

async function editResult(
  db: any,
  edit: typeof baseEdit,
): Promise<{ result: string; threw: unknown }> {
  try {
    return { result: await updateAdminAccount(db, "actor", "target", edit), threw: null };
  } catch (error) {
    return { result: `THREW ${(error as any).code ?? ""}: ${(error as Error).message}`, threw: error };
  }
}

test("editing an account onto another owner's display name returns a validation error and saves nothing", async () => {
  const { db, writes } = fixture({
    users: [{ ...target, id: "bob", username: "bob", playerId: "p-bob" }],
    players: [
      { id: "p-admin", name: "admin", displayName: "Admin" },
      { id: "p-target", name: "alice", displayName: "Alice" },
      { id: "p-bob", name: "bob", displayName: "Taken" },
    ],
    failPlayerUpdate: true,
  });
  const { result } = await editResult(db, { ...baseEdit, displayName: "Taken" });
  assert.equal(
    result,
    "An owner with that display name already exists. Choose a different display name.",
  );
  assert.equal(writes.length, 0);
});

test("a display name of only spaces falls back to the trimmed username", async () => {
  const { db, writes } = fixture();
  const { result } = await editResult(db, { ...baseEdit, displayName: "   " });
  assert.equal(result, "");
  const playerWrite = writes.find((write) => write.table === "player-update");
  assert.equal(playerWrite?.data?.displayName, "alice");
});

test("a username cannot match another account's email", async () => {
  const { db, writes } = fixture({
    users: [
      {
        ...target,
        id: "bob",
        username: "bob",
        email: "alice@example.com",
        playerId: "p-bob",
      },
    ],
  });
  const { result } = await editResult(db, {
    ...baseEdit,
    username: "alice@example.com",
  });
  assert.equal(
    result,
    "That username matches another account's email. Choose a different username.",
  );
  assert.equal(writes.length, 0);
});

test("an email cannot match another account's username", async () => {
  const { db, writes } = fixture({
    users: [
      {
        ...target,
        id: "bob",
        username: "bob@example.com",
        email: null,
        playerId: "p-bob",
      },
    ],
  });
  const { result } = await editResult(db, {
    ...baseEdit,
    email: "bob@example.com",
  });
  assert.equal(
    result,
    "That email matches another account's username. Choose a different email.",
  );
  assert.equal(writes.length, 0);
});

test("display names and usernames are length-limited", async () => {
  const first = fixture();
  const longDisplay = await editResult(first.db, {
    ...baseEdit,
    displayName: "x".repeat(81),
  });
  assert.equal(longDisplay.result, "Display names must be 80 characters or fewer.");
  assert.equal(first.writes.length, 0);

  const second = fixture();
  const longUsername = await editResult(second.db, {
    ...baseEdit,
    username: "u".repeat(81),
  });
  assert.equal(longUsername.result, "Usernames must be 80 characters or fewer.");
  assert.equal(second.writes.length, 0);
});

test("creating an owner with an existing display name gives a friendly error instead of P2002", async () => {
  const players: FakePlayer[] = [
    { id: "p-admin", name: "admin", displayName: "Admin" },
    { id: "p-taken", name: "taken", displayName: "Taken" },
  ];
  const writes: string[] = [];
  const db: any = {
    player: {
      findUnique: async ({ where }: any) => {
        if (where.name !== undefined)
          return players.find((player) => player.name === where.name) ?? null;
        if (where.displayName !== undefined)
          return (
            players.find((player) => player.displayName === where.displayName) ??
            null
          );
        return null;
      },
      create: async ({ data }: any) => {
        writes.push(data.displayName);
        throw Object.assign(
          new Error("Unique constraint failed on the fields: (`displayName`)"),
          { code: "P2002" },
        );
      },
    },
  };
  await assert.rejects(
    () => ensureOwnerForUser(db, "Taken"),
    (error: any) => {
      assert.notEqual(error?.code, "P2002");
      assert.match(error.message, /display name already exists/i);
      return true;
    },
  );
  assert.equal(writes.length, 0);
});

test("login prefers an exact account username over another account's email", async () => {
  const usernameUser = {
    id: "u-username",
    username: "alice",
    email: null,
    isActive: true,
    passwordHash: "hash-username",
    forcePasswordChange: false,
  };
  const emailUser = {
    id: "u-email",
    username: "bob",
    email: "alice",
    isActive: true,
    passwordHash: "hash-email",
    forcePasswordChange: true,
  };
  const updated: string[] = [];
  const tx = {
    user: {
      updateMany: async ({ where }: any) => {
        updated.push(where.id);
        return { count: 1 };
      },
    },
    authSession: {
      deleteMany: async () => ({ count: 0 }),
      create: async () => ({}),
    },
  };
  const queries: any[] = [];
  const { login } = loadServerActions("lib/auth.ts", {
    "./prisma": {
      prisma: {
        user: {
          findFirst: async ({ where }: any) => {
            queries.push(where);
            if (where.OR) return emailUser;
            if (where.username) return usernameUser;
            if (where.email) return emailUser;
            return null;
          },
        },
        $transaction: async (run: (client: any) => Promise<unknown>) => run(tx),
      },
    },
    bcryptjs: { default: { compare: async () => true } },
    "next/headers": {
      cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }),
    },
  }) as unknown as { login: (identifier: string, password: string) => Promise<any> };
  const result = await login("alice", "password");
  assert.deepEqual(result, { ok: true, forcePasswordChange: false });
  assert.deepEqual(updated, ["u-username"]);
  assert.equal(queries.length > 0, true);
});

const settingsPage = readFileSync("app/settings/page.tsx", "utf8");
const adminPage = readFileSync("app/admin/page.tsx", "utf8");
const updateLib = readFileSync("lib/admin-account-update.ts", "utf8");

test("an untouched public display name stays unset in Collection settings", () => {
  assert.match(settingsPage, /defaultValue=\{user\.publicDisplayName \?\? ""\}/);
  assert.doesNotMatch(settingsPage, /defaultValue=\{user\.publicDisplayName \?\? user\.displayName\}/);
  assert.match(settingsPage, /normalizePublicDisplayName/);
  assert.match(settingsPage, /AccountValidationError/);
  assert.equal(normalizePublicDisplayName("   "), null);
  assert.equal(normalizePublicDisplayName("  Ada  "), "Ada");
  assert.throws(
    () => normalizePublicDisplayName("x".repeat(81)),
    /Public display names must be 80 characters or fewer\./,
  );
});

test("admin user edits and creates normalize names and check cross-field collisions", () => {
  assert.doesNotMatch(adminPage, /displayName: String\(fd\.get\("displayName"\) \|\| fd\.get\("username"\) \|\| ""\)\.trim\(\)/);
  assert.match(adminPage, /normalizeDisplayName/);
  assert.match(updateLib, /email: \{ equals: username, mode: "insensitive" \}/);
  assert.match(updateLib, /username: \{ equals: email, mode: "insensitive" \}/);
});


function createFixture(users: FakeUser[] = [], options: { failCreateCode?: string } = {}) {
  const writes: Array<{ table: string; data: any }> = [];
  const players: FakePlayer[] = [];
  const tx = {
    $queryRaw: async () => [{ pg_advisory_xact_lock: "" }],
    user: {
      findFirst: async ({ where }: any) =>
        users.find((user) => matchesUser(user, where)) ?? null,
      create: async ({ data }: any) => {
        if (options.failCreateCode)
          throw Object.assign(
            new Error("Unique constraint failed on the fields: (`username`)"),
            { code: options.failCreateCode },
          );
        writes.push({ table: "user-create", data });
        return data;
      },
    },
    player: {
      findUnique: async ({ where }: any) => {
        if (where.name !== undefined)
          return players.find((player) => player.name === where.name) ?? null;
        if (where.displayName !== undefined)
          return (
            players.find((player) => player.displayName === where.displayName) ??
            null
          );
        return null;
      },
      create: async ({ data }: any) => {
        const player = { id: "p-created", ...data };
        players.push(player);
        writes.push({ table: "player-create", data });
        return player;
      },
    },
  };
  const db: any = {
    $transaction: async (run: (client: any) => Promise<unknown>) => run(tx),
  };
  return { db, writes, players };
}

const baseCreate = {
  username: "alice",
  email: " Alice@Example.com ",
  displayName: " Alice ",
  password: "secret123",
  confirmPassword: "secret123",
  role: "PLAYER",
  forcePasswordChange: true,
  isActive: true,
};

async function createResult(
  db: any,
  input: typeof baseCreate,
  hashes: string[] = [],
): Promise<{ result: string; threw: unknown }> {
  try {
    return {
      result: await createAdminAccount(db, input, async (password) => {
        hashes.push(password);
        return "hash-value";
      }),
      threw: null,
    };
  } catch (error) {
    return { result: `THREW: ${(error as Error).message}`, threw: error };
  }
}

test("creating a user returns validation failures for long names instead of throwing", async () => {
  for (const [field, message] of [
    ["username", "Usernames must be 80 characters or fewer."],
    ["displayName", "Display names must be 80 characters or fewer."],
  ] as const) {
    const { db, writes } = createFixture();
    const hashes: string[] = [];
    const { result, threw } = await createResult(
      db,
      { ...baseCreate, [field]: "x".repeat(81) },
      hashes,
    );
    assert.equal(threw, null);
    assert.equal(result, message);
    assert.equal(hashes.length, 0);
    assert.equal(writes.length, 0);
  }
});

test("creating a user returns password mismatch and duplicate errors through form state", async () => {
  const first = createFixture();
  const mismatch = await createResult(first.db, {
    ...baseCreate,
    confirmPassword: "different123",
  });
  assert.equal(mismatch.threw, null);
  assert.equal(mismatch.result, "Temporary passwords must match.");
  assert.equal(first.writes.length, 0);

  const existing: FakeUser = {
    id: "u-existing",
    username: "alice",
    email: null,
    role: "PLAYER",
    isActive: true,
    forcePasswordChange: false,
    playerId: null,
  };
  const second = createFixture([existing]);
  const duplicate = await createResult(second.db, baseCreate);
  assert.equal(duplicate.threw, null);
  assert.equal(
    duplicate.result,
    "A user with that username or email already exists.",
  );
  assert.equal(second.writes.length, 0);
});

test("creating a user normalizes names and converts P2002 into a friendly form error", async () => {
  const first = createFixture();
  const created = await createResult(first.db, baseCreate);
  assert.equal(created.threw, null);
  assert.equal(created.result, "");
  const userWrite = first.writes.find((write) => write.table === "user-create");
  assert.equal(userWrite?.data?.username, "alice");
  assert.equal(userWrite?.data?.email, "alice@example.com");
  assert.equal(userWrite?.data?.displayName, "Alice");
  assert.equal(userWrite?.data?.passwordHash, "hash-value");
  assert.equal(userWrite?.data?.forcePasswordChange, true);
  assert.equal(userWrite?.data?.isActive, true);
  assert.equal(
    first.writes.find((write) => write.table === "player-create")?.data?.displayName,
    "Alice",
  );

  const second = createFixture([], { failCreateCode: "P2002" });
  const conflict = await createResult(second.db, baseCreate);
  assert.equal(conflict.threw, null);
  assert.equal(
    conflict.result,
    "A user with that username, email or display name already exists.",
  );

  const third = createFixture();
  third.players.push({ id: "p-taken", name: "taken", displayName: "Taken" });
  const ownerTaken = await createResult(third.db, {
    ...baseCreate,
    username: "carol",
    displayName: "Taken",
  });
  assert.equal(ownerTaken.threw, null);
  assert.equal(
    ownerTaken.result,
    "An owner with that display name already exists. Choose a different display name.",
  );
  assert.equal(
    third.writes.some((write) => write.table === "user-create"),
    false,
  );
});
