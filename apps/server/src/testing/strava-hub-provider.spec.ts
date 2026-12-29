import { createServer } from "node:http";
import { once } from "node:events";
import { z } from "zod";

interface ProviderRequest {
  readonly url?: string | undefined;
  readonly method?: string | undefined;
  readonly headers: { readonly authorization?: string | undefined };
  readonly [Symbol.asyncIterator]: () => AsyncIterator<Uint8Array>;
}

interface ProviderResponse {
  readonly setHeader: (name: string, value: string) => object;
  readonly writeHead: (status: number, headers?: Readonly<Record<string, string>>) => object;
  readonly end: (data: string) => object;
}

export type HubUploadReply =
  | { readonly status: "processing"; readonly uploadId: string }
  | { readonly status: "delivered"; readonly uploadId: string; readonly activityId: string }
  | { readonly status: "error"; readonly uploadId: string };

export interface HubRequestRecord {
  readonly path: string;
  readonly authorization: string;
  readonly body: string;
}

export interface StravaHubControl {
  status:
    | { readonly status: "disconnected" }
    | {
        readonly status: "connected";
        readonly athleteId: string;
        readonly accessExpiresAt: string;
        readonly grantId: string;
      };
  statusHttp: number | null;
  statusHttpAfter: number | null;
  authorizationUrl: string | null;
  startHttp: number | null;
  disconnectHttp: number | null;
  upload: HubUploadReply;
  uploadHttp: number | null;
  poll: HubUploadReply;
  pollHttp: number | null;
}

export class LocalStravaHub {
  public readonly control: StravaHubControl = {
    status: { status: "disconnected" },
    statusHttp: null,
    statusHttpAfter: null,
    authorizationUrl: null,
    startHttp: null,
    disconnectHttp: null,
    upload: { status: "processing", uploadId: "hub-upload-1" },
    uploadHttp: null,
    poll: { status: "processing", uploadId: "hub-upload-1" },
    pollHttp: null,
  };
  public readonly requests: HubRequestRecord[] = [];
  public origin = "";
  private readonly secret: string;
  private statusCalls = 0;
  // oxlint-disable-next-line typescript/prefer-readonly-parameter-types -- Node provides mutable HTTP handles to this adapter.
  private readonly server = createServer((req, res) => {
    this.handle(req, res).catch(() => {
      res.writeHead(500);
      res.end("{}");
    });
  });

  public constructor(secret: string) {
    this.secret = secret;
  }

  public async listen(): Promise<void> {
    this.server.listen(0, "127.0.0.1");
    await once(this.server, "listening");
    this.origin = `http://127.0.0.1:${z.object({ port: z.number() }).parse(this.server.address()).port}`;
  }

  public async close(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>((resolve, reject) => {
      this.server.close((error: Readonly<Error> | undefined) => {
        if (error !== undefined) {
          reject(error);

          return;
        }

        resolve();
      });
    });
  }

  public uploadCalls(): number {
    return this.requests.filter((request) => request.path === "/v1/upload").length;
  }

  public pollCalls(): number {
    return this.requests.filter((request) => request.path === "/v1/poll").length;
  }

  private reply(res: ProviderResponse, body: string): void {
    res.writeHead(200);
    res.end(body);
  }

  private replyHttp(res: ProviderResponse, http: number): boolean {
    if (http === 200) return false;
    res.writeHead(http);
    res.end(JSON.stringify({ error: "error" }));

    return true;
  }

  private respond(res: ProviderResponse, path: string): void {
    switch (path) {
      case "/v1/status": {
        this.statusCalls += 1;

        const afterFailure =
          this.control.statusHttpAfter !== null && this.statusCalls > this.control.statusHttpAfter;

        const http = this.control.statusHttp ?? (afterFailure ? 503 : 200);

        if (!this.replyHttp(res, http)) this.reply(res, JSON.stringify(this.control.status));

        return;
      }

      case "/v1/start":
        if (!this.replyHttp(res, this.control.startHttp ?? 200))
          this.reply(
            res,
            JSON.stringify({
              authorizationUrl:
                this.control.authorizationUrl ?? `${this.origin}/connect?ticket=ticket-1`,
            }),
          );

        return;
      case "/v1/disconnect":
        if (!this.replyHttp(res, this.control.disconnectHttp ?? 200))
          this.reply(res, JSON.stringify({ status: "disconnected" }));

        return;
      case "/v1/upload":
        if (!this.replyHttp(res, this.control.uploadHttp ?? 200))
          this.reply(res, JSON.stringify(this.control.upload));

        return;
      case "/v1/poll":
        if (!this.replyHttp(res, this.control.pollHttp ?? 200))
          this.reply(res, JSON.stringify(this.control.poll));

        return;
      default:
        res.writeHead(404);
        res.end(JSON.stringify({ error: "not found" }));
    }
  }

  private async handle(req: ProviderRequest, res: ProviderResponse): Promise<void> {
    const url = new URL(req.url ?? "/", this.origin);
    const chunks: Buffer[] = [];

    for await (const chunk of req) chunks.push(Buffer.from(chunk));

    const body = Buffer.concat(chunks).toString("utf8");
    const authorization = z.string().parse(req.headers["authorization"] ?? "");
    this.requests.push({ path: url.pathname, authorization, body });
    res.setHeader("Content-Type", "application/json");

    if (req.method !== "POST" || authorization !== `Bearer ${this.secret}`) {
      res.writeHead(401);
      res.end(JSON.stringify({ error: "unauthorized" }));

      return;
    }

    this.respond(res, url.pathname);
  }
}
