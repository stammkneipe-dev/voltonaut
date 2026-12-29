import request from "supertest";
import { expect, it } from "vitest";
import { AccountExportSchema, StravaRideViewSchema, StravaStatusSchema } from "@voltonaut/shared";
import {
  ORIGIN,
  SubjectBodySchema,
  connectedHub,
  findRequest,
  offerFor,
  requestBody,
  uploadRequest,
} from "../testing/strava-hub-flow.spec.js";
import { bearer } from "../testing/test-app.spec.js";

it("exports hub delivery state and revokes through the hub before account deletion", async () => {
  const context = await connectedHub();
  const offer = await offerFor(context);

  await uploadRequest(context, offer.consent).expect(200);

  const exported = await request(context.server)
    .get("/v1/me/export")
    .set(bearer(context.owner.sessionToken))
    .expect(200);

  const account = AccountExportSchema.parse(exported.body);

  expect(account.strava.status.status).toBe("connected");
  expect(account.strava.deliveries).toHaveLength(1);
  expect(account.strava.deliveries[0]?.rideId).toBe(context.rideId);

  const deleted = await request(context.server)
    .delete("/v1/me")
    .set(bearer(context.owner.sessionToken))
    .set("Origin", ORIGIN)
    .send({ confirmation: context.owner.user.email })
    .expect(200);

  expect(deleted.body).toEqual({ stravaRevocation: "revoked" });
  const disconnects = context.hub.requests.filter((item) => item.path === "/v1/disconnect");
  expect(disconnects).toHaveLength(1);
  expect(SubjectBodySchema.parse(JSON.parse(requestBody(disconnects[0])))).toEqual({
    subject: "ory-owner-subject",
  });
  expect(
    context.db.$client.prepare("SELECT COUNT(*) AS count FROM strava_hub_deliveries").get(),
  ).toEqual({ count: 0 });
});

it("still deletes local hub delivery state when hub revocation fails", async () => {
  const context = await connectedHub();
  const offer = await offerFor(context);

  await uploadRequest(context, offer.consent).expect(200);
  context.hub.control.disconnectHttp = 503;

  const deleted = await request(context.server)
    .delete("/v1/me")
    .set(bearer(context.owner.sessionToken))
    .set("Origin", ORIGIN)
    .send({ confirmation: context.owner.user.email })
    .expect(200);

  expect(deleted.body).toEqual({ stravaRevocation: "failed" });
  expect(
    context.db.$client.prepare("SELECT COUNT(*) AS count FROM strava_hub_deliveries").get(),
  ).toEqual({ count: 0 });
});

it("reports not_connected on deletion when the hub is already disconnected", async () => {
  const context = await connectedHub();

  context.hub.control.status = { status: "disconnected" };

  const deleted = await request(context.server)
    .delete("/v1/me")
    .set(bearer(context.owner.sessionToken))
    .set("Origin", ORIGIN)
    .send({ confirmation: context.owner.user.email })
    .expect(200);

  expect(deleted.body).toEqual({ stravaRevocation: "not_connected" });
  expect(context.hub.requests.filter((item) => item.path === "/v1/disconnect")).toEqual([]);
});

it("reports failed on deletion when the hub status is unknown", async () => {
  const context = await connectedHub();

  context.hub.control.statusHttp = 503;

  const deleted = await request(context.server)
    .delete("/v1/me")
    .set(bearer(context.owner.sessionToken))
    .set("Origin", ORIGIN)
    .send({ confirmation: context.owner.user.email })
    .expect(200);

  expect(deleted.body).toEqual({ stravaRevocation: "failed" });
  expect(context.hub.requests.filter((item) => item.path === "/v1/disconnect")).toEqual([]);
});

it("disconnects through the hub and stops local exports without deleting records", async () => {
  const context = await connectedHub();
  const offer = await offerFor(context);

  await uploadRequest(context, offer.consent).expect(200);

  const disconnected = await request(context.server)
    .post("/v1/strava/disconnect")
    .set(bearer(context.owner.sessionToken))
    .set("Origin", ORIGIN)
    .send({ action: "disconnect" })
    .expect(200);

  expect(StravaStatusSchema.parse(disconnected.body)).toEqual({ status: "disconnected" });
  const call = findRequest(context, "/v1/disconnect");
  expect(SubjectBodySchema.parse(JSON.parse(requestBody(call)))).toEqual({
    subject: "ory-owner-subject",
  });

  const viewed = await request(context.server)
    .get(`/v1/strava/rides/${context.rideId}`)
    .set(bearer(context.owner.sessionToken))
    .expect(200);

  expect(StravaRideViewSchema.parse(viewed.body)).toMatchObject({
    kind: "delivery",
    delivery: { authority: { kind: "stopped", reason: "disconnect" } },
  });
});
