import { SERVER_CONFIG } from "../config.module.js";
import type { ServerConfig } from "../config.module.js";
import { StravaProvider } from "./strava.provider.js";
import { StravaHubClient } from "./strava.hub-client.js";
import { StravaHubConnectionService } from "./strava.hub-connection.js";
import { StravaHubExportService } from "./strava.hub-export.js";
import { StravaHubStore } from "./strava.hub-store.js";
import { StravaHubService } from "./strava.hub.js";

export const STRAVA_HUB_PROVIDERS = [
  {
    provide: StravaProvider,
    inject: [SERVER_CONFIG],
    useFactory: (config: ServerConfig) => new StravaProvider(config.strava),
  },
  StravaHubStore,
  {
    provide: StravaHubClient,
    inject: [SERVER_CONFIG],
    useFactory: (config: ServerConfig) => new StravaHubClient(config.strava),
  },
  StravaHubConnectionService,
  StravaHubExportService,
  StravaHubService,
];
