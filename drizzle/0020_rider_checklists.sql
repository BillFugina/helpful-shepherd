CREATE TABLE "rider_item" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"rider_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"content_enc" text NOT NULL,
	"done" boolean DEFAULT false NOT NULL,
	"done_at" timestamp with time zone,
	"done_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "rider" ADD COLUMN "checklist_status" text DEFAULT 'waiting' NOT NULL;--> statement-breakpoint
ALTER TABLE "rider" ADD COLUMN "checklist_note" text;--> statement-breakpoint
ALTER TABLE "rider" ADD COLUMN "checklist_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "rider_item" ADD CONSTRAINT "rider_item_rider_id_rider_id_fk" FOREIGN KEY ("rider_id") REFERENCES "public"."rider"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "rider_item_rider_id_idx" ON "rider_item" USING btree ("rider_id");;--> statement-breakpoint
-- Riders uploaded before checklists existed: ask for a reading rather than wait for one that never comes.
UPDATE "rider" SET "checklist_status" = 'no_file' WHERE "data" IS NULL;--> statement-breakpoint
UPDATE "rider" SET "checklist_status" = 'failed', "checklist_note" = 'This rider came in before checklists. Press Read again.' WHERE "data" IS NOT NULL;
