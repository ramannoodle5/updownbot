CREATE TABLE "bars_1m" (
	"t" integer PRIMARY KEY NOT NULL,
	"o" double precision NOT NULL,
	"h" double precision NOT NULL,
	"l" double precision NOT NULL,
	"c" double precision NOT NULL,
	"buy_vol" double precision NOT NULL,
	"sell_vol" double precision NOT NULL
);
--> statement-breakpoint
CREATE TABLE "bars_1s" (
	"t" integer PRIMARY KEY NOT NULL,
	"o" double precision NOT NULL,
	"h" double precision NOT NULL,
	"l" double precision NOT NULL,
	"c" double precision NOT NULL,
	"buy_vol" double precision NOT NULL,
	"sell_vol" double precision NOT NULL
);
--> statement-breakpoint
CREATE TABLE "callout_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"callout_id" text NOT NULL,
	"type" text NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"value" double precision NOT NULL
);
--> statement-breakpoint
CREATE TABLE "callouts" (
	"id" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"slug" text NOT NULL,
	"window_start" integer NOT NULL,
	"window_end" integer NOT NULL,
	"published_at" timestamp with time zone NOT NULL,
	"direction" text NOT NULL,
	"grade" text NOT NULL,
	"p" double precision NOT NULL,
	"agree" double precision NOT NULL,
	"reasons" jsonb NOT NULL,
	"ask_at_publish" double precision NOT NULL,
	"max_price" double precision NOT NULL,
	"edge" double precision NOT NULL,
	"price_to_beat" double precision NOT NULL,
	"model_version" text NOT NULL,
	"votes" jsonb NOT NULL,
	"entry_fill" double precision,
	"entry_fill_at" timestamp with time zone,
	"outcome" text,
	"resolved_at" timestamp with time zone,
	"pnl_usd" double precision,
	"public" boolean NOT NULL
);
--> statement-breakpoint
CREATE TABLE "daily_hashes" (
	"day" date PRIMARY KEY NOT NULL,
	"prev_hash" text NOT NULL,
	"hash" text NOT NULL,
	"count" integer NOT NULL,
	"github_url" text
);
--> statement-breakpoint
CREATE TABLE "engine_state" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "hidden_signals" (
	"id" serial PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"slug" text NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"direction" text NOT NULL,
	"grade" text NOT NULL,
	"p" double precision NOT NULL,
	"agree" double precision NOT NULL,
	"edge" double precision,
	"reason" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "profiles" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"plan" text DEFAULT 'free' NOT NULL,
	"plan_until" timestamp with time zone,
	"stripe_customer_id" text
);
--> statement-breakpoint
CREATE TABLE "push_subscriptions" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"endpoint" text NOT NULL,
	"keys" jsonb NOT NULL,
	"a_plus_only" boolean DEFAULT false NOT NULL,
	CONSTRAINT "push_subscriptions_endpoint_unique" UNIQUE("endpoint")
);
--> statement-breakpoint
CREATE TABLE "scalp_results" (
	"callout_id" text NOT NULL,
	"rule_id" text NOT NULL,
	"entry" double precision NOT NULL,
	"exit" double precision NOT NULL,
	"reason" text NOT NULL,
	"pnl_usd" double precision NOT NULL,
	CONSTRAINT "scalp_results_callout_id_rule_id_pk" PRIMARY KEY("callout_id","rule_id")
);
--> statement-breakpoint
CREATE INDEX "callouts_published_at_idx" ON "callouts" USING btree ("published_at");--> statement-breakpoint
CREATE INDEX "callouts_pending_idx" ON "callouts" USING btree ("window_end");