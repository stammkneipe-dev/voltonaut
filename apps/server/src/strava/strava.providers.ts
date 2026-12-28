import { StravaService } from "./strava.service.js";
import { StravaStore } from "./strava.store.js";
import { StravaOriginGuard } from "./strava.browser.js";
import { StravaDeliveryStore } from "./strava.delivery-store.js";
import { StravaDeliveryService } from "./strava.delivery.js";
import { STRAVA_SCHEDULER_PROVIDERS } from "./strava.scheduler.js";
import { StravaRateStore } from "./strava.rate-store.js";
import { STRAVA_AUTHORIZATION_PROVIDERS } from "./strava.authorization.js";
import { STRAVA_HUB_PROVIDERS } from "./strava.hub-providers.js";

export const STRAVA_PROVIDERS = [
  StravaService,
  StravaStore,
  ...STRAVA_AUTHORIZATION_PROVIDERS,
  StravaDeliveryStore,
  StravaDeliveryService,
  ...STRAVA_SCHEDULER_PROVIDERS,
  StravaRateStore,
  StravaOriginGuard,
  ...STRAVA_HUB_PROVIDERS,
];
