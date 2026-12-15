ALTER TABLE "callouts" ADD COLUMN "burst_z" double precision;--> statement-breakpoint
ALTER TABLE "push_subscriptions" ADD COLUMN "min_burst" double precision DEFAULT 1 NOT NULL;