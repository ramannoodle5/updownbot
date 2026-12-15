CREATE TABLE "market_settlements" (
	"slug" text PRIMARY KEY NOT NULL,
	"price_to_beat" double precision NOT NULL,
	"final_price" double precision NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL
);
