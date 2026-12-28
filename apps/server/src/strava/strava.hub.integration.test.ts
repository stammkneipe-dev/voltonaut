import request from "supertest";
import { expect, it } from "vitest";
import {
  STRAVA_HUB_NOTICE_REVISION,
  StravaDeliverySchema,
  StravaRideViewSchema,
  StravaStartResponseSchema,
  StravaStatusSchema,
} from "@voltonaut/shared";
import {
  CHANNEL,
  GRANT_ID,
  ORIGIN,
  PollBodySchema,
  SECRET,
  SubjectBodySchema,
  UploadBodySchema,
  connectedHub,
  lastRequest,
  offerFor,
  requestAuthorization,
  requestBody,
  requestPath,
  setupHub,
  uploadRequest,
} from "../testing/strava-hub-flow.spec.js";
import { bearer, bodyOf } from "../testing/test-app.spec.js";

it("disables integration without the exact Ory issuer identity", async () => {
  const context = await setupHub();
  const { server, hub, other, db } = context;

  db.$client
    .prepare("INSERT INTO auth_identities (issuer, subject, user_id) VALUES (?, ?, ?)")
    .run("https://auth.stammkneipe.dev/", "trailing-slash-subject", other.user.id);

  const unlinked = await request(server)
    .get("/v1/strava/connection")
    .set(bearer(other.sessionToken))
    .expect(200);

  expect(StravaStatusSchema.parse(unlinked.body)).toEqual({ status: "disabled" });
  expect(hub.requests).toEqual([]);
  await request(server)
    .post("/v1/strava/connect-start")
    .set(bearer(other.sessionToken))
    .set("Origin", ORIGIN)
    .send({ action: "connect", channel: CHANNEL })
    .expect(404);
});

it("uses the exact server-side Ory subject for status, start and status refresh", async () => {
  const context = await setupHub();
  const { server, hub, owner } = context;

  const disconnected = await request(server)
    .get("/v1/strava/connection")
    .set(bearer(owner.sessionToken))
    .expect(200);

  expect(StravaStatusSchema.parse(disconnected.body)).toEqual({ status: "disconnected" });
  expect(requestPath(hub.requests[0])).toBe("/v1/status");
  expect(requestAuthorization(hub.requests[0])).toBe(`Bearer ${SECRET}`);
  expect(SubjectBodySchema.parse(JSON.parse(requestBody(hub.requests[0])))).toEqual({
    subject: "ory-owner-subject",
  });

  const started = await request(server)
    .post("/v1/strava/connect-start")
    .set(bearer(owner.sessionToken))
    .set("Origin", ORIGIN)
    .send({ action: "connect", channel: CHANNEL })
    .expect(200);

  expect(StravaStartResponseSchema.parse(started.body)).toEqual({
    authorizationUrl: `${hub.origin}/connect?ticket=ticket-1`,
  });
  expect(started.headers["set-cookie"]).toBeUndefined();
  expect(started.text).not.toContain(SECRET);
  expect(SubjectBodySchema.parse(JSON.parse(requestBody(lastRequest(context))))).toEqual({
    subject: "ory-owner-subject",
  });
  hub.control.status = {
    status: "connected",
    athleteId: "hub-athlete-7",
    accessExpiresAt: "2027-01-01T00:00:00.000Z",
    grantId: GRANT_ID,
  };

  const connected = await request(server)
    .get("/v1/strava/connection")
    .set(bearer(owner.sessionToken))
    .expect(200);

  expect(StravaStatusSchema.parse(connected.body)).toEqual({
    status: "connected",
    athleteId: "hub-athlete-7",
    scope: "activity:write",
    accessExpiresAt: "2027-01-01T00:00:00.000Z",
  });
});

it("offers and requires explicit consent before exactly one upload", async () => {
  const context = await connectedHub();
  const offer = await offerFor(context);
  const { hub, rideId } = context;

  expect(offer.consent.athleteId).toBe("hub-athlete-7");
  expect(offer.consent.connectionGeneration).toBe(`hub-${GRANT_ID}`);
  expect(offer.consent.noticeRevision).toBe(STRAVA_HUB_NOTICE_REVISION);
  await uploadRequest(context, { ...offer.consent, payloadHash: "f".repeat(64) }).expect(409);
  expect(hub.uploadCalls()).toBe(0);
  hub.control.upload = { status: "processing", uploadId: "hub-upload-xyz" };
  const uploaded = await uploadRequest(context, offer.consent).expect(200);
  const delivery = StravaDeliverySchema.parse(uploaded.body);

  expect(delivery.progress).toMatchObject({
    kind: "processing",
    receipt: { uploadId: "hub-upload-xyz" },
  });
  expect(uploaded.text).not.toContain(SECRET);
  const upload = UploadBodySchema.parse(JSON.parse(requestBody(lastRequest(context))));

  expect(upload.subject).toBe("ory-owner-subject");
  expect(upload.exportId).toBe(rideId);
  expect(upload.tcx).toContain("<TrainingCenterDatabase");
  expect(upload.grantId).toBe(GRANT_ID);
});

it("polls to delivery after the interval and never uploads twice", async () => {
  const context = await connectedHub();
  const offer = await offerFor(context);
  const { server, hub, owner, time, rideId } = context;

  hub.control.upload = { status: "processing", uploadId: "hub-upload-xyz" };
  await uploadRequest(context, offer.consent).expect(200);
  time.nowMs += 2999;

  const early = await request(server)
    .get(`/v1/strava/rides/${rideId}`)
    .set(bearer(owner.sessionToken))
    .expect(200);

  expect(StravaRideViewSchema.parse(bodyOf(early))).toMatchObject({
    kind: "delivery",
    delivery: { progress: { kind: "processing" } },
  });
  expect(hub.pollCalls()).toBe(0);
  time.nowMs += 1;
  hub.control.poll = { status: "delivered", uploadId: "hub-upload-xyz", activityId: "activity-77" };

  const polled = await request(server)
    .get(`/v1/strava/rides/${rideId}`)
    .set(bearer(owner.sessionToken))
    .expect(200);

  expect(StravaRideViewSchema.parse(bodyOf(polled))).toMatchObject({
    kind: "delivery",
    delivery: { progress: { kind: "delivered", activityId: "activity-77" } },
  });
  expect(hub.pollCalls()).toBe(1);
  expect(PollBodySchema.parse(JSON.parse(requestBody(lastRequest(context))))).toEqual({
    subject: "ory-owner-subject",
    uploadId: "hub-upload-xyz",
  });
  const repeated = await uploadRequest(context, offer.consent).expect(200);

  expect(StravaDeliverySchema.parse(repeated.body).progress.kind).toBe("delivered");
  expect(hub.uploadCalls()).toBe(1);
});

it("never resends after an uncertain upload", async () => {
  const context = await connectedHub();
  const offer = await offerFor(context);
  const { server, hub, owner, time, rideId } = context;

  hub.control.uploadHttp = 502;
  const first = await uploadRequest(context, offer.consent).expect(200);
  const unknown = StravaDeliverySchema.parse(first.body);

  expect(unknown.progress).toMatchObject({ kind: "submission_unknown", reason: "response_lost" });
  expect(hub.uploadCalls()).toBe(1);
  time.nowMs += 60_000;
  const repeated = await uploadRequest(context, offer.consent).expect(200);

  expect(StravaDeliverySchema.parse(repeated.body).progress).toEqual(unknown.progress);

  const viewed = await request(server)
    .get(`/v1/strava/rides/${rideId}`)
    .set(bearer(owner.sessionToken))
    .expect(200);

  expect(StravaRideViewSchema.parse(bodyOf(viewed))).toMatchObject({
    kind: "delivery",
    delivery: { progress: { kind: "submission_unknown", reason: "response_lost" } },
  });
  expect(hub.uploadCalls()).toBe(1);
});

it("records a refused write without retrying it", async () => {
  const context = await connectedHub();
  const offer = await offerFor(context);

  context.hub.control.uploadHttp = 422;
  const rejected = await uploadRequest(context, offer.consent).expect(200);

  expect(StravaDeliverySchema.parse(rejected.body).progress).toEqual({
    kind: "submission_rejected",
    reason: "provider",
  });
  await uploadRequest(context, offer.consent).expect(200);
  expect(context.hub.uploadCalls()).toBe(1);
});

it("keeps the upload receipt across poll failures and records provider errors", async () => {
  const context = await connectedHub();
  const offer = await offerFor(context);
  const { server, hub, owner, time, rideId } = context;

  await uploadRequest(context, offer.consent).expect(200);
  time.nowMs += 4000;
  hub.control.pollHttp = 503;

  const deferred = await request(server)
    .get(`/v1/strava/rides/${rideId}`)
    .set(bearer(owner.sessionToken))
    .expect(200);

  expect(StravaRideViewSchema.parse(bodyOf(deferred))).toMatchObject({
    kind: "delivery",
    delivery: {
      progress: { kind: "processing", receipt: { uploadId: "hub-upload-1" }, issue: "network" },
    },
  });
  time.nowMs += 15_001;
  hub.control.pollHttp = null;
  hub.control.poll = { status: "error", uploadId: "hub-upload-1" };

  const failed = await request(server)
    .get(`/v1/strava/rides/${rideId}`)
    .set(bearer(owner.sessionToken))
    .expect(200);

  expect(StravaRideViewSchema.parse(bodyOf(failed))).toMatchObject({
    kind: "delivery",
    delivery: {
      progress: { kind: "processing_rejected", receipt: { uploadId: "hub-upload-1" } },
    },
  });
  const polls = hub.pollCalls();

  await request(server)
    .get(`/v1/strava/rides/${rideId}`)
    .set(bearer(owner.sessionToken))
    .expect(200);
  expect(hub.pollCalls()).toBe(polls);
});
