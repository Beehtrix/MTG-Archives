import bcrypt from "bcryptjs";
import { PrismaClient, UserRole } from "@prisma/client";

export type BootstrapAdminOptions = {
  username: string;
  password?: string;
  displayName: string;
};

export class MissingBootstrapPassword extends Error {}

/** Startup is provisioning, never password recovery or account administration. */
export async function bootstrapAdmin(
  db: Pick<PrismaClient, "$transaction">,
  options: BootstrapAdminOptions,
) {
  return db.$transaction(async (tx) => {
    // All web replicas share the same first-install decision.
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(734021, 1)::text`;
    const legacy = await tx.$queryRaw<{ userId: string; username: string }[]>`DELETE FROM "LegacyAdminRoleCandidate" RETURNING "userId", username`;
    const configuredName = options.username.toLowerCase();
    const promoted = legacy.filter(row => row.username.toLowerCase() === configuredName);
    if (promoted.length) {
      await tx.user.updateMany({ where: { id: { in: promoted.map(row => row.userId) } }, data: { role: UserRole.ADMIN } });
    }
    if (await tx.initialAdminProvisioning.findUnique({ where: { id: 1 } }))
      return { created: false as const };
    // Also preserve an account restored or created after migrations ran.
    const existing = await tx.user.findFirst({ select: { id: true } });
    if (existing) {
      await tx.initialAdminProvisioning.create({ data: { id: 1 } });
      return { created: false as const };
    }

    const password = options.password;
    if (!password?.trim() || /^(admin123|change[-_]me)$/i.test(password.trim()))
      throw new MissingBootstrapPassword("Set SEED_ADMIN_PASSWORD to a private temporary password for this fresh installation.");

    const base =
      options.displayName
        .toLowerCase()
        .trim()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "") || "admin";
    let name = base;
    let suffix = 1;
    while (await tx.player.findUnique({ where: { name } })) {
      name = `${base}-${suffix++}`;
    }
    let ownerDisplayName = options.displayName;
    suffix = 1;
    while (
      await tx.player.findUnique({ where: { displayName: ownerDisplayName } })
    ) {
      ownerDisplayName = `${options.displayName} (${suffix++})`;
    }
    const user = await tx.user.create({
      data: {
        username: options.username,
        passwordHash: await bcrypt.hash(password, 10),
        role: UserRole.ADMIN,
        displayName: options.displayName,
        isActive: true,
        forcePasswordChange: true,
        player: {
          create: {
            name,
            displayName: ownerDisplayName,
            active: true,
            color: "#0ea5e9",
          },
        },
      },
      select: { id: true },
    });
    await tx.initialAdminProvisioning.create({ data: { id: 1 } });
    return { created: true as const, userId: user.id };
  });
}
