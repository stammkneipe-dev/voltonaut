import { randomUUID } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import { and, asc, eq, sql } from "drizzle-orm";
import { StravaProgressSchema } from "@voltonaut/shared";
import type { StravaConsent, StravaProgress } from "@voltonaut/shared";
import { DRIZZLE } from "../database/drizzle.provider.js";
import type { ServerDatabase } from "../database/drizzle.provider.js";
import { STRAVA_TABLES } from "./strava.schema.js";
import type { StravaTables } from "./strava.schema.js";
import { parseDelivery } from "./strava.delivery-state.js";
import type { OwnedDelivery, SubmittingDelivery } from "./strava.delivery-state.js";

/** Durable hub-mode export state. Rows never trigger an automatic resend. */
@Injectable()
export class StravaHubStore {
  public constructor(
    // oxlint-disable-next-line typescript/prefer-readonly-parameter-types -- Drizzle owns the mutable connection.
    @Inject(DRIZZLE) private readonly db: ServerDatabase,
    // oxlint-disable-next-line typescript/prefer-readonly-parameter-types -- Drizzle metadata passes unchanged through DI.
    @Inject(STRAVA_TABLES) private readonly tables: StravaTables,
  ) {}

  public own(userId: string, rideId: string): OwnedDelivery | undefined {
    const table = this.tables.hubDeliveries;

    const row = this.db
      .select()
      .from(table)
      .where(and(eq(table.userId, userId), eq(table.rideId, rideId)))
      .get();

    return row === undefined ? undefined : parseDelivery(row);
  }

  public list(userId: string): readonly OwnedDelivery[] {
    const table = this.tables.hubDeliveries;

    return this.db
      .select()
      .from(table)
      .where(eq(table.userId, userId))
      .orderBy(asc(table.rideId))
      .all()
      .map((row) => parseDelivery(row));
  }

  public enqueue(userId: string, consent: StravaConsent, nowMs: number): OwnedDelivery {
    return this.db.transaction(
      () => {
        const existing = this.own(userId, consent.rideId);

        if (existing !== undefined) return existing;

        const delivery: OwnedDelivery = {
          userId,
          deliveryId: randomUUID(),
          rideId: consent.rideId,
          authority: { kind: "consented", consent, consentedAtMs: nowMs },
          progress: { kind: "queued", notBeforeMs: nowMs },
        };

        this.db
          .insert(this.tables.hubDeliveries)
          .values({
            ...delivery,
            authority: JSON.stringify(delivery.authority),
            progress: JSON.stringify(delivery.progress),
          })
          .run();

        return delivery;
      },
      { behavior: "immediate" },
    );
  }

  /** An expired submitting lease becomes permanently unknown; it is never dispatched again. */
  public recover(nowMs: number): void {
    const table = this.tables.hubDeliveries;

    const due = this.db
      .select()
      .from(table)
      .where(
        sql`json_extract(${table.progress}, '$.kind') = 'submitting' AND json_extract(${table.progress}, '$.leaseUntilMs') <= ${nowMs}`,
      )
      .limit(100)
      .all()
      .map((row) => parseDelivery(row));

    for (const job of due)
      if (job.progress.kind === "submitting")
        this.transition(job, {
          kind: "submission_unknown",
          attemptId: job.progress.attemptId,
          reason: "crash",
        });
  }

  public beginSubmit(
    userId: string,
    rideId: string,
    attemptId: string,
    consent: StravaConsent,
    nowMs: number,
  ): SubmittingDelivery | undefined {
    return this.db.transaction(
      (): SubmittingDelivery | undefined => {
        this.recover(nowMs);
        const job = this.own(userId, rideId);

        if (
          job?.progress.kind !== "queued" ||
          job.authority.kind !== "consented" ||
          JSON.stringify(job.authority.consent) !== JSON.stringify(consent)
        )
          return undefined;

        const progress: StravaProgress = {
          kind: "submitting",
          attemptId,
          startedAtMs: nowMs,
          leaseUntilMs: nowMs + 30_000,
        };

        return this.transition(job, progress) ? { ...job, progress } : undefined;
      },
      { behavior: "immediate" },
    );
  }

  public advance(job: OwnedDelivery, next: StravaProgress): OwnedDelivery | undefined {
    return this.transition(job, next) ? this.own(job.userId, job.rideId) : undefined;
  }

  public stopAll(
    userId: string,
    reason: "disconnect" | "credentials" | "policy",
    nowMs: number,
  ): void {
    const table = this.tables.hubDeliveries;
    this.db.transaction(
      () => {
        for (const row of this.db.select().from(table).where(eq(table.userId, userId)).all()) {
          const delivery = parseDelivery(row);

          if (delivery.authority.kind !== "consented") continue;

          const authority = {
            kind: "stopped" as const,
            consent: delivery.authority.consent,
            stoppedAtMs: nowMs,
            reason,
          };

          this.db
            .update(table)
            .set({ authority: JSON.stringify(authority) })
            .where(
              and(
                eq(table.deliveryId, delivery.deliveryId),
                eq(table.authority, JSON.stringify(delivery.authority)),
              ),
            )
            .run();
        }
      },
      { behavior: "immediate" },
    );
  }

  public deleteOwn(userId: string): void {
    this.db
      .delete(this.tables.hubDeliveries)
      .where(eq(this.tables.hubDeliveries.userId, userId))
      .run();
  }

  private transition(job: OwnedDelivery, progress: StravaProgress): boolean {
    const table = this.tables.hubDeliveries;

    return (
      this.db
        .update(table)
        .set({ progress: JSON.stringify(StravaProgressSchema.parse(progress)) })
        .where(
          and(
            eq(table.deliveryId, job.deliveryId),
            eq(table.progress, JSON.stringify(job.progress)),
            eq(table.authority, JSON.stringify(job.authority)),
          ),
        )
        .run().changes === 1
    );
  }
}
