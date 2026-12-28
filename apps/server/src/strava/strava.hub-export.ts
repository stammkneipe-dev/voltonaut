import { createHash, randomUUID } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import {
  STRAVA_NOTICE_REVISION,
  type StravaConsent,
  type StravaDelivery,
  type StravaProgress,
  type StravaRideView,
} from "@voltonaut/shared";
import { ApiError } from "../api-error.js";
import { CLOCK } from "../config.module.js";
import type { Clock } from "../config.module.js";
import { RidesService, type OwnStravaSource } from "../rides/rides.service.js";
import { StravaHubClient } from "./strava.hub-client.js";
import type { HubErrorCode, HubUploadState } from "./strava.hub-client.js";
import { StravaHubConnectionService } from "./strava.hub-connection.js";
import { StravaHubStore } from "./strava.hub-store.js";
import type { OwnedDelivery, SubmittingDelivery } from "./strava.delivery-state.js";

type ReadySource = Extract<OwnStravaSource, { readonly kind: "ready" }>;

type BlockedView = Extract<StravaRideView, { readonly kind: "blocked" }>;

type DeferredIssue = Extract<StravaProgress, { readonly kind: "processing" }>["issue"];

const POLL_INTERVAL_MS = 3000;
const RETRY_MS = 15_000;

function generationFor(athleteId: string): string {
  return `hub-${createHash("sha256").update(athleteId).digest("hex").slice(0, 48)}`;
}

function publicDelivery(delivery: OwnedDelivery): StravaDelivery {
  return {
    deliveryId: delivery.deliveryId,
    rideId: delivery.rideId,
    authority: delivery.authority,
    progress: delivery.progress,
  };
}

function sourceBlocked(
  reason: Extract<OwnStravaSource, { readonly kind: "blocked" }>["reason"],
): BlockedView {
  return {
    kind: "blocked",
    reason:
      reason === "policy_disabled"
        ? "source_policy_disabled"
        : reason === "window_blocked"
          ? "window_source"
          : "not_replayed",
  };
}

function pollIssue(error: HubErrorCode): DeferredIssue {
  if (error === "disconnected") return "authorization";

  if (error === "rate_limit") return "rate_limit";

  if (["invalid", "unauthorized", "forbidden", "protocol"].includes(error)) return "protocol";

  return "network";
}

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
    const status = await this.connection.status(userId);

    if (status.status === "disabled") return { kind: "blocked", reason: "connection_disabled" };

    if (status.status !== "connected") return { kind: "blocked", reason: "connection_missing" };

    return {
      kind: "offer",
      assurance: "client_declared",
      consent: {
        rideId: source.rideId,
        payloadHash: source.payloadHash,
        exportHash: source.exportHash,
        exportVersion: source.exportVersion,
        connectionGeneration: generationFor(status.athleteId),
        athleteId: status.athleteId,
        sourcePolicy: source.policy,
        noticeRevision: STRAVA_NOTICE_REVISION,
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

    if (existing !== undefined) {
      if (existing.progress.kind !== "queued" || source.kind !== "ready")
        return publicDelivery(existing);

      return publicDelivery(await this.submit(userId, existing, source));
    }

    if (source.kind !== "ready")
      throw new ApiError(409, "strava_connection_conflict", "reload the upload offer");
    const offer = await this.offer(userId, rideId);

    if (offer.kind !== "offer" || JSON.stringify(offer.consent) !== JSON.stringify(consent))
      throw new ApiError(409, "strava_connection_conflict", "reload the upload offer");
    const job = this.store.enqueue(userId, consent, nowMs);

    if (job.progress.kind !== "queued") return publicDelivery(job);

    return publicDelivery(await this.submit(userId, job, source));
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
  ): Promise<OwnedDelivery> {
    const claimed = this.store.beginSubmit(userId, job.rideId, randomUUID(), this.clock.nowMs());

    if (claimed === undefined) return this.store.own(userId, job.rideId) ?? job;
    const subject = this.connection.subject(userId);

    if (subject === undefined)
      return this.finish(claimed, { kind: "submission_rejected", reason: "authorization" });
    const result = await this.client.upload(subject, claimed.rideId, source.tcx);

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
    progress: Extract<StravaProgress, { readonly kind: "processing" }>,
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
    progress: Extract<StravaProgress, { readonly kind: "processing" }>,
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
