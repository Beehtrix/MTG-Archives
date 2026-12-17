import { AdminAccountForm } from "@/components/AdminAccountForm";
import { ensureOwnerForUser, isUniqueConstraintError, updateAdminAccount } from "@/lib/admin-account-update";
import {
  AccountValidationError,
  normalizeDisplayName,
  normalizeEmail,
  normalizeUsername,
  validateAccountNames,
} from "@/lib/account-names";
import { AdminNav } from "@/components/admin/AdminNav";
import { AcquisitionRerunControl } from "@/components/AcquisitionRerunControl";
export const dynamic = "force-dynamic";
import { hashPassword, requireAdminMode } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { revalidatePath } from "next/cache";
import { Nav } from "@/components/Nav";
import { Prisma, UserRole } from "@prisma/client";
import { SubmitButton } from "@/components/feedback/SubmitButton";
import {
  getScryfallRuntimeStatus,
  getExactCardByNameResult,
  formatScryfallError,
} from "@/lib/scryfall";

const panelClass =
  "rounded-lg border border-[var(--app-border)] bg-[var(--app-surface)] shadow-sm shadow-black/20";
const panelHeaderClass = "border-b border-[var(--app-border)] bg-[var(--app-surface)] px-4 py-3";
const inputClass =
  "min-w-0 rounded-md border border-[var(--app-border)] bg-[var(--app-surface)] px-3 py-2 text-sm text-stone-100 outline-none placeholder:text-stone-500 focus:border-cyan-500 focus:ring-2 focus:ring-cyan-500/25";
const selectClass = `${inputClass} pr-8`;
const buttonClass =
  "rounded-md border border-[var(--app-border)] bg-[var(--app-surface)] px-3 py-2 text-sm text-stone-100 transition-colors hover:border-[var(--app-border)] hover:bg-[var(--app-surface)] focus:outline-none focus:ring-2 focus:ring-cyan-500/25";
const primaryButtonClass =
  "rounded-md border border-cyan-700 bg-cyan-950/40 px-3 py-2 text-sm font-medium text-cyan-100 transition-colors hover:border-cyan-500 hover:bg-cyan-900/40 focus:outline-none focus:ring-2 focus:ring-cyan-500/35";

async function refresh() {
  "use server";
  await requireAdminMode();
  revalidatePath("/admin");
}
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  await requireAdminMode();
  const params = await searchParams;
  const view = params.view === "users" ? "users" : "overview";
  const query = (params.q ?? "").trim();
  const scryfallStatus = getScryfallRuntimeStatus();
  const [users, inventoryCount, openTrades, cachedPrintings, dueForRefresh] =
    await Promise.all([
      prisma.user.findMany({
        include: { player: true },
        orderBy: { username: "asc" },
      }),
      prisma.inventoryItem.aggregate({
        where: { quantity: { gt: 0 } },
        _sum: { quantity: true },
        _count: true,
      }),
      prisma.trade.count({
        where: {
          status: {
            in: [
              "PROPOSED",
              "ACCEPTED_PENDING_EXCHANGE",
              "PARTIALLY_COMMITTED",
            ],
          },
        },
      }),
      prisma.card.count(),
      prisma.card.count({ where: { lastCheckedAt: null } }),
    ]);

  const visibleUsers = users.filter(
    (user) =>
      !query ||
      [
        user.username,
        user.displayName,
        user.email,
        user.player?.displayName,
      ].some((value) => value?.toLowerCase().includes(query.toLowerCase())),
  );
  return (
    <main className="task-workspace min-w-0 space-y-4 p-4 sm:p-8">
      <Nav />
      <AdminNav active={view} />
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-amber-200">
            System console
          </p>
          <h1 className="text-3xl font-bold text-stone-50">Admin</h1>
          <p className="text-sm text-stone-400">
            Manage accounts, service health, backups, and card metadata.
          </p>
        </div>
      </header>

      {view === "overview" ? (
        <>
          <details className="app-panel p-4"><summary className="cursor-pointer font-semibold">Recognition tools for all accounts</summary><AcquisitionRerunControl scope="ALL" /></details>
          <section className="grid gap-3 md:grid-cols-4">
            {[
              ["Users", users.length, "Local accounts"],
              ["Inventory rows", inventoryCount._count, "Active stack records"],
              [
                "Physical cards",
                inventoryCount._sum.quantity ?? 0,
                "Tracked quantity",
              ],
              ["Open trades", openTrades, "Needs attention"],
            ].map(([label, value, note]) => (
              <div key={String(label)} className={`${panelClass} p-4`}>
                <p className="text-xs uppercase tracking-wide text-stone-500">
                  {label}
                </p>
                <p className="mt-1 text-2xl font-semibold text-stone-50">
                  {String(value)}
                </p>
                <p className="text-xs text-stone-500">{note}</p>
              </div>
            ))}
          </section>

          <section className={panelClass}>
            <div className={panelHeaderClass}>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-lg font-semibold text-stone-100">
                    Scryfall service
                  </h2>
                  <p className="text-sm text-stone-400">
                    Live lookups use the shared throttled server-side client.
                  </p>
                </div>
                <form
                  action={async () => {
                    "use server";
                    await requireAdminMode();
                    const result = await getExactCardByNameResult("Sol Ring");
                    if (!result.ok)
                      throw new Error(formatScryfallError(result.error));
                    revalidatePath("/admin");
                  }}
                >
                  <SubmitButton
                    pendingLabel="Testing Scryfall..."
                    className={primaryButtonClass}
                  >
                    Test Connection
                  </SubmitButton>
                </form>
              </div>
            </div>
            <details className="p-4">
              <summary className="cursor-pointer font-medium">
                Connection diagnostics
              </summary>
              <dl className="grid gap-3 pt-4 text-sm md:grid-cols-3">
                {[
                  ["API base URL", scryfallStatus.apiBaseUrl],
                  [
                    "Throttle interval",
                    `${scryfallStatus.minRequestIntervalMs} ms/request/process`,
                  ],
                  ["Cached printings", cachedPrintings],
                  ["Never checked", dueForRefresh],
                  [
                    "Last successful request",
                    scryfallStatus.lastSuccessfulRequestAt?.toISOString() ??
                      "None in this process",
                  ],
                  [
                    "Recent error",
                    scryfallStatus.recentErrorKind ?? "None in this process",
                  ],
                  ["Bulk data path", scryfallStatus.bulkDataPath],
                ].map(([label, value]) => (
                  <div
                    key={String(label)}
                    className="rounded-md border border-[var(--app-border)] bg-[var(--app-surface)] p-3"
                  >
                    <dt className="text-xs uppercase tracking-wide text-stone-500">
                      {label}
                    </dt>
                    <dd className="mt-1 break-words text-stone-100">
                      {String(value)}
                    </dd>
                  </div>
                ))}
              </dl>
            </details>
          </section>
        </>
      ) : (
        <>
          <section className={panelClass}>
            <details>
              <summary
                className={`${panelHeaderClass} cursor-pointer list-none`}
              >
                <span className="flex flex-wrap items-center justify-between gap-3">
                  <span>
                    <span className="block text-lg font-semibold text-stone-100">
                      Create user
                    </span>
                    <span className="block text-sm text-stone-400">
                      Add a local login and automatically link an inventory
                      owner.
                    </span>
                  </span>
                  <span className={buttonClass}>New User</span>
                </span>
              </summary>
              <form
                action={async (fd) => {
                  "use server";
                  await requireAdminMode();
                  const password = String(fd.get("password") || "");
                  const confirm = String(fd.get("confirmPassword") || "");
                  if (password !== confirm)
                    throw new Error("Temporary passwords must match.");
                  const username = normalizeUsername(fd.get("username"));
                  const email = normalizeEmail(fd.get("email"));
                  const displayName = normalizeDisplayName(
                    fd.get("displayName"),
                    username,
                  );
                  const nameError = validateAccountNames({
                    username,
                    displayName,
                  });
                  if (nameError) throw new Error(nameError);
                  const passwordHash = await hashPassword(password);
                  try {
                    await prisma.$transaction(async (tx) => {
                      await tx.$queryRaw`SELECT pg_advisory_xact_lock(734021, 1)::text`;
                      const duplicateFilters: Prisma.UserWhereInput[] = [
                        { username: { equals: username, mode: "insensitive" } },
                        { email: { equals: username, mode: "insensitive" } },
                      ];
                      if (email) {
                        duplicateFilters.push(
                          { username: { equals: email, mode: "insensitive" } },
                          { email: { equals: email, mode: "insensitive" } },
                        );
                      }
                      const duplicateUser = await tx.user.findFirst({
                        where: { OR: duplicateFilters },
                      });
                      if (duplicateUser) {
                        throw new Error(
                          "A user with that username or email already exists.",
                        );
                      }
                      const playerId = await ensureOwnerForUser(tx, displayName);
                      await tx.user.create({
                        data: {
                          username,
                          email,
                          displayName,
                          passwordHash,
                          role:
                            String(fd.get("role")) === "ADMIN"
                              ? UserRole.ADMIN
                              : UserRole.PLAYER,
                          playerId,
                          forcePasswordChange:
                            fd.get("forcePasswordChange") === "on",
                          isActive: fd.get("isActive") === "on",
                        },
                      });
                    });
                  } catch (error) {
                    if (error instanceof AccountValidationError)
                      throw new Error(error.message);
                    if (isUniqueConstraintError(error))
                      throw new Error(
                        "A user with that username, email or display name already exists.",
                      );
                    throw error;
                  }
                  await refresh();
                }}
                className="grid gap-3 p-4 md:grid-cols-4"
              >
                <input
                  name="username"
                  aria-label="Username"
                  required
                  placeholder="Username"
                  className={inputClass}
                />
                <input
                  name="email"
                  aria-label="Email"
                  placeholder="Email optional"
                  className={inputClass}
                />
                <input
                  name="displayName"
                  aria-label="Display name"
                  placeholder="Display name"
                  className={inputClass}
                />
                <select
                  name="role"
                  aria-label="Role"
                  defaultValue="PLAYER"
                  className={selectClass}
                >
                  <option value="PLAYER">User</option>
                  <option value="ADMIN">Admin</option>
                </select>
                <input
                  name="password"
                  aria-label="Temporary password"
                  type="password"
                  required
                  minLength={8}
                  placeholder="Temporary password"
                  className={inputClass}
                />
                <input
                  name="confirmPassword"
                  aria-label="Confirm password"
                  type="password"
                  required
                  minLength={8}
                  placeholder="Confirm password"
                  className={inputClass}
                />
                <label className="flex items-center gap-2 rounded-md border border-[var(--app-border)] bg-[var(--app-surface)] px-3 py-2 text-sm text-stone-300">
                  <input
                    type="checkbox"
                    name="forcePasswordChange"
                    defaultChecked
                  />{" "}
                  force password change
                </label>
                <label className="flex items-center gap-2 rounded-md border border-[var(--app-border)] bg-[var(--app-surface)] px-3 py-2 text-sm text-stone-300">
                  <input type="checkbox" name="isActive" defaultChecked />{" "}
                  active
                </label>
                <SubmitButton
                  pendingLabel="Creating user…"
                  className={`${primaryButtonClass} md:col-span-4`}
                >
                  Create User
                </SubmitButton>
              </form>
            </details>
          </section>

          <section className={panelClass}>
            <div className={panelHeaderClass}>
              <h2 className="text-lg font-semibold text-stone-100">Users</h2>
              <p className="text-sm text-stone-400">
                Review account status, ownership links, and password actions.
              </p>
            </div>
            <form
              method="get"
              className="flex flex-wrap items-end gap-3 border-b border-[var(--app-border)] p-4"
            >
              <input type="hidden" name="view" value="users" />
              <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm">
                Find a user
                <input
                  type="search"
                  name="q"
                  defaultValue={query}
                  placeholder="Name, username or email"
                  className={inputClass}
                />
              </label>
              <button className={buttonClass}>Search users</button>
              {query ? (
                <a href="/admin?view=users" className={buttonClass}>
                  Clear search
                </a>
              ) : null}
              <p className="w-full text-sm text-stone-400">
                {visibleUsers.length} of {users.length} accounts
              </p>
            </form>
            <div
              role="region"
              aria-label="User accounts"
              tabIndex={0}
              className="max-h-[36rem] overflow-auto divide-y divide-[#2a332d]"
            >
              {visibleUsers.length ? (
                visibleUsers.map((u) => (
                  <div key={u.id} className="space-y-3 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="text-base font-semibold text-stone-100">
                            {u.displayName}
                          </h3>
                          <span className="rounded-full border border-[var(--app-border)] px-2 py-0.5 text-xs text-stone-300">
                            @{u.username}
                          </span>
                          <span className="rounded-full border border-cyan-900 bg-cyan-950/25 px-2 py-0.5 text-xs text-cyan-100">
                            {u.role === UserRole.ADMIN ? "Admin" : "User"}
                          </span>
                          <span
                            className={
                              u.isActive
                                ? "rounded-full border border-emerald-900 bg-emerald-950/25 px-2 py-0.5 text-xs text-emerald-100"
                                : "rounded-full border border-red-900 bg-red-950/25 px-2 py-0.5 text-xs text-red-100"
                            }
                          >
                            {u.isActive ? "Active" : "Inactive"}
                          </span>
                          {u.forcePasswordChange ? (
                            <span className="rounded-full border border-amber-900 bg-amber-950/25 px-2 py-0.5 text-xs text-amber-100">
                              Password reset required
                            </span>
                          ) : null}
                        </div>
                        <p className="mt-1 text-xs text-stone-500">
                          {u.email ?? "No email"} · Owner:{" "}
                          {u.player?.displayName ?? "created on save"}
                        </p>
                      </div>
                    </div>
                    <details>
                      <summary
                        className={`${buttonClass} inline-flex cursor-pointer list-none`}
                      >
                        Account
                      </summary>
                      <AdminAccountForm
                        action={async (_previous, fd) => {
                          "use server";
                          const actor = await requireAdminMode();
                          const result = await updateAdminAccount(prisma, actor.id, u.id, {
                            username: normalizeUsername(fd.get("username")),
                            displayName: normalizeDisplayName(
                              fd.get("displayName"),
                              fd.get("username"),
                            ),
                            email: normalizeEmail(fd.get("email")),
                            role: fd.get("role") === "ADMIN" ? UserRole.ADMIN : UserRole.PLAYER,
                            isActive: fd.get("isActive") === "on",
                            forcePasswordChange: fd.get("forcePasswordChange") === "on",
                          });
                          if (result) return result;
                          revalidatePath("/admin");
                          return "";
                        }}
                        className="mt-3 grid gap-3 md:grid-cols-6"
                      >
                        <input
                          name="username"
                          aria-label="Username"
                          defaultValue={u.username}
                          className={inputClass}
                        />
                        <input
                          name="email"
                          aria-label="Email"
                          defaultValue={u.email ?? ""}
                          className={inputClass}
                        />
                        <input
                          name="displayName"
                          aria-label="Display name"
                          defaultValue={u.displayName}
                          className={inputClass}
                        />
                        <select
                          name="role"
                          aria-label="Role"
                          defaultValue={u.role}
                          className={selectClass}
                        >
                          <option value="PLAYER">User</option>
                          <option value="ADMIN">Admin</option>
                        </select>
                        <div className="flex gap-3 rounded-md border border-[var(--app-border)] bg-[var(--app-surface)] px-3 py-2 text-sm text-stone-300">
                          <label className="flex items-center gap-1">
                            <input
                              type="checkbox"
                              name="isActive"
                              defaultChecked={u.isActive}
                            />{" "}
                            active
                          </label>
                          <label className="flex items-center gap-1">
                            <input
                              type="checkbox"
                              name="forcePasswordChange"
                              defaultChecked={u.forcePasswordChange}
                            />{" "}
                            force
                          </label>
                        </div>
                        <div className="rounded-md border border-[var(--app-border)] bg-[var(--app-surface)] px-3 py-2 text-xs text-stone-500">
                          Owner:{" "}
                          {u.player?.displayName ?? "will be created on save"}
                        </div>
                        <SubmitButton
                          pendingLabel="Saving user…"
                          className={`${primaryButtonClass} md:col-span-6`}
                        >
                          Save User
                        </SubmitButton>
                      </AdminAccountForm>
                    </details>
                    <details>
                      <summary
                        className={`${buttonClass} inline-flex cursor-pointer list-none`}
                      >
                        Reset Password
                      </summary>
                      <form
                        action={async (fd) => {
                          "use server";
                          await requireAdminMode();
                          const password = String(fd.get("password") || "");
                          const confirm = String(
                            fd.get("confirmPassword") || "",
                          );
                          if (password !== confirm)
                            throw new Error("Passwords must match.");
                          const passwordHash = await hashPassword(password);
                          await prisma.user.update({
                            where: { id: u.id },
                            data: {
                              passwordHash,
                              forcePasswordChange:
                                fd.get("forcePasswordChange") === "on",
                              authSessions: { deleteMany: {} },
                            },
                          });
                          await refresh();
                        }}
                        className="mt-3 flex flex-wrap items-center gap-2 text-sm"
                      >
                        <span className="text-stone-400">
                          Reset password for {u.username}
                        </span>
                        <input
                          name="password"
                          aria-label="Temporary password"
                          type="password"
                          minLength={8}
                          required
                          placeholder="New temporary password"
                          className={inputClass}
                        />
                        <input
                          name="confirmPassword"
                          aria-label="Confirm password"
                          type="password"
                          minLength={8}
                          required
                          placeholder="Confirm password"
                          className={inputClass}
                        />
                        <label className="flex items-center gap-1 rounded-md border border-[var(--app-border)] bg-[var(--app-surface)] px-3 py-2 text-stone-300">
                          <input
                            type="checkbox"
                            name="forcePasswordChange"
                            defaultChecked
                          />{" "}
                          force change
                        </label>
                        <SubmitButton
                          pendingLabel="Resetting…"
                          className={primaryButtonClass}
                        >
                          Reset Password
                        </SubmitButton>
                      </form>
                    </details>
                  </div>
                ))
              ) : (
                <p className="text-sm text-zinc-400">No users yet.</p>
              )}
            </div>
          </section>
        </>
      )}
    </main>
  );
}
