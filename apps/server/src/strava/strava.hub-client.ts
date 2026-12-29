import { z } from "zod";
import type { StravaConfig } from "./strava.config.js";
import { boundedBody, isJsonResponse } from "./strava.provider-http.js";

const HubStatusSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("disconnected") }).strict(),
  z
    .object({
      status: z.literal("connected"),
      athleteId: z.string().min(1).max(160),
      accessExpiresAt: z.string().datetime(),
      grantId: z.string().regex(/^[A-Za-z0-9_-]{43}$/u),
    })
    .strict(),
]);

const HubStartSchema = z.object({ authorizationUrl: z.string().url().max(4096) }).strict();

const HubDisconnectSchema = z.object({ status: z.literal("disconnected") }).strict();

const HubUploadSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("processing"), uploadId: z.string().min(1).max(160) }).strict(),
  z
    .object({
      status: z.literal("delivered"),
      uploadId: z.string().min(1).max(160),
      activityId: z.string().min(1).max(160),
    })
    .strict(),
  z.object({ status: z.literal("error"), uploadId: z.string().min(1).max(160) }).strict(),
]);

export type HubStatus = z.infer<typeof HubStatusSchema>;

export type HubUploadState = z.infer<typeof HubUploadSchema>;

export type HubErrorCode =
  | "invalid"
  | "unauthorized"
  | "forbidden"
  | "disconnected"
  | "refused"
  | "rate_limit"
  | "unknown"
  | "unavailable"
  | "transport"
  | "protocol";

export type HubResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: HubErrorCode };

function statusError(status: number): HubErrorCode {
  switch (status) {
    case 400:
      return "invalid";
    case 401:
      return "unauthorized";
    case 403:
      return "forbidden";
    case 409:
      return "disconnected";
    case 422:
      return "refused";
    case 429:
      return "rate_limit";
    case 503:
      return "unavailable";
    default:
      return "unknown";
  }
}

function validAuthorizationUrl(value: string, hubUrl: string): boolean {
  try {
    const url = new URL(value);

    return (
      url.origin === hubUrl &&
      url.pathname === "/connect" &&
      url.username === "" &&
      url.password === "" &&
      url.hash === "" &&
      url.searchParams.getAll("ticket").length === 1 &&
      [...url.searchParams.keys()].length === 1 &&
      (url.searchParams.get("ticket") ?? "").length > 0 &&
      (url.searchParams.get("ticket") ?? "").length <= 4096
    );
  } catch {
    return false;
  }
}

/** Private server-to-hub transport (contract v1). The bearer secret never leaves the server. */
export class StravaHubClient {
  public constructor(private readonly config: StravaConfig) {}

  private hubConfig(): Extract<StravaConfig, { readonly mode: "hub" }> {
    if (this.config.mode !== "hub") throw new Error("Strava hub is not configured");

    return this.config;
  }

  private async send(path: string, body: string): Promise<Response | HubErrorCode> {
    const config = this.hubConfig();

    try {
      return await fetch(new URL(path, config.hubUrl), {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
        headers: {
          Authorization: `Bearer ${config.hubSecret}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body,
      });
    } catch {
      return "transport";
    }
  }

  // oxlint-disable-next-line typescript/prefer-readonly-parameter-types -- Fetch Response owns a mutable body stream at this boundary.
  private async discard(response: Response): Promise<void> {
    try {
      await response.body?.cancel();
    } catch {
      // The status line already determines the result.
    }
  }

  private async post<T>(
    path: string,
    body: string,
    // oxlint-disable-next-line typescript/prefer-readonly-parameter-types -- Zod schemas are immutable builders with mutable internal metadata.
    schema: z.ZodType<T>,
  ): Promise<HubResult<T>> {
    const response = await this.send(path, body);

    if (!(response instanceof Response)) return { ok: false, error: response };

    if (response.status !== 200) {
      await this.discard(response);

      return { ok: false, error: statusError(response.status) };
    }

    if (!isJsonResponse(response)) {
      await this.discard(response);

      return { ok: false, error: "protocol" };
    }

    let raw: unknown;

    try {
      raw = JSON.parse(await boundedBody(response));
    } catch {
      return { ok: false, error: "protocol" };
    }

    const parsed = schema.safeParse(raw);

    return parsed.success ? { ok: true, value: parsed.data } : { ok: false, error: "protocol" };
  }

  public status(subject: string): Promise<HubResult<HubStatus>> {
    return this.post("/v1/status", JSON.stringify({ subject }), HubStatusSchema);
  }

  public async start(subject: string): Promise<HubResult<{ readonly authorizationUrl: string }>> {
    const result = await this.post("/v1/start", JSON.stringify({ subject }), HubStartSchema);

    if (!result.ok) return result;

    if (!validAuthorizationUrl(result.value.authorizationUrl, this.hubConfig().hubUrl))
      return { ok: false, error: "protocol" };

    return { ok: true, value: { authorizationUrl: result.value.authorizationUrl } };
  }

  public disconnect(subject: string): Promise<HubResult<{ readonly status: "disconnected" }>> {
    return this.post("/v1/disconnect", JSON.stringify({ subject }), HubDisconnectSchema);
  }

  public upload(
    subject: string,
    exportId: string,
    tcx: string,
    grantId: string,
  ): Promise<HubResult<HubUploadState>> {
    return this.post(
      "/v1/upload",
      JSON.stringify({ subject, exportId, tcx, grantId }),
      HubUploadSchema,
    );
  }

  public poll(subject: string, uploadId: string): Promise<HubResult<HubUploadState>> {
    return this.post("/v1/poll", JSON.stringify({ subject, uploadId }), HubUploadSchema);
  }
}
