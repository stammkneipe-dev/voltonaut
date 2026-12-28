import { StravaHubFinishedMessageSchema } from "@voltonaut/shared";

const host = document.querySelector("#strava-hub-status");

try {
  const channel = new BroadcastChannel("voltonaut-strava-hub-finished");

  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Native BroadcastChannel is same-origin scoped and has no targetOrigin argument.
  channel.postMessage(StravaHubFinishedMessageSchema.parse({ v: 1, type: "hub-finished" }));
  setTimeout(() => {
    channel.close();
  }, 1000);

  if (host !== null)
    host.textContent =
      "Strava-Zustimmung abgeschlossen. Ursprünglichen Voltonaut-Tab prüfen; dort wird der Status neu geladen.";
} catch {
  if (host !== null)
    host.textContent =
      "Abschluss nicht bestätigt. Im ursprünglichen Voltonaut-Tab den Strava-Status neu laden.";
}
