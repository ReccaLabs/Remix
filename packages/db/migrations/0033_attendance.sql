CREATE TYPE "public"."attendance_source" AS ENUM('zoom', 'gate', 'manual', 'qr');--> statement-breakpoint
CREATE TYPE "public"."attendance_status" AS ENUM('present', 'late', 'left_early', 'absent');--> statement-breakpoint
CREATE TYPE "public"."session_status" AS ENUM('scheduled', 'cancelled');--> statement-breakpoint
CREATE TABLE "attendance" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"student_id" uuid NOT NULL,
	"auto_status" "attendance_status",
	"auto_source" "attendance_source",
	"manual_status" "attendance_status",
	"manual_by" uuid,
	"manual_at" timestamp with time zone,
	"status" "attendance_status" GENERATED ALWAYS AS (coalesce(manual_status, auto_status)) STORED,
	"joined_at" timestamp with time zone,
	"seconds_present" integer,
	"absent_sms_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attendance_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "attendance_auto_together" CHECK (("attendance"."auto_status" is null) = ("attendance"."auto_source" is null) and "attendance"."auto_source" is distinct from 'manual'),
	CONSTRAINT "attendance_manual_together" CHECK (("attendance"."manual_status" is null) = ("attendance"."manual_by" is null) and ("attendance"."manual_status" is null) = ("attendance"."manual_at" is null)),
	CONSTRAINT "attendance_seconds_non_negative" CHECK ("attendance"."seconds_present" >= 0)
);
--> statement-breakpoint
CREATE TABLE "attendance_settings" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"late_after_minutes" smallint DEFAULT 10 NOT NULL,
	"min_present_percent" smallint DEFAULT 75 NOT NULL,
	"absent_sms" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attendance_settings_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "attendance_settings_late_range" CHECK ("attendance_settings"."late_after_minutes" between 0 and 60),
	CONSTRAINT "attendance_settings_percent_range" CHECK ("attendance_settings"."min_present_percent" between 50 and 100)
);
--> statement-breakpoint
CREATE TABLE "class_sessions" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"class_id" uuid NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"duration_minutes" smallint NOT NULL,
	"place" "class_place" NOT NULL,
	"status" "session_status" DEFAULT 'scheduled' NOT NULL,
	"register_closed_at" timestamp with time zone,
	"register_closed_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "class_sessions_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "class_sessions_duration_range" CHECK ("class_sessions"."duration_minutes" between 15 and 600),
	CONSTRAINT "class_sessions_closed_together" CHECK (("class_sessions"."register_closed_at" is null) = ("class_sessions"."register_closed_by" is null))
);
--> statement-breakpoint
ALTER TABLE "attendance" ADD CONSTRAINT "attendance_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance" ADD CONSTRAINT "attendance_session_fk" FOREIGN KEY ("tenant_id","session_id") REFERENCES "public"."class_sessions"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance" ADD CONSTRAINT "attendance_student_fk" FOREIGN KEY ("tenant_id","student_id") REFERENCES "public"."students"("tenant_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance" ADD CONSTRAINT "attendance_manual_by_fk" FOREIGN KEY ("tenant_id","manual_by") REFERENCES "public"."tenant_users"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_settings" ADD CONSTRAINT "attendance_settings_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "class_sessions" ADD CONSTRAINT "class_sessions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "class_sessions" ADD CONSTRAINT "class_sessions_class_fk" FOREIGN KEY ("tenant_id","class_id") REFERENCES "public"."classes"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "class_sessions" ADD CONSTRAINT "class_sessions_closed_by_fk" FOREIGN KEY ("tenant_id","register_closed_by") REFERENCES "public"."tenant_users"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "attendance_tenant_session_student_key" ON "attendance" USING btree ("tenant_id","session_id","student_id");--> statement-breakpoint
CREATE INDEX "attendance_tenant_student_idx" ON "attendance" USING btree ("tenant_id","student_id");--> statement-breakpoint
CREATE UNIQUE INDEX "attendance_settings_tenant_key" ON "attendance_settings" USING btree ("tenant_id");--> statement-breakpoint
CREATE UNIQUE INDEX "class_sessions_tenant_class_start_key" ON "class_sessions" USING btree ("tenant_id","class_id","starts_at") WHERE "class_sessions"."status" <> 'cancelled';--> statement-breakpoint
CREATE INDEX "class_sessions_tenant_class_start_idx" ON "class_sessions" USING btree ("tenant_id","class_id","starts_at");