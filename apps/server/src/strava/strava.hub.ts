import { Inject, Injectable } from "@nestjs/common";
import type {
  StravaConsent,
  StravaDelivery,
  StravaRideView,
  StravaStatus,
} from "@voltonaut/shared";
import { StravaHubConnectionService } from "./strava.hub-connection.js";
import { StravaHubExportService } from "./strava.hub-export.js";

/** Hub-mode API facade used by the controller and account data owner. */
@Injectable()
export class StravaHubService {
  public constructor(
    @Inject(StravaHubConnectionService)
    private readonly connection: Readonly<StravaHubConnectionService>,
    @Inject(StravaHubExportService) private readonly exports: Readonly<StravaHubExportService>,
  ) {}

  public status(userId: string): Promise<StravaStatus> {
    return this.connection.status(userId);
  }

  public start(userId: string, channel: string): Promise<{ readonly authorizationUrl: string }> {
    return this.connection.start(userId, channel);
  }

  public disconnect(userId: string): Promise<StravaStatus> {
    return this.connection.disconnect(userId);
  }

  public revokeBeforeDeletion(userId: string): Promise<"not_connected" | "revoked" | "failed"> {
    return this.connection.revokeBeforeDeletion(userId);
  }

  public view(userId: string, rideId: string): Promise<StravaRideView> {
    return this.exports.view(userId, rideId);
  }

  public request(userId: string, rideId: string, consent: StravaConsent): Promise<StravaDelivery> {
    return this.exports.request(userId, rideId, consent);
  }
}
