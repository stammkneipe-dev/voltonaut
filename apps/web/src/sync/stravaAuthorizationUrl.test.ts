import { expect, it } from "vitest";
import { stravaAuthorizationUrl } from "./stravaAuthorizationUrl.js";

it("accepts the hub connect URL only on the canonical or local test origin", () => {
  const prod = "https://strava.stammkneipe.dev/connect?ticket=abc123";

  expect(stravaAuthorizationUrl(prod, "https://api.example", "https://voltonaut.example")).toBe(
    prod,
  );
  const local = "http://127.0.0.1:4010/connect?ticket=abc123";
  expect(stravaAuthorizationUrl(local, "http://127.0.0.1:3000", "http://127.0.0.1:5173")).toBe(
    local,
  );

  for (const bad of [
    "https://evil.example/connect?ticket=abc",
    "https://strava.stammkneipe.dev/connect",
    "https://strava.stammkneipe.dev/connect?ticket=abc&extra=1",
    "https://strava.stammkneipe.dev/connect?ticket=abc#frag",
    "https://strava.stammkneipe.dev/other?ticket=abc",
    "javascript:alert(1)",
  ])
    expect(() =>
      stravaAuthorizationUrl(bad, "https://api.example", "https://voltonaut.example"),
    ).toThrow("invalid authorization route");
  expect(() =>
    stravaAuthorizationUrl(local, "https://api.example", "https://voltonaut.example"),
  ).toThrow("invalid authorization route");
});
