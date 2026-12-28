import type {
  StravaConsent,
  StravaDelivery,
  StravaProgress,
  StravaRideView,
} from "@voltonaut/shared";
import type { OwnStravaSource } from "../rides/rides.service.js";
import type { HubErrorCode } from "./strava.hub-client.js";
import type { OwnedDelivery } from "./strava.delivery-state.js";

export type { OwnedDelivery, SubmittingDelivery } from "./strava.delivery-state.js";

export type ReadySource = Extract<OwnStravaSource, { readonly kind: "ready" }>;

export type BlockedView = Extract<StravaRideView, { readonly kind: "blocked" }>;

export type ProcessingProgress = Extract<StravaProgress, { readonly kind: "processing" }>;

export type DeferredIssue = ProcessingProgress["issue"];

export const POLL_INTERVAL_MS = 3000;

export const RETRY_MS = 15_000;

export function generationFor(grantId: string): string {
  return `hub-${grantId}`;
}

export function sameConsent(left: StravaConsent, right: StravaConsent): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

export function publicDelivery(delivery: OwnedDelivery): StravaDelivery {
  return {
    deliveryId: delivery.deliveryId,
    rideId: delivery.rideId,
    authority: delivery.authority,
    progress: delivery.progress,
  };
}

export function sourceBlocked(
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

export function pollIssue(error: HubErrorCode): DeferredIssue {
  if (error === "disconnected") return "authorization";

  if (error === "rate_limit") return "rate_limit";

  if (["invalid", "unauthorized", "forbidden", "protocol"].includes(error)) return "protocol";

  return "network";
}
