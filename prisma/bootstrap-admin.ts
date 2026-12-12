import { PrismaClient } from "@prisma/client";
import { bootstrapAdmin, MissingBootstrapPassword } from "../lib/admin-bootstrap";

const prisma = new PrismaClient();

async function main() {
  const result = await bootstrapAdmin(prisma, {
    username: process.env.ADMIN_USERNAME || "admin",
    password: process.env.SEED_ADMIN_PASSWORD,
    displayName: process.env.ADMIN_DISPLAY_NAME || "Administrator",
  });
  console.log(
    result.created
      ? "[bootstrap-admin] created initial admin account"
      : "[bootstrap-admin] installation already provisioned",
  );
}

main()
  .catch((error: unknown) => {
    // Do not include connection strings, password hashes or Prisma input data.
    console.error(
      error instanceof MissingBootstrapPassword ? error.message : "[bootstrap-admin] provisioning failed; verify database availability and configuration",
    );
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
