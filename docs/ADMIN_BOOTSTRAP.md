# Startup administrator provisioning (#242)

Startup previously ran an upsert that overwrote an existing administrator's password, role, active status, profile, owner metadata and forced-password-change flag on every restart. This was reproduced when the local Docker rebuild redirected an established session through password setup.

A fresh database needs an explicit private temporary `SEED_ADMIN_PASSWORD`. One transaction creates the linked owner, administrator and provisioning record. The transaction lock serializes racing web replicas. A failed first start can be retried with the required password.

The migration marks existing installations with any users as provisioned. Subsequent startup consults the permanent record, including after an administrator renames or deletes an account. Role, active status, owner links and passwords are managed through authenticated controls. An existing installation can update with the seed password unset.

## Checks

`tests/admin-bootstrap.test.ts` covers first-start credentials, existing accounts and owner collisions. `scripts/verify-admin-bootstrap.ts` exercises concurrency, rename, deletion and retry on an explicitly disposable empty PostgreSQL database named `admin_bootstrap_verify` with `MTG_LOCAL_PILOT_TEST=1`. It requires the application migrations first.
