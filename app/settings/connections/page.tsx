import { AccountSettingsNav } from "@/components/AccountSettingsNav";
import { revalidatePath } from "next/cache";
import { requireLogin } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { Nav } from "@/components/Nav";
import {
  CONNECTOR_CLIENT_ID,
  connectorResource,
} from "@/lib/scan-connector-policy";
export const dynamic = "force-dynamic";
async function loadConnections(userId: string) {
  const grants = await prisma.scanConnectorGrant.findMany({
    where: { userId },
    orderBy: { createdAt: "desc" },
    take: 50,
    select: {
      id: true,
      scopes: true,
      createdAt: true,
      expiresAt: true,
      revokedAt: true,
    },
  });
  const now = Date.now();
  return grants.map((grant) => ({
    ...grant,
    status: grant.revokedAt
      ? "Revoked"
      : grant.expiresAt.getTime() <= now
        ? "Expired"
        : "Connected",
  }));
}
export default async function ConnectionsPage() {
  const user = await requireLogin();
  let url: string | null = null;
  try {
    url = connectorResource();
  } catch {
    /* optional service disabled */
  }
  const grants = await loadConnections(user.id);
  async function revoke(form: FormData) {
    "use server";
    const actor = await requireLogin();
    const id = String(form.get("grantId") ?? "");
    await prisma.scanConnectorGrant.updateMany({
      where: { id, userId: actor.id, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    revalidatePath("/settings/connections");
  }
  return (
    <main className="task-workspace p-6 max-w-3xl mx-auto space-y-5">
      <Nav />
      <AccountSettingsNav current="/settings/connections" />
      <h1 className="text-2xl font-semibold">Connections</h1>
      <section className="rounded border border-[var(--app-border)] p-4 space-y-3">
        <h2 className="text-lg font-semibold">ChatGPT</h2>
        {url ? (
          <>
            <p>
              In ChatGPT, add a custom MCP server using this URL and OAuth
              authentication.
            </p>
            <label className="block text-sm">
              Server URL
              <input
                readOnly
                value={url}
                className="block w-full rounded border bg-[var(--app-control)] p-2"
              />
            </label>
            <p>
              OAuth client ID: <code>{CONNECTOR_CLIENT_ID}</code>. This public
              client uses no client secret.
            </p>
            <p className="text-sm">
              Sign in with your MTG Archives account when prompted. Choose which
              account permissions to grant when you connect. ChatGPT may ask to
              reconnect when you request an additional permission.
            </p>
            <p className="text-sm">
              Try “Where are my Lightning Bolts?” or “Which trades are waiting
              for an exchange?”
            </p>
            <a
              className="underline"
              href="https://chatgpt.com/plugins"
              target="_blank"
              rel="noreferrer"
            >
              Open ChatGPT plugins
            </a>
          </>
        ) : (
          <p>
            The administrator has not enabled the connector for this
            installation. Ordinary scan review is still available.
          </p>
        )}
        <p className="text-sm">
          Scan review, archive questions and changes each use the permissions
          shown on your connection.
        </p>
      </section>
      <section aria-label="Connected accounts" className="space-y-3">
        <h2 className="text-lg font-semibold">Your connections</h2>
        {!grants.length && <p>No connected accounts.</p>}
        {grants.map((grant) => (
          <article
            key={grant.id}
            className="rounded border border-[var(--app-border)] p-4 space-y-2"
          >
            <h3 className="font-semibold">
              ChatGPT ·{" "}
              {grant.scopes.includes("archive:read")
                ? "Your archive"
                : grant.scopes.includes("scans:all-users")
                  ? "All users’ open batches"
                  : "Your open batches"}
            </h3>
            <p>
              {[
                grant.scopes.includes("archive:read") && "Read archive",
                grant.scopes.includes("admin:deliveries:read") && "Read administrator notification delivery health",
                grant.scopes.includes("admin:users:read") && "Read administrator account directory",
                grant.scopes.includes("archive:write") && "Change archive",
                grant.scopes.includes("scans:read") &&
                  (grant.scopes.includes("scans:all-users")
                    ? "Read all open batches"
                    : "Read your open batches"),
                grant.scopes.includes("scans:confirm") &&
                  "Confirm scan matches",
              ]
                .filter(Boolean)
                .join(" · ")}{" "}
              · {grant.status}
            </p>
            <p className="text-sm">
              Expires {grant.expiresAt.toISOString().slice(0, 10)}
            </p>
            {!grant.revokedAt && (
              <form action={revoke}>
                <input type="hidden" name="grantId" value={grant.id} />
                <button className="rounded border px-3 py-2">
                  Revoke access
                </button>
              </form>
            )}
          </article>
        ))}
      </section>
    </main>
  );
}
