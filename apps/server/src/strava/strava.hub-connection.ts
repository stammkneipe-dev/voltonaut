import { Inject, Injectable } from "@nestjs/common";
import type { StravaStatus } from "@voltonaut/shared";
import { ApiError } from "../api-error.js";
import { AuthAccountDataService } from "../auth/auth-account-data.service.js";
import { CLOCK } from "../config.module.js";
import type { Clock } from "../config.module.js";
import { STRAVA_HUB_OIDC_ISSUER } from "./strava.config.js";
import { StravaHubClient } from "./strava.hub-client.js";
import type { HubErrorCode } from "./strava.hub-client.js";
import { StravaHubStore } from "./strava.hub-store.js";

function hubFailure(error: HubErrorCode): never {
  if (error === "rate_limit")
    throw new ApiError(429, "rate_limited", "Strava hub rate limit", { retryAfterS: 60 });

  if (error === "disconnected")
    throw new ApiError(
      409,
      "strava_connection_conflict",
      "Strava connection requires authorization",
    );

  throw new ApiError(502, "internal_error", "Strava hub unavailable");
}

export type HubConnectionState =
  | { readonly kind: "disabled" }
  | { readonly kind: "disconnected" }
  | {
      readonly kind: "connected";
      readonly athleteId: string;
      readonly accessExpiresAt: string;
      readonly grantId: string;
    };

/** Hub-mode connection lifecycle; the hub keeps all OAuth tokens. */
@Injectable()
export class StravaHubConnectionService {
  public constructor(
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(AuthAccountDataService)
    private readonly auth: Readonly<Pick<AuthAccountDataService, "subjectForIssuer">>,
    @Inject(StravaHubClient) private readonly client: Readonly<StravaHubClient>,
    @Inject(StravaHubStore) private readonly store: Readonly<StravaHubStore>,
  ) {}

  public subject(userId: string): string | undefined {
    const value = this.auth.subjectForIssuer(userId, STRAVA_HUB_OIDC_ISSUER);

    return value !== undefined && value.length > 0 && value.length <= 1024 ? value : undefined;
  }

  private requireSubject(userId: string): string {
    const subject = this.subject(userId);

    if (subject === undefined) throw new ApiError(404, "not_found", "Strava connection disabled");

    return subject;
  }

  public async state(userId: string): Promise<HubConnectionState> {
    const subject = this.subject(userId);

    if (subject === undefined) return { kind: "disabled" };
    const result = await this.client.status(subject);

    if (!result.ok) {
      if (result.error === "disconnected") return { kind: "disconnected" };

      return hubFailure(result.error);
    }

    if (result.value.status === "disconnected") return { kind: "disconnected" };

    return {
      kind: "connected",
      athleteId: result.value.athleteId,
      accessExpiresAt: result.value.accessExpiresAt,
      grantId: result.value.grantId,
    };
  }

  public async status(userId: string): Promise<StravaStatus> {
    const state = await this.state(userId);

    if (state.kind !== "connected") return { status: state.kind };

    return {
      status: "connected",
      athleteId: state.athleteId,
      scope: "activity:write",
      accessExpiresAt: state.accessExpiresAt,
    };
  }

  public async start(
    userId: string,
    _channel: string,
  ): Promise<{ readonly authorizationUrl: string }> {
    const subject = this.requireSubject(userId);
    const result = await this.client.start(subject);

    if (!result.ok) return hubFailure(result.error);

    return { authorizationUrl: result.value.authorizationUrl };
  }

  public async disconnect(userId: string): Promise<StravaStatus> {
    const subject = this.subject(userId);

    if (subject === undefined) return { status: "disabled" };
    this.store.stopAll(userId, "disconnect", this.clock.nowMs());
    const result = await this.client.disconnect(subject);

    if (!result.ok) return hubFailure(result.error);

    return { status: "disconnected" };
  }

  public async revokeBeforeDeletion(
    userId: string,
  ): Promise<"not_connected" | "revoked" | "failed"> {
    const subject = this.subject(userId);

    if (subject === undefined) return "not_connected";

    try {
      const current = await this.client.status(subject);

      if (!current.ok) return "failed";

      if (current.value.status === "disconnected") return "not_connected";
      const result = await this.client.disconnect(subject);

      if (!result.ok) return "failed";
      this.store.stopAll(userId, "disconnect", this.clock.nowMs());

      return "revoked";
    } catch {
      return "failed";
    }
  }
}
