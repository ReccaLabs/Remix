CREATE TYPE "public"."tute_failure" AS ENUM('unreadable', 'password', 'too_complex', 'not_uploaded');--> statement-breakpoint
CREATE TYPE "public"."tute_status" AS ENUM('uploading', 'processing', 'ready', 'failed');--> statement-breakpoint
CREATE TABLE "lesson_tutes" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"lesson_id" uuid NOT NULL,
	"name" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"status" "tute_status" DEFAULT 'uploading' NOT NULL,
	"failure" "tute_failure",
	"object_key" text NOT NULL,
	"clean_key" text,
	"submitted_at" timestamp with time zone,
	"created_by" uuid NOT NULL,
	"deleted_at" timestamp with time zone,
	"original_removed_at" timestamp with time zone,
	"removed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "lesson_tutes_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "lesson_tutes_tenant_object_key" UNIQUE("tenant_id","object_key"),
	CONSTRAINT "lesson_tutes_name_length" CHECK (char_length("lesson_tutes"."name") between 1 and 120),
	CONSTRAINT "lesson_tutes_size" CHECK ("lesson_tutes"."size_bytes" between 1 and 52428800),
	CONSTRAINT "lesson_tutes_object_tenant_prefix" CHECK ("lesson_tutes"."object_key" like "lesson_tutes"."tenant_id"::text || '/%'),
	CONSTRAINT "lesson_tutes_clean_tenant_prefix" CHECK ("lesson_tutes"."clean_key" is null or ("lesson_tutes"."clean_key" like "lesson_tutes"."tenant_id"::text || '/%' and "lesson_tutes"."clean_key" <> "lesson_tutes"."object_key")),
	CONSTRAINT "lesson_tutes_ready_state" CHECK (("lesson_tutes"."status" = 'ready') = ("lesson_tutes"."clean_key" is not null)),
	CONSTRAINT "lesson_tutes_failed_state" CHECK (("lesson_tutes"."status" = 'failed') = ("lesson_tutes"."failure" is not null)),
	CONSTRAINT "lesson_tutes_removed_state" CHECK ("lesson_tutes"."removed_at" is null or "lesson_tutes"."deleted_at" is not null)
);
--> statement-breakpoint
CREATE TABLE "tute_copies" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"tute_id" uuid NOT NULL,
	"student_id" uuid NOT NULL,
	"object_key" text NOT NULL,
	"requested_at" timestamp with time zone NOT NULL,
	"ready_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tute_copies_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "tute_copies_one_per_student" UNIQUE("tenant_id","tute_id","student_id"),
	CONSTRAINT "tute_copies_tenant_object_key" UNIQUE("tenant_id","object_key"),
	CONSTRAINT "tute_copies_object_tenant_prefix" CHECK ("tute_copies"."object_key" like "tute_copies"."tenant_id"::text || '/%')
);
--> statement-breakpoint
ALTER TABLE "lesson_tutes" ADD CONSTRAINT "lesson_tutes_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lesson_tutes" ADD CONSTRAINT "lesson_tutes_lesson_fk" FOREIGN KEY ("tenant_id","lesson_id") REFERENCES "public"."lessons"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lesson_tutes" ADD CONSTRAINT "lesson_tutes_created_by_fk" FOREIGN KEY ("tenant_id","created_by") REFERENCES "public"."tenant_users"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tute_copies" ADD CONSTRAINT "tute_copies_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tute_copies" ADD CONSTRAINT "tute_copies_tute_fk" FOREIGN KEY ("tenant_id","tute_id") REFERENCES "public"."lesson_tutes"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tute_copies" ADD CONSTRAINT "tute_copies_student_fk" FOREIGN KEY ("tenant_id","student_id") REFERENCES "public"."students"("tenant_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "lesson_tutes_one_per_lesson" ON "lesson_tutes" USING btree ("tenant_id","lesson_id") WHERE "lesson_tutes"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "lesson_tutes_open_work_idx" ON "lesson_tutes" USING btree ("tenant_id","created_at") WHERE "lesson_tutes"."original_removed_at" is null or ("lesson_tutes"."deleted_at" is not null and "lesson_tutes"."removed_at" is null);--> statement-breakpoint
CREATE INDEX "tute_copies_requested_idx" ON "tute_copies" USING btree ("tenant_id","requested_at");