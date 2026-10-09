ALTER TABLE "device" ALTER COLUMN "attestation_result" DROP NOT NULL;--> statement-breakpoint
-- Android is never attested (protocol C22): clear what Play Integrity recorded.
UPDATE "device" SET "attestation_result" = NULL, "attestation_type" = NULL, "attestation_detail" = NULL, "attested_at" = NULL WHERE "platform" = 'android';
