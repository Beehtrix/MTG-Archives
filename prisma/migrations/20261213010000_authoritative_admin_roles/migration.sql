BEGIN;

UPDATE "User" u SET role = 'ADMIN'
FROM "Player" p
WHERE p.id = u."playerId" AND p."isAdmin" AND u.role <> 'ADMIN';

-- ADMIN_USERNAME belongs to the installation. Snapshot eligible identities
-- before the first updated web replica resolves that setting under its lock.
CREATE TABLE "LegacyAdminRoleCandidate" (
  "userId" text PRIMARY KEY REFERENCES "User"(id) ON DELETE CASCADE ON UPDATE CASCADE,
  username text NOT NULL
);
INSERT INTO "LegacyAdminRoleCandidate" ("userId", username)
SELECT id, username FROM "User" WHERE role <> 'ADMIN';

COMMIT;
