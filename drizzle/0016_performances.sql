CREATE TABLE "performance" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"production_id" uuid NOT NULL,
	"performs_on" date NOT NULL,
	"starts_at" time NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "performance" ADD CONSTRAINT "performance_production_id_production_id_fk" FOREIGN KEY ("production_id") REFERENCES "public"."production"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "performance_production_id_idx" ON "performance" USING btree ("production_id","performs_on","starts_at");--> statement-breakpoint
ALTER TABLE "production" ADD COLUMN "rehearsal_start_time" time;--> statement-breakpoint
-- Carry over any first call time that reads as a clock time ("10:00 AM",
-- "10am", "19:30"); anything else was free text and is dropped with the column.
UPDATE "production" SET "rehearsal_start_time" = (
	CASE
		WHEN m[3] IS NULL THEN make_time(m[1]::int, coalesce(m[2], '0')::int, 0)
		WHEN upper(m[3]) LIKE 'P%' THEN make_time((m[1]::int % 12) + 12, coalesce(m[2], '0')::int, 0)
		ELSE make_time(m[1]::int % 12, coalesce(m[2], '0')::int, 0)
	END
)
FROM (
	SELECT "id" AS pid, regexp_match(trim("rehearsal_call_time"), '^(\d{1,2})(?::(\d{2}))?\s*([AaPp]\.?[Mm]\.?)?$') AS m
	FROM "production"
) parsed
WHERE parsed.pid = "production"."id"
	AND parsed.m IS NOT NULL
	AND (parsed.m[3] IS NOT NULL OR parsed.m[2] IS NOT NULL)
	AND parsed.m[1]::int BETWEEN (CASE WHEN parsed.m[3] IS NULL THEN 0 ELSE 1 END) AND (CASE WHEN parsed.m[3] IS NULL THEN 23 ELSE 12 END)
	AND coalesce(parsed.m[2], '0')::int < 60;--> statement-breakpoint
ALTER TABLE "production" DROP CONSTRAINT "production_venue_numbers_positive";--> statement-breakpoint
ALTER TABLE "production" ADD CONSTRAINT "production_venue_numbers_positive" CHECK (coalesce("production"."venue_capacity", 1) > 0 and coalesce("production"."top_ticket_cents", 0) >= 0);--> statement-breakpoint
ALTER TABLE "production" DROP COLUMN "performance_schedule";--> statement-breakpoint
ALTER TABLE "production" DROP COLUMN "scheduled_performances";--> statement-breakpoint
ALTER TABLE "production" DROP COLUMN "rehearsal_call_time";
