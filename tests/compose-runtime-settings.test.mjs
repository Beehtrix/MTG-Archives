import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { load } from "js-yaml";

for (const file of ["docker-compose.yml", "docker-compose.unraid.flat.yml"]) {
  test(`${file}: forwards documented runtime settings to their consumers`, () => {
    const { services } = load(readFileSync(file, "utf8"));
    const expected = {
      web: { COOKIE_SECURE: "false", BACKUP_RETENTION_COUNT: "0", BACKUP_RETENTION_DAYS: "0", BACKUP_APPDATA_PATHS: "", RUN_SEED_ON_START: "false" },
      backup: { BACKUP_RETENTION_COUNT: "0", BACKUP_RETENTION_DAYS: "0", BACKUP_APPDATA_PATHS: "" },
      "pricing-worker": { PRICING_AUTO_SCHEDULE_ENABLED: "true", PRICING_DAILY_REFRESH_ENABLED: "true", PRICING_DAILY_IDENTIFIER_MAPPING_ENABLED: "true" },
    };
    for (const [service, settings] of Object.entries(expected)) {
      for (const [key, fallback] of Object.entries(settings)) {
        assert.equal(services[service].environment[key], "${" + key + ":-" + fallback + "}", `${service}.${key}`);
      }
    }
    for (const service of Object.values(services)) {
      assert.equal(service.environment?.WIPE_DB_ON_START, undefined);
      assert.equal(service.environment?.AUTO_RESOLVE_FAILED_MIGRATION, undefined);
    }
  });
}
