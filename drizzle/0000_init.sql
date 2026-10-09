CREATE TYPE "public"."apns_environment" AS ENUM('production', 'sandbox');--> statement-breakpoint
CREATE TYPE "public"."attestation_result" AS ENUM('verified', 'failed', 'missing', 'unverified', 'skipped');--> statement-breakpoint
CREATE TYPE "public"."device_platform" AS ENUM('ios', 'android');--> statement-breakpoint
CREATE TYPE "public"."push_provider" AS ENUM('apns', 'fcm');--> statement-breakpoint
CREATE TYPE "public"."revoke_reason" AS ENUM('replaced', 'deleted', 'unregistered');--> statement-breakpoint
CREATE TYPE "public"."send_outcome" AS ENUM('ok', 'unregistered', 'rate_limited', 'transient', 'rejected');--> statement-breakpoint
CREATE TYPE "public"."server_status" AS ENUM('active', 'blocked');--> statement-breakpoint
CREATE TYPE "public"."stats_kind" AS ENUM('poke', 'test', 'invalid');--> statement-breakpoint
CREATE TYPE "public"."stats_provider" AS ENUM('apns', 'fcm', 'none');--> statement-breakpoint
CREATE TYPE "public"."user_role" AS ENUM('user', 'admin');--> statement-breakpoint
CREATE TABLE "account" (
	"id" text PRIMARY KEY NOT NULL,
	"issuer" text,
	"account_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"user_id" text NOT NULL,
	"access_token" text,
	"refresh_token" text,
	"id_token" text,
	"access_token_expires_at" timestamp with time zone,
	"refresh_token_expires_at" timestamp with time zone,
	"scope" text,
	"password" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "admin_audit_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"admin_id" text,
	"admin_email" text NOT NULL,
	"action" text NOT NULL,
	"target_type" text NOT NULL,
	"target_id" text,
	"detail" jsonb
);
--> statement-breakpoint
CREATE TABLE "app_attest_key" (
	"key_id" text PRIMARY KEY NOT NULL,
	"public_key" text NOT NULL,
	"sign_count" bigint DEFAULT 0 NOT NULL,
	"app_id" text NOT NULL,
	"environment" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "device" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider" "push_provider" NOT NULL,
	"platform" "device_platform" NOT NULL,
	"token" text NOT NULL,
	"environment" "apns_environment",
	"app_id" text NOT NULL,
	"attestation_type" text,
	"attestation_result" "attestation_result" NOT NULL,
	"attestation_detail" text,
	"attested_at" timestamp with time zone,
	"app_attest_key_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_registered_at" timestamp with time zone DEFAULT now() NOT NULL,
	"invalidated_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "registration" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"token_hash" text NOT NULL,
	"device_id" uuid NOT NULL,
	"server_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_sent_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"revoked_reason" "revoke_reason",
	CONSTRAINT "registration_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "relay_setting" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text
);
--> statement-breakpoint
CREATE TABLE "send_stats_daily" (
	"server_id" text NOT NULL,
	"day" date NOT NULL,
	"kind" "stats_kind" NOT NULL,
	"provider" "stats_provider" NOT NULL,
	"outcome" "send_outcome" NOT NULL,
	"count" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "send_stats_daily_server_id_day_kind_provider_outcome_pk" PRIMARY KEY("server_id","day","kind","provider","outcome")
);
--> statement-breakpoint
CREATE TABLE "send_stats_hourly" (
	"server_id" text NOT NULL,
	"hour" timestamp with time zone NOT NULL,
	"kind" "stats_kind" NOT NULL,
	"provider" "stats_provider" NOT NULL,
	"outcome" "send_outcome" NOT NULL,
	"count" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "send_stats_hourly_server_id_hour_kind_provider_outcome_pk" PRIMARY KEY("server_id","hour","kind","provider","outcome")
);
--> statement-breakpoint
CREATE TABLE "server" (
	"id" text PRIMARY KEY NOT NULL,
	"public_key" text NOT NULL,
	"name" text,
	"public_url" text,
	"version" text,
	"status" "server_status" DEFAULT 'active' NOT NULL,
	"blocked_at" timestamp with time zone,
	"blocked_reason" text,
	"note" text,
	"limit_per_registration_per_day" integer,
	"limit_per_server_per_day" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "server_public_key_unique" UNIQUE("public_key"),
	CONSTRAINT "server_id_format" CHECK ("server"."id" ~ '^srv_[a-z2-7]{26}$'),
	CONSTRAINT "server_limit_overrides_positive" CHECK (("server"."limit_per_registration_per_day" IS NULL OR "server"."limit_per_registration_per_day" > 0)
        AND ("server"."limit_per_server_per_day" IS NULL OR "server"."limit_per_server_per_day" > 0))
);
--> statement-breakpoint
CREATE TABLE "session" (
	"id" text PRIMARY KEY NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"token" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"user_id" text NOT NULL,
	CONSTRAINT "session_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "usage_daily" (
	"subject" text NOT NULL,
	"day" date NOT NULL,
	"count" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "usage_daily_subject_day_pk" PRIMARY KEY("subject","day")
);
--> statement-breakpoint
CREATE TABLE "used_challenge" (
	"challenge" text PRIMARY KEY NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "user" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"email_verified" boolean DEFAULT false NOT NULL,
	"image" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"role" "user_role" DEFAULT 'user' NOT NULL,
	CONSTRAINT "user_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "verification" (
	"id" text PRIMARY KEY NOT NULL,
	"identifier" text NOT NULL,
	"value" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "account" ADD CONSTRAINT "account_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "admin_audit_log" ADD CONSTRAINT "admin_audit_log_admin_id_user_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "registration" ADD CONSTRAINT "registration_device_id_device_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."device"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "registration" ADD CONSTRAINT "registration_server_id_server_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."server"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "relay_setting" ADD CONSTRAINT "relay_setting_updated_by_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "send_stats_daily" ADD CONSTRAINT "send_stats_daily_server_id_server_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."server"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "send_stats_hourly" ADD CONSTRAINT "send_stats_hourly_server_id_server_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."server"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session" ADD CONSTRAINT "session_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "admin_audit_log_at_idx" ON "admin_audit_log" USING btree ("at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "device_provider_token_key" ON "device" USING btree ("provider","token");--> statement-breakpoint
CREATE INDEX "device_invalidated_idx" ON "device" USING btree ("invalidated_at");--> statement-breakpoint
CREATE UNIQUE INDEX "registration_active_pair_key" ON "registration" USING btree ("device_id","server_id") WHERE "registration"."revoked_at" IS NULL;--> statement-breakpoint
CREATE INDEX "registration_server_idx" ON "registration" USING btree ("server_id","revoked_at");--> statement-breakpoint
CREATE INDEX "registration_revoked_idx" ON "registration" USING btree ("revoked_at");--> statement-breakpoint
CREATE INDEX "send_stats_daily_day_idx" ON "send_stats_daily" USING btree ("day");--> statement-breakpoint
CREATE INDEX "send_stats_hourly_hour_idx" ON "send_stats_hourly" USING btree ("hour");--> statement-breakpoint
CREATE INDEX "usage_daily_day_idx" ON "usage_daily" USING btree ("day");