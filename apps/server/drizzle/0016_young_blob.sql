CREATE TABLE `strava_hub_deliveries` (
	`delivery_id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`ride_id` text NOT NULL,
	`authority` text NOT NULL,
	`progress` text NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "strava_hub_delivery_authority_kind" CHECK(json_valid(authority) AND COALESCE(json_extract(authority,'$.kind') IN ('consented','stopped'),0)),
	CONSTRAINT "strava_hub_delivery_progress_kind" CHECK(json_valid(progress) AND COALESCE(json_extract(progress,'$.kind') IN ('queued','submitting','submission_unknown','processing','delivered','submission_rejected','processing_rejected'),0)),
	CONSTRAINT "strava_hub_delivery_own_ride" CHECK(COALESCE(json_extract(authority,'$.consent.rideId') = ride_id AND json_type(authority,'$.consent') = 'object',0))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `strava_hub_deliveries_owner_ride` ON `strava_hub_deliveries` (`user_id`,`ride_id`);
--> statement-breakpoint
CREATE TRIGGER `strava_hub_deliveries_reject_deleted_owner_insert` BEFORE INSERT ON `strava_hub_deliveries`
WHEN EXISTS (SELECT 1 FROM `users` WHERE `users`.`id` = NEW.`user_id` AND `users`.`deleted_at` IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'account is deleted'); END;
--> statement-breakpoint
CREATE TRIGGER `strava_hub_deliveries_reject_deleted_owner_update` BEFORE UPDATE ON `strava_hub_deliveries`
WHEN EXISTS (SELECT 1 FROM `users` WHERE `users`.`id` = NEW.`user_id` AND `users`.`deleted_at` IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'account is deleted'); END;