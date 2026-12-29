import request from "supertest";
import { afterEach } from "vitest";
import { z } from "zod";
import { RideReceiptSchema, StravaConsentSchema, type StravaConsent } from "@voltonaut/shared";
import { STRAVA_HUB_OIDC_ISSUER } from "../strava/strava.config.js";
import { LocalStravaHub, type HubRequestRecord } from "./strava-hub-provider.spec.js";
import { warmupReplay } from "./replay.spec.js";
import {
  bearer,
  bodyOf,
  createTestApp,
  getDatabase,
  httpServerOf,
  loginTestUser,
} from "./test-app.spec.js";

export const ORIGIN = "http://127.0.0.1:5197";
export const SECRET = "hub-test-secret-0123456789abcdefghijklmnopqrstuvwxyz";
export const CHANNEL = "00000000-0000-4000-8000-000000000001";
export const GRANT_ID = "g".repeat(43);
export const RECONNECTED_GRANT_ID = "r".repeat(43);
export const SubjectBodySchema = z.object({ subject: z.string() }).strict();

export const UploadBodySchema = z
  .object({
    subject: z.string(),
    exportId: z.string(),
    tcx: z.string(),
    grantId: z.string().regex(/^[A-Za-z0-9_-]{43}$/u),
  })
  .strict();

export const PollBodySchema = z.object({ subject: z.string(), uploadId: z.string() }).strict();

const OfferSchema = z
  .object({
    kind: z.literal("offer"),
    consent: StravaConsentSchema,
    assurance: z.literal("client_declared"),
  })
  .strict();

const closed = new Set<() => Promise<void>>();

afterEach(async () => {
  await Promise.all([...closed].map((close) => close()));
  closed.clear();
});

export async function setupHub() {
  const hub = new LocalStravaHub(SECRET);

  await hub.listen();
  const time = { nowMs: Date.parse("2026-12-01T10:00:00.000Z") };

  const test = await createTestApp({
    clock: { nowMs: () => time.nowMs },
    config: {
      clientOrigin: ORIGIN,
      cors: { origins: [ORIGIN] },
      rideSourcePolicy: "declared_ble_v1",
      throttling: {
        magicLinkEmailPerHour: 10000,
        magicLinkIpPerHour: 10000,
        sessionIpPerMin: 10000,
      },
      strava: { mode: "hub", hubUrl: hub.origin, hubSecret: SECRET },
    },
  });

  closed.add(async () => {
    await test.app.close();
    await hub.close();
  });
  const owner = await loginTestUser(test.app, test.mail, "owner@example.com");
  const other = await loginTestUser(test.app, test.mail, "other@example.com");
  const db = getDatabase(test.app);
  db.$client
    .prepare("INSERT INTO auth_identities (issuer, subject, user_id) VALUES (?, ?, ?)")
    .run(STRAVA_HUB_OIDC_ISSUER, "ory-owner-subject", owner.user.id);
  db.$client
    .prepare("INSERT INTO auth_identities (issuer, subject, user_id) VALUES (?, ?, ?)")
    .run("https://identity.example", "legacy-owner-subject", owner.user.id);
  const server = httpServerOf(test.app);

  const rideResponse = await request(server)
    .post("/v2/rides")
    .set(bearer(owner.sessionToken))
    .send(warmupReplay())
    .expect(200);

  const rideId = RideReceiptSchema.parse(bodyOf(rideResponse)).rideId;

  return { test, hub, time, owner, other, server, db, rideId };
}

export type HubContext = Awaited<ReturnType<typeof setupHub>>;

export async function connectedHub() {
  const context = await setupHub();

  context.hub.control.status = {
    status: "connected",
    athleteId: "hub-athlete-7",
    accessExpiresAt: "2027-01-01T00:00:00.000Z",
    grantId: GRANT_ID,
  };

  return context;
}

export function requestBody(record: Readonly<HubRequestRecord> | undefined): string {
  return record?.body ?? "";
}

export function requestPath(record: Readonly<HubRequestRecord> | undefined): string {
  return record?.path ?? "";
}

export function requestAuthorization(record: Readonly<HubRequestRecord> | undefined): string {
  return record?.authorization ?? "";
}

// oxlint-disable-next-line typescript/prefer-readonly-parameter-types -- Test fixture exposes mutable hub and clock controls.
export function lastRequest(context: Readonly<HubContext>): Readonly<HubRequestRecord> | undefined {
  return context.hub.requests.at(-1);
}

export function findRequest(
  // oxlint-disable-next-line typescript/prefer-readonly-parameter-types -- Test fixture exposes mutable hub and clock controls.
  context: Readonly<HubContext>,
  path: string,
): Readonly<HubRequestRecord> | undefined {
  return context.hub.requests.find((item) => item.path === path);
}

// oxlint-disable-next-line typescript/prefer-readonly-parameter-types -- Test fixture exposes mutable hub and clock controls.
export async function offerFor(context: Readonly<HubContext>) {
  const response = await request(context.server)
    .get(`/v1/strava/rides/${context.rideId}`)
    .set(bearer(context.owner.sessionToken))
    .expect(200);

  return OfferSchema.parse(bodyOf(response));
}

// oxlint-disable-next-line typescript/prefer-readonly-parameter-types -- Test fixture exposes mutable hub and clock controls.
export function seedQueuedDelivery(context: Readonly<HubContext>, consent: StravaConsent): void {
  context.db.$client
    .prepare(
      "INSERT INTO strava_hub_deliveries (delivery_id, user_id, ride_id, authority, progress) VALUES (?, ?, ?, ?, ?)",
    )
    .run(
      "00000000-0000-4000-8000-000000000088",
      context.owner.user.id,
      context.rideId,
      JSON.stringify({ kind: "consented", consent, consentedAtMs: context.time.nowMs }),
      JSON.stringify({ kind: "queued", notBeforeMs: context.time.nowMs }),
    );
}

export function uploadRequest(
  // oxlint-disable-next-line typescript/prefer-readonly-parameter-types -- Test fixture exposes mutable hub and clock controls.
  context: Readonly<HubContext>,
  consent: StravaConsent,
  token = context.owner.sessionToken,
) {
  return request(context.server)
    .post(`/v1/strava/rides/${context.rideId}`)
    .set(bearer(token))
    .set("Origin", ORIGIN)
    .send({ action: "upload", consent });
}
