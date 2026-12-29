import { expect, it } from "vitest";
import { STRAVA_HUB_NOTICE_REVISION, STRAVA_NOTICE_REVISION } from "@voltonaut/shared";
import { stravaConsentNotice } from "./stravaPanelText.js";

it("discloses Stammkneipe hub handling in the hub notice while preserving the legacy notice", () => {
  const hub = stravaConsentNotice(STRAVA_HUB_NOTICE_REVISION);
  const legacy = stravaConsentNotice(STRAVA_NOTICE_REVISION);

  expect(hub).toContain("Stammkneipe-Hub");
  expect(hub).toContain("Ory-Subject");
  expect(hub).toContain("Voltonaut speichert keine Strava-Tokens");
  expect(legacy).not.toContain("Stammkneipe");
  expect(legacy).toContain("Strava erhält die Anforderung nur für mich");
});
