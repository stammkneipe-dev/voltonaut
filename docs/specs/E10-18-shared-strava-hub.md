# Spec E10-18 – Opt-in Strava-Export über den Stammkneipe-Hub

- **Roadmap-Bezug:** `docs/07-roadmap.md` → E10, Strava-Integration (optional)
- **Status:** In Arbeit – Implementierung und lokale Tests; unabhängiges Review, CI und Bereitstellung offen
- **Betroffene Module:** `apps/server/src/strava`, `apps/server/src/database`, `apps/server/src/auth`, `apps/server/src/accounts`, `apps/web/src/sync`, `apps/web/src/ui`, `packages/shared`, `docs/08-backend.md`, `deploy/README.md`

## Ziel

Voltonaut kann optional einen gemeinsamen Stammkneipe-Strava-Hub nutzen, der OAuth-Tokens und die Strava-Verbindung hält. Nutzer verbinden, trennen und exportieren eigene Fahrten weiterhin nur ausdrücklich über die bestehenden Voltonaut-Routen. Direkter Anbieterbetrieb und deaktivierter Modus bleiben unverändert.

## Abnahmekriterien

- [x] AK1 – Opt-in nur mit vollständigem `STRAVA_HUB_URL` und `STRAVA_HUB_SECRET` (mindestens 32 Zeichen, nie an Browser oder Logs); Teilkonfiguration und Mischung mit `STRAVA_MODE=enabled` brechen beim Start ab. Standard bleibt `disabled`.
- [x] AK2 – Jeder Hub-Aufruf sendet den serverseitig für exakt `https://auth.stammkneipe.dev` nachgeschlagenen Ory-Subject und den App-Bearer; ohne passende Verknüpfung bleibt die Integration deaktiviert.
- [x] AK3 – `/v1/status` verlangt ein 43-stelliges Base64url-`grantId`; `connectionGeneration` ist daran gebunden. Ein Upload sendet erst nach erneuter Statusprüfung das passende `grantId` und wird bei abweichender Generation oder Athlet abgelehnt.
- [x] AK4 – Ein ausdrücklich bestätigter TCX-Export erzeugt höchstens einen Upload je Fahrt. Eine wartende Zeile wird nur versendet, wenn Autorität weiterhin zugestimmt ist, Einwilligung und aktuelles Angebot übereinstimmen und die Verbindung noch zum selben Grant gehört; gestoppte oder veraltete Zeilen werden nie gesendet.
- [x] AK5 – Unklare Upload-Antworten, Transportfehler und abgelehnte Schreibversuche lösen keinen automatischen erneuten Upload aus. Bekannte Upload-IDs bleiben für Statusabfragen erhalten; Abfragefehler erzeugen keinen neuen Upload.
- [x] AK6 – Trennen stoppt lokale Hub-Zeilen vor dem Hub-Aufruf. Kontolöschung widerruft nur bei tatsächlich verbundener Hub-Verbindung und meldet sonst `not_connected`; unbekannter Status oder fehlgeschlagener Widerruf meldet `failed`, löscht lokale Zeilen aber weiterhin.
- [x] AK7 – Konten mit bestehenden Zeilen in `strava_connections` können nicht in den Hub-Modus starten (fail-closed); es werden keine Daten gelöscht oder umgeschrieben.
- [x] AK8 – Kontostatus, Einwilligung, Export und Löschung bleiben eigentümergebunden. `strava_hub_deliveries` ergänzt additive Migration `0016_young_blob.sql` mit Löschschutz-Triggern; bestehende Alt-Zustände mit `noticeRevision: virtual-ride-1` bleiben lesbar und der direkte Modus nutzt weiterhin diesen Hinweis.
- [x] AK9 – Die Oberfläche zeigt für den Hub-Hinweis `stammkneipe-hub-1` ausdrücklich die Verarbeitung durch den Stammkneipe-Hub (Ory-Subject, Fahrtdaten, Strava-Autorisierung; Voltonaut speichert keine Strava-Tokens). Die feste Landing-Route ist `/strava/hub`.
- [x] AK10 – Dokumentation nennt `auth.env` mit `OIDC_ORY_*` und `deploy.env` mit `OIDC_PROVIDERS=cloudflare,ory`; `deploy.env.example` und Backend-Doku bleiben konsistent.

## Testplan

| AK            | Ebene                                 | Datei / Fixture                                                                                                                           |
| ------------- | ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| AK1           | Konfiguration                         | `apps/server/src/strava/strava.hub-config.test.ts`                                                                                        |
| AK2, AK3, AK4 | Nest HTTP + SQLite + lokaler Fake-Hub | `apps/server/src/strava/strava.hub.integration.test.ts`, `strava.hub-dispatch.test.ts`, `apps/server/src/testing/strava-hub-flow.spec.ts` |
| AK5           | Fake-Hub-Fehlerfälle                  | `apps/server/src/strava/strava.hub.integration.test.ts`                                                                                   |
| AK6           | Kontolöschung/Trennen                 | `apps/server/src/strava/strava.hub.account.test.ts`, bestehende Strava-Löschtests                                                         |
| AK7           | Startprüfung + SQLite                 | `apps/server/src/strava/strava.hub-startup.test.ts`                                                                                       |
| AK8, AK9      | Shared-Vertrag, Web-Hinweis, Build    | `apps/web/src/ui/stravaPanelText.test.ts`, `apps/web/src/sync/stravaSync.test.ts`, bestehende Paket- und E2E-Tests                        |
| AK10          | Doku                                  | `docs/08-backend.md`, `deploy/README.md`, `deploy/deploy.env.example`                                                                     |

## Nicht-Ziele

Keine Produktionseinrichtung, kein Deploy, keine echten Strava- oder Hub-Aufrufe, keine OAuth-Tokens in Voltonaut, kein automatischer Transfer alter Verbindungen und keine Änderung am direkten Anbieterbetrieb. Der Betreiber stellt die Produktionsumstellung mit expliziter Vorprüfung um; Voltonaut löscht keine Altzeilen.

## Offene Fragen / Risiken

- Echte Hub-Verbindung, Ory-Login mit `OIDC_PROVIDERS=cloudflare,ory` und Strava-Zustimmung bleiben getrennte Abnahmen.
- Alte Browser-Bundles vor diesem Hinweis kennen `stammkneipe-hub-1` nicht; der direkte Modus bleibt für sie auf `virtual-ride-1`, Hub-Nutzer müssen die aktuelle Oberfläche laden.

## Doku-Updates

- [x] `docs/08-backend.md`, `deploy/README.md`, `deploy/deploy.env.example`
- [ ] Roadmap-Verweis auf diese Spec
