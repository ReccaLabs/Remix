CREATE TYPE "public"."live_meeting_state" AS ENUM('pending', 'ready', 'failed');--> statement-breakpoint
CREATE TYPE "public"."live_registrant_state" AS ENUM('registered', 'removing', 'removed');--> statement-breakpoint
CREATE TABLE "live_registrants" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"live_session_id" uuid NOT NULL,
	"student_id" uuid NOT NULL,
	"registrant_id" text,
	"alias" text,
	"link_ciphertext" "bytea",
	"link_nonce" "bytea",
	"key_id" text,
	"state" "live_registrant_state" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "live_registrants_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "live_registrants_link_together" CHECK (("live_registrants"."link_ciphertext" is null) = ("live_registrants"."link_nonce" is null) and ("live_registrants"."link_ciphertext" is null) = ("live_registrants"."key_id" is null)),
	CONSTRAINT "live_registrants_link_only_registered" CHECK (("live_registrants"."state" = 'registered') = ("live_registrants"."link_ciphertext" is not null) and ("live_registrants"."state" <> 'registered' or "live_registrants"."registrant_id" is not null)),
	CONSTRAINT "live_registrants_registrant_length" CHECK (char_length("live_registrants"."registrant_id") between 1 and 200),
	CONSTRAINT "live_registrants_alias_length" CHECK (char_length("live_registrants"."alias") between 1 and 320)
);
--> statement-breakpoint
CREATE TABLE "live_sessions" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"connection_id" uuid,
	"meeting_id" text,
	"meeting_state" "live_meeting_state" DEFAULT 'pending' NOT NULL,
	"meeting_starts_at" timestamp with time zone,
	"meeting_duration" smallint,
	"cancel_reason" text,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "live_sessions_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "live_sessions_meeting_together" CHECK (("live_sessions"."meeting_id" is null and "live_sessions"."connection_id" is null and "live_sessions"."meeting_starts_at" is null and "live_sessions"."meeting_duration" is null and "live_sessions"."meeting_state" <> 'ready')
        or ("live_sessions"."meeting_id" is not null and "live_sessions"."connection_id" is not null and "live_sessions"."meeting_starts_at" is not null and "live_sessions"."meeting_duration" is not null and "live_sessions"."meeting_state" = 'ready')),
	CONSTRAINT "live_sessions_meeting_id_format" CHECK ("live_sessions"."meeting_id" ~ '^[0-9]{1,20}$'),
	CONSTRAINT "live_sessions_reason_length" CHECK (char_length("live_sessions"."cancel_reason") between 1 and 200)
);
--> statement-breakpoint
CREATE TABLE "session_series" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"class_id" uuid NOT NULL,
	"weekday" smallint NOT NULL,
	"start_time" time NOT NULL,
	"duration_minutes" smallint NOT NULL,
	"starts_on" date NOT NULL,
	"until" date,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "session_series_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "session_series_weekday_range" CHECK ("session_series"."weekday" between 1 and 7),
	CONSTRAINT "session_series_duration_range" CHECK ("session_series"."duration_minutes" between 15 and 600)
);
--> statement-breakpoint
ALTER TABLE "class_sessions" ADD COLUMN "series_id" uuid;--> statement-breakpoint
ALTER TABLE "class_sessions" ADD COLUMN "moved_from" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "live_registrants" ADD CONSTRAINT "live_registrants_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "live_registrants" ADD CONSTRAINT "live_registrants_live_session_fk" FOREIGN KEY ("tenant_id","live_session_id") REFERENCES "public"."live_sessions"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "live_registrants" ADD CONSTRAINT "live_registrants_student_fk" FOREIGN KEY ("tenant_id","student_id") REFERENCES "public"."students"("tenant_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "live_sessions" ADD CONSTRAINT "live_sessions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "live_sessions" ADD CONSTRAINT "live_sessions_session_fk" FOREIGN KEY ("tenant_id","session_id") REFERENCES "public"."class_sessions"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "live_sessions" ADD CONSTRAINT "live_sessions_connection_fk" FOREIGN KEY ("tenant_id","connection_id") REFERENCES "public"."zoom_connections"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "live_sessions" ADD CONSTRAINT "live_sessions_created_by_fk" FOREIGN KEY ("tenant_id","created_by") REFERENCES "public"."tenant_users"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session_series" ADD CONSTRAINT "session_series_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session_series" ADD CONSTRAINT "session_series_class_fk" FOREIGN KEY ("tenant_id","class_id") REFERENCES "public"."classes"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session_series" ADD CONSTRAINT "session_series_created_by_fk" FOREIGN KEY ("tenant_id","created_by") REFERENCES "public"."tenant_users"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "live_registrants_tenant_live_student_key" ON "live_registrants" USING btree ("tenant_id","live_session_id","student_id");--> statement-breakpoint
CREATE INDEX "live_registrants_tenant_student_idx" ON "live_registrants" USING btree ("tenant_id","student_id");--> statement-breakpoint
CREATE UNIQUE INDEX "live_sessions_tenant_session_key" ON "live_sessions" USING btree ("tenant_id","session_id");--> statement-breakpoint
CREATE INDEX "session_series_tenant_class_idx" ON "session_series" USING btree ("tenant_id","class_id");--> statement-breakpoint
ALTER TABLE "class_sessions" ADD CONSTRAINT "class_sessions_series_fk" FOREIGN KEY ("tenant_id","series_id") REFERENCES "public"."session_series"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "class_sessions_tenant_class_moved_idx" ON "class_sessions" USING btree ("tenant_id","class_id","moved_from") WHERE "class_sessions"."moved_from" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "class_sessions_tenant_series_slot_key" ON "class_sessions" USING btree ("tenant_id","series_id",coalesce(moved_from, starts_at)) WHERE "class_sessions"."series_id" is not null;