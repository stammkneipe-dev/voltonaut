import { expect, it } from "vitest";
import { parseServerConfig } from "../config.js";

const hubEnv = {
  AUTH_MODE: "disabled",
  AUTH_TOMBSTONE_HMAC_KEY: "a".repeat(64),
  CLIENT_ORIGIN: "https://voltonaut.stammkneipe.dev",
  CORS_ORIGINS: "https://voltonaut.stammkneipe.dev",
  STRAVA_HUB_URL: "https://strava.stammkneipe.dev",
  STRAVA_HUB_SECRET: "h".repeat(32),
};

it("keeps disabled default and opts into hub with a complete valid config", () => {
  expect(parseServerConfig({}, "test").strava).toEqual({ mode: "disabled" });

  const production = parseServerConfig(hubEnv, "production").strava;
  expect(production).toEqual({
    mode: "hub",
    hubUrl: "https://strava.stammkneipe.dev",
    hubSecret: "h".repeat(32),
  });

  const local = parseServerConfig(
    {
      ...hubEnv,
      CLIENT_ORIGIN: "http://127.0.0.1:5173",
      CORS_ORIGINS: "http://127.0.0.1:5173",
      STRAVA_HUB_URL: "http://127.0.0.1:4010",
    },
    "test",
  ).strava;

  expect(local).toEqual({
    mode: "hub",
    hubUrl: "http://127.0.0.1:4010",
    hubSecret: "h".repeat(32),
  });
});

it("fails closed on partial, unsafe or conflicting hub configuration", () => {
  const invalid = [
    { ...hubEnv, STRAVA_HUB_SECRET: undefined },
    { ...hubEnv, STRAVA_HUB_URL: undefined },
    { ...hubEnv, STRAVA_HUB_SECRET: "short" },
    { ...hubEnv, STRAVA_HUB_SECRET: " ".repeat(32) },
    { ...hubEnv, STRAVA_HUB_SECRET: `${"h".repeat(31)}\n` },
    { ...hubEnv, STRAVA_HUB_URL: "https://strava.stammkneipe.dev/" },
    { ...hubEnv, STRAVA_HUB_URL: "https://strava.stammkneipe.dev/connect" },
    { ...hubEnv, STRAVA_HUB_URL: "https://strava.stammkneipe.dev?x=1" },
    { ...hubEnv, STRAVA_HUB_URL: "https://user@strava.stammkneipe.dev" },
    { ...hubEnv, STRAVA_HUB_URL: "http://strava.stammkneipe.dev" },
    {
      ...hubEnv,
      STRAVA_HUB_URL: "http://127.0.0.1:4010",
      CLIENT_ORIGIN: "https://voltonaut.stammkneipe.dev",
      CORS_ORIGINS: "https://voltonaut.stammkneipe.dev",
    },
    { ...hubEnv, STRAVA_MODE: "enabled" },
    { ...hubEnv, CORS_ORIGINS: "https://other.example" },
  ];

  for (const env of invalid) expect(() => parseServerConfig(env, "production")).toThrow(Error);

  expect(() =>
    parseServerConfig({ ...hubEnv, STRAVA_HUB_URL: "http://127.0.0.1:4010" }, "production"),
  ).toThrow(Error);
});
