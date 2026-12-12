import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { browserWriteError } from "../lib/browser-request";

function request(origin: string | null, type = "application/json", protocol = "https:") {
  const headers = new Headers({ host: "archive.example:8443", "content-type": type });
  if (origin !== null) headers.set("origin", origin);
  return new Request(protocol + "//internal:3000/api", { method: "POST", headers });
}

test("browser writes compare scheme, hostname and public port", () => {
  for (const origin of [null, "null", "invalid", "https://elsewhere.example:8443",
    "https://archive.example", "http://archive.example:8443"]) {
    assert.equal(browserWriteError(request(origin))?.status, 403, String(origin));
  }
  assert.equal(browserWriteError(request("https://archive.example:8443")), null);
  assert.equal(browserWriteError(request("http://archive.example:8443", "multipart/form-data", "http:")), null);
});

test("JSON handlers accept JSON parameters while form handlers accept uploads", () => {
  const origin = "https://archive.example:8443";
  assert.equal(browserWriteError(request(origin, "application/json; charset=UTF-8"), true), null);
  assert.equal(browserWriteError(request(origin, "text/plain"), true)?.status, 415);
  assert.equal(browserWriteError(request(origin, "multipart/form-data; boundary=example")), null);
});

const credentialRoutes = new Set([
  "scan-connector/mcp", "scan-connector/revoke", "scan-connector/token",
  "scanner-agent/images", "scanner-agent/pair", "scanner-agent/pulse",
  "scanner-agent/retention", "scanner-agent/runs",
]);

test("every browser API write passes the shared origin check or the connector's pinned origin", async () => {
  async function check(directory: string, path: string) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const file = join(directory, entry.name);
      if (entry.isDirectory()) {
        await check(file, path ? path + "/" + entry.name : entry.name);
      } else if (entry.name === "route.ts" && !credentialRoutes.has(path)) {
        const source = readFileSync(file, "utf8");
        for (const handler of source.split(/(?=export (?:async function|const) \w+)/)) {
          const method = handler.match(/^export (?:async function|const) (POST|PUT|PATCH|DELETE)\b/)?.[1];
          if (!method) continue;
          assert.match(handler, /(?:browserWriteError|hasBrowserOrigin|acquisitionActor|handoffActor|sameConnectorOrigin)\(request\b/, file);
          const routes = await import(pathToFileURL(resolve(file)).href);
          const input = new Request("https://archive.example/api", {
            method, headers: { host: "archive.example", origin: "https://other.example" },
          });
          const response = await routes[method](input, { params: Promise.resolve({}) });
          // Connector consent retains its existing generic OAuth error response.
          assert.equal(response.status, path === "scan-connector/authorize" ? 400 : 403, file);
        }
      }
    }
  }
  await check("app/api", "");
});
