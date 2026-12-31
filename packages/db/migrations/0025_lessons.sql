CREATE TYPE "public"."lesson_access" AS ENUM('paid', 'free');--> statement-breakpoint
CREATE TYPE "public"."lesson_source" AS ENUM('video', 'youtube', 'pdf');--> statement-breakpoint
CREATE TYPE "public"."lesson_status" AS ENUM('uploading', 'processing', 'ready', 'failed');--> statement-breakpoint
CREATE TABLE "lessons" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"class_id" uuid NOT NULL,
	"month" date NOT NULL,
	"title" text NOT NULL,
	"notes" text,
	"source" "lesson_source" NOT NULL,
	"access" "lesson_access" NOT NULL,
	"status" "lesson_status" NOT NULL,
	"release_at" timestamp with time zone NOT NULL,
	"youtube_id" text,
	"video_id" uuid,
	"duration_sec" integer,
	"created_by" uuid NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "lessons_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "lessons_month_first_day" CHECK (extract(day from "lessons"."month") = 1),
	CONSTRAINT "lessons_title_length" CHECK (char_length("lessons"."title") between 1 and 120),
	CONSTRAINT "lessons_notes_length" CHECK (char_length("lessons"."notes") <= 4000),
	CONSTRAINT "lessons_duration_non_negative" CHECK ("lessons"."duration_sec" >= 0),
	CONSTRAINT "lessons_youtube_is_free" CHECK (case when "lessons"."source" = 'youtube'
        then "lessons"."access" = 'free' and "lessons"."status" = 'ready' and "lessons"."youtube_id" is not null and "lessons"."youtube_id" ~ '^[A-Za-z0-9_-]{11}$'
        else "lessons"."youtube_id" is null end),
	CONSTRAINT "lessons_video_source" CHECK ("lessons"."video_id" is null or "lessons"."source" = 'video'),
	CONSTRAINT "lessons_ready_video_has_id" CHECK ("lessons"."source" <> 'video' or "lessons"."status" <> 'ready' or "lessons"."video_id" is not null)
);
--> statement-breakpoint
ALTER TABLE "lessons" ADD CONSTRAINT "lessons_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lessons" ADD CONSTRAINT "lessons_class_fk" FOREIGN KEY ("tenant_id","class_id") REFERENCES "public"."classes"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lessons" ADD CONSTRAINT "lessons_created_by_fk" FOREIGN KEY ("tenant_id","created_by") REFERENCES "public"."tenant_users"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "lessons_tenant_video_key" ON "lessons" USING btree ("tenant_id","video_id");--> statement-breakpoint
CREATE INDEX "lessons_tenant_class_month_idx" ON "lessons" USING btree ("tenant_id","class_id","month") WHERE "lessons"."deleted_at" is null;