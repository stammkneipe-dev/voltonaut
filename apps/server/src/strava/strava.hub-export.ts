import { randomUUID } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import {
  STRAVA_HUB_NOTICE_REVISION,
  type StravaConsent,
  type StravaDelivery,
  type StravaProgress,
  type StravaRideView,
} from "@voltonaut/shared";
import { ApiError } from "../api-error.js";
import { CLOCK, type Clock } from "../config.module.js";
import { RidesService, type OwnStravaSource } from "../rides/rides.service.js";
import { StravaHubClient, type HubErrorCode, type HubUploadState } from "./strava.hub-client.js";
import { StravaHubConnectionService } from "./strava.hub-connection.js";
import {
  POLL_INTERVAL_MS,
  RETRY_MS,
  generationFor,
  pollIssue,
  publicDelivery,
  sameConsent,
  sourceBlocked,
  type DeferredIssue,
  type OwnedDelivery,
  type ProcessingProgress,
  type ReadySource,
  type SubmittingDelivery,
} from "./strava.hub-export-helpers.js";
import { StravaHubStore } from "./strava.hub-store.js";

/** Hub-mode explicit export flow; token custody stays inside the hub. */
@Injectable()
export class StravaHubExportService {
  public constructor(
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(RidesService) private readonly rides: Readonly<RidesService>,
    @Inject(StravaHubConnectionService)
    private readonly connection: Readonly<StravaHubConnectionService>,
    @Inject(StravaHubClient) private readonly client: Readonly<StravaHubClient>,
    @Inject(StravaHubStore) private readonly store: Readonly<StravaHubStore>,
  ) {}

  private source(userId: string, rideId: string): OwnStravaSource {
    return this.rides.loadOwnStravaSource(userId, rideId);
  }

  private async offer(userId: string, rideId: string): Promise<StravaRideView> {
    const source = this.source(userId, rideId);

    if (source.kind === "blocked") return sourceBlocked(source.reason);
    const state = await this.connection.state(userId);

    if (state.kind === "disabled") return { kind: "blocked", reason: "connection_disabled" };

    if (state.kind !== "connected") return { kind: "blocked", reason: "connection_missing" };

    return {
      kind: "offer",
      assurance: "client_declared",
      consent: {
        rideId: source.rideId,
        payloadHash: source.payloadHash,
        exportHash: source.exportHash,
        exportVersion: source.exportVersion,
        connectionGeneration: generationFor(state.grantId),
        athleteId: state.athleteId,
        sourcePolicy: source.policy,
        noticeRevision: STRAVA_HUB_NOTICE_REVISION,
      },
    };
  }

  public async view(userId: string, rideId: string): Promise<StravaRideView> {
    this.source(userId, rideId);
    this.store.recover(this.clock.nowMs());
    const current = this.store.own(userId, rideId);

    if (current !== undefined)
      return { kind: "delivery", delivery: publicDelivery(await this.poll(userId, current)) };

    return this.offer(userId, rideId);
  }

  public async request(
    userId: string,
    rideId: string,
    consent: StravaConsent,
  ): Promise<StravaDelivery> {
    const source = this.source(userId, rideId);
    const nowMs = this.clock.nowMs();

    this.store.recover(nowMs);
    const existing = this.store.own(userId, rideId);

    if (existing !== undefined)
      return publicDelivery(await this.existingRequest(userId, existing, source, consent));

    if (source.kind !== "ready")
      throw new ApiError(409, "strava_connection_conflict", "reload the upload offer");
    const offer = await this.offer(userId, rideId);

    if (offer.kind !== "offer" || !sameConsent(offer.consent, consent))
      throw new ApiError(409, "strava_connection_conflict", "reload the upload offer");
    const job = this.store.enqueue(userId, consent, nowMs);

    if (job.authority.kind !== "consented" || job.progress.kind !== "queued")
      return publicDelivery(job);

    return publicDelivery(await this.submit(userId, job, source, offer.consent));
  }

  private async existingRequest(
    userId: string,
    existing: OwnedDelivery,
    source: OwnStravaSource,
    consent: StravaConsent,
  ): Promise<OwnedDelivery> {
    if (existing.authority.kind !== "consented" || existing.progress.kind !== "queued")
      return existing;

    if (source.kind !== "ready" || !sameConsent(existing.authority.consent, consent))
      throw new ApiError(409, "strava_connection_conflict", "reload the upload offer");
    const offer = await this.offer(userId, existing.rideId);

    if (offer.kind !== "offer" || !sameConsent(offer.consent, consent))
      throw new ApiError(409, "strava_connection_conflict", "reload the upload offer");

    return this.submit(userId, existing, source, offer.consent);
  }

  private finish(claimed: OwnedDelivery, progress: StravaProgress): OwnedDelivery {
    return (
      this.store.advance(claimed, progress) ??
      this.store.own(claimed.userId, claimed.rideId) ?? { ...claimed, progress }
    );
  }

  private async submit(
    userId: string,
    job: OwnedDelivery,
    source: ReadySource,
    consent: StravaConsent,
  ): Promise<OwnedDelivery> {
    const claimed = this.store.beginSubmit(
      userId,
      job.rideId,
      randomUUID(),
      consent,
      this.clock.nowMs(),
    );

    if (claimed === undefined) return this.store.own(userId, job.rideId) ?? job;
    const subject = this.connection.subject(userId);

    if (subject === undefined)
      return this.finish(claimed, { kind: "submission_rejected", reason: "authorization" });
    const state = await this.connection.state(userId);

    if (
      state.kind !== "connected" ||
      state.athleteId !== consent.athleteId ||
      generationFor(state.grantId) !== consent.connectionGeneration
    )
      return this.finish(claimed, { kind: "submission_rejected", reason: "authorization" });
    const latest = this.store.own(userId, claimed.rideId);

    if (latest === undefined) return claimed;

    if (
      latest.authority.kind !== "consented" ||
      latest.progress.kind !== "submitting" ||
      latest.progress.attemptId !== claimed.progress.attemptId
    )
      return latest.progress.kind === "submitting" &&
        latest.progress.attemptId === claimed.progress.attemptId
        ? this.finish(latest, { kind: "submission_rejected", reason: "authorization" })
        : latest;
    const result = await this.client.upload(subject, claimed.rideId, source.tcx, state.grantId);

    if (!result.ok) return this.submitFailure(claimed, result.error);

    return this.finish(claimed, this.uploadProgress(claimed.rideId, result.value));
  }

  private uploadProgress(rideId: string, state: HubUploadState): StravaProgress {
    const receipt = { uploadId: state.uploadId, externalId: `voltonaut-${rideId}.tcx` };

    if (state.status === "processing")
      return {
        kind: "processing",
        receipt,
        nextPollAtMs: this.clock.nowMs() + POLL_INTERVAL_MS,
        issue: "none",
      };

    if (state.status === "delivered")
      return {
        kind: "delivered",
        receipt,
        activityId: state.activityId,
        confirmedAtMs: this.clock.nowMs(),
      };

    return { kind: "processing_rejected", receipt, reason: "provider_error" };
  }

  private submitFailure(claimed: SubmittingDelivery, error: HubErrorCode): OwnedDelivery {
    if (error === "refused")
      return this.finish(claimed, { kind: "submission_rejected", reason: "provider" });

    if (error === "invalid")
      return this.finish(claimed, { kind: "submission_rejected", reason: "file" });

    if (error === "rate_limit")
      return this.finish(claimed, { kind: "submission_rejected", reason: "rate_limit" });

    if (["disconnected", "unauthorized", "forbidden"].includes(error))
      return this.finish(claimed, { kind: "submission_rejected", reason: "authorization" });

    return this.finish(claimed, {
      kind: "submission_unknown",
      attemptId: claimed.progress.attemptId,
      reason: error === "protocol" ? "protocol" : "response_lost",
    });
  }

  private deferred(
    job: OwnedDelivery,
    progress: ProcessingProgress,
    delayMs: number,
    issue: DeferredIssue,
  ): OwnedDelivery {
    return (
      this.store.advance(job, {
        ...progress,
        nextPollAtMs: this.clock.nowMs() + delayMs,
        issue,
      }) ?? job
    );
  }

  private pollObserved(
    job: OwnedDelivery,
    progress: ProcessingProgress,
    state: HubUploadState,
  ): OwnedDelivery {
    if (state.status === "processing")
      return this.deferred(job, progress, POLL_INTERVAL_MS, "none");

    if (state.status === "delivered")
      return (
        this.store.advance(job, {
          kind: "delivered",
          receipt: progress.receipt,
          activityId: state.activityId,
          confirmedAtMs: this.clock.nowMs(),
        }) ?? job
      );

    return (
      this.store.advance(job, {
        kind: "processing_rejected",
        receipt: progress.receipt,
        reason: "provider_error",
      }) ?? job
    );
  }

  private async poll(userId: string, job: OwnedDelivery): Promise<OwnedDelivery> {
    if (
      job.authority.kind !== "consented" ||
      job.progress.kind !== "processing" ||
      job.progress.nextPollAtMs > this.clock.nowMs()
    )
      return job;
    const progress = job.progress;
    const subject = this.connection.subject(userId);

    if (subject === undefined) return this.deferred(job, progress, 30_000, "authorization");
    const result = await this.client.poll(subject, progress.receipt.uploadId);

    if (!result.ok) return this.deferred(job, progress, RETRY_MS, pollIssue(result.error));

    return this.pollObserved(job, progress, result.value);
  }
}
