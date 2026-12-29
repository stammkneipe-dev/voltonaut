import { expect, it } from "vitest";
import request from "supertest";
import { StravaDeliverySchema } from "@voltonaut/shared";
import {
  GRANT_ID,
  ORIGIN,
  RECONNECTED_GRANT_ID,
  UploadBodySchema,
  connectedHub,
  lastRequest,
  offerFor,
  requestBody,
  seedQueuedDelivery,
  uploadRequest,
} from "../testing/strava-hub-flow.spec.js";
import { bearer } from "../testing/test-app.spec.js";

it("never dispatches a queued row after disconnect stopped it", async () => {
  const context = await connectedHub();
  const offer = await offerFor(context);

  seedQueuedDelivery(context, offer.consent);
  await request(context.server)
    .post("/v1/strava/disconnect")
    .set(bearer(context.owner.sessionToken))
    .set("Origin", ORIGIN)
    .send({ action: "disconnect" })
    .expect(200);

  const repeated = await uploadRequest(context, offer.consent).expect(200);
  const delivery = StravaDeliverySchema.parse(repeated.body);

  expect(delivery.authority).toMatchObject({ kind: "stopped", reason: "disconnect" });
  expect(delivery.progress.kind).toBe("queued");
  expect(context.hub.uploadCalls()).toBe(0);
});

it("refuses to dispatch a queued row whose stored consent does not match", async () => {
  const context = await connectedHub();
  const offer = await offerFor(context);

  seedQueuedDelivery(context, offer.consent);
  await uploadRequest(context, { ...offer.consent, payloadHash: "f".repeat(64) }).expect(409);
  expect(context.hub.uploadCalls()).toBe(0);
});

it("refuses a queued dispatch after reconnect changes the grant", async () => {
  const context = await connectedHub();
  const offer = await offerFor(context);

  seedQueuedDelivery(context, offer.consent);
  context.hub.control.status = {
    status: "connected",
    athleteId: "hub-athlete-7",
    accessExpiresAt: "2027-01-01T00:00:00.000Z",
    grantId: RECONNECTED_GRANT_ID,
  };
  await uploadRequest(context, offer.consent).expect(409);
  expect(context.hub.uploadCalls()).toBe(0);
});

it("leaves a queued row retryable when hub status fails before any upload attempt", async () => {
  const context = await connectedHub();
  const offer = await offerFor(context);

  seedQueuedDelivery(context, offer.consent);
  context.hub.control.statusHttpAfter = 2;
  await uploadRequest(context, offer.consent).expect(502);

  const stored = context.db.$client
    .prepare(
      "SELECT json_extract(progress,'$.kind') AS progress, json_extract(authority,'$.kind') AS authority FROM strava_hub_deliveries WHERE ride_id = ?",
    )
    .get(context.rideId);

  expect(stored).toEqual({ progress: "queued", authority: "consented" });
  expect(context.hub.uploadCalls()).toBe(0);
  context.hub.control.statusHttpAfter = null;
  await uploadRequest(context, offer.consent).expect(200);
  expect(context.hub.uploadCalls()).toBe(1);
});

it("ties connectionGeneration to grantId and sends the checked grantId", async () => {
  const context = await connectedHub();
  const offer = await offerFor(context);

  expect(offer.consent.connectionGeneration).toBe(`hub-${GRANT_ID}`);
  context.hub.control.status = {
    status: "connected",
    athleteId: "hub-athlete-7",
    accessExpiresAt: "2027-01-01T00:00:00.000Z",
    grantId: RECONNECTED_GRANT_ID,
  };
  await uploadRequest(context, offer.consent).expect(409);
  expect(context.hub.uploadCalls()).toBe(0);
  const current = await offerFor(context);

  expect(current.consent.connectionGeneration).toBe(`hub-${RECONNECTED_GRANT_ID}`);
  await uploadRequest(context, current.consent).expect(200);
  const upload = UploadBodySchema.parse(JSON.parse(requestBody(lastRequest(context))));

  expect(upload.grantId).toBe(RECONNECTED_GRANT_ID);
});
