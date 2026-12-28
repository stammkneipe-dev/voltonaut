import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { testServerConfig } from "../config.js";
import { createDatabase } from "../database/drizzle.provider.js";
import { MIGRATIONS_DIR } from "../testing/migration-harness.spec.js";

it("fails closed on hub startup with existing legacy Strava rows and deletes nothing", () => {
  const directory = mkdtempSync(join(tmpdir(), "voltonaut-hub-startup-"));
  const path = join(directory, "voltonaut.db");

  onTestFinished(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  const legacy = testServerConfig({
    database: { path, migrationsDir: MIGRATIONS_DIR },
  });

  const db = createDatabase(legacy);

  db.$client.exec(
    "INSERT INTO users (id, email, created_at, deleted_at) VALUES ('owner', 'owner@example.test', 0, NULL)",
  );
  db.$client.exec(
    "INSERT INTO strava_connections(user_id,athlete_id,status,encrypted_tokens,access_expires_at,scope,generation) VALUES ('owner','42','connected','encrypted',999999,'activity:write','generation')",
  );
  db.$client.close();

  const hub = testServerConfig({
    database: { path, migrationsDir: MIGRATIONS_DIR },
    strava: {
      mode: "hub",
      hubUrl: "http://127.0.0.1:4010",
      hubSecret: "h".repeat(32),
    },
  });

  expect(() => createDatabase(hub)).toThrow("legacy strava_connections");
  const reopened = new Database(path);

  try {
    expect(reopened.prepare("SELECT user_id, status FROM strava_connections").all()).toEqual([
      { user_id: "owner", status: "connected" },
    ]);
  } finally {
    reopened.close();
  }
});
