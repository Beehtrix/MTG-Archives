import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { isAdminUser } from "../lib/auth-policy";

import bcrypt from "bcryptjs";
import { loadServerActions } from "./helpers/server-actions";

test("login checks one password for unknown, disabled and active accounts", async () => {
  const stored = await bcrypt.hash("fixture password", 4);
  const failures = { ok: false, reason: "Invalid username/email or password." };
  const hashes: string[] = [];
  for (const user of [null, { isActive: false, passwordHash: stored }, { isActive: true, passwordHash: stored }]) {
    const { login } = loadServerActions("lib/auth.ts", {
      "./prisma": { prisma: { user: { findFirst: async () => user } } },
      bcryptjs: {
        default: {
          compare: async (password: string, hash: string) => {
            hashes.push(hash);
            assert.equal(password, "submitted password");
            // Even a successful dummy comparison must never create a session.
            return !user?.isActive;
          },
        },
      },
    }) as unknown as Pick<typeof import("../lib/auth"), "login">;
    assert.deepEqual(await login("identifier", "submitted password"), failures);
  }
  assert.equal(hashes.length, 3);
  assert.equal(bcrypt.getRounds(hashes[0]), 12);
  assert.deepEqual(hashes, [hashes[0], hashes[0], stored]);
  assert.notEqual(hashes[0], stored);
});

const authSource = readFileSync("lib/auth.ts", "utf8");
const adminPageSource = readFileSync("app/admin/page.tsx", "utf8");

test("login treats username and email identifiers case-insensitively", () => {
  assert.match(
    authSource,
    /username:\s*\{\s*equals:\s*cleanIdentifier,\s*mode:\s*"insensitive"\s*\}/,
  );
  assert.match(
    authSource,
    /email:\s*\{\s*equals:\s*cleanIdentifier,\s*mode:\s*"insensitive"\s*\}/,
  );
});

test("shared admin policy preserves configured username casing, roles and Player administration", () => {
  const prior = process.env.ADMIN_USERNAME;
  process.env.ADMIN_USERNAME = "CaseAdmin";
  try {
    assert.equal(isAdminUser({ username: "caseADMIN", role: "PLAYER" }), true);
    assert.equal(isAdminUser({ username: "ordinary", role: "ADMIN" }), true);
    assert.equal(
      isAdminUser({ username: "ordinary", role: "PLAYER" }, { isAdmin: true }),
      true,
    );
    assert.equal(
      isAdminUser({ username: "ordinary", role: "PLAYER" }, { isAdmin: false }),
      false,
    );
    assert.equal(isAdminUser(null, null), false);
  } finally {
    if (prior === undefined) delete process.env.ADMIN_USERNAME;
    else process.env.ADMIN_USERNAME = prior;
  }
});

test("admin user management prevents case-only username duplicates", () => {
  assert.match(
    adminPageSource,
    /username:\s*\{\s*equals:\s*username,\s*mode:\s*"insensitive"/,
  );
  const update = readFileSync("lib/admin-account-update.ts", "utf8");
  assert.match(update, /id:\s*\{\s*not:\s*targetId\s*\}/);
  assert.match(
    adminPageSource,
    /A user with that username or email already exists\./,
  );
});
