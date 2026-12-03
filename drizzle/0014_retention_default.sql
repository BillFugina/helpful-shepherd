ALTER TABLE "document_settings" ALTER COLUMN "retention_years" SET DEFAULT 4;--> statement-breakpoint
-- The old three-year default was only ever a starting guess. Move it to four
-- unless Finance confirmed a figure or someone already chose another one.
UPDATE "document_settings" SET "retention_years" = 4 WHERE "retention_years" = 3 AND "retention_confirmed" = false;
