CREATE TABLE "lesson_progress" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"lesson_id" uuid NOT NULL,
	"student_id" uuid NOT NULL,
	"position_sec" integer DEFAULT 0 NOT NULL,
	"furthest_sec" integer DEFAULT 0 NOT NULL,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "lesson_progress_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "lesson_progress_one_per_student" UNIQUE("tenant_id","lesson_id","student_id"),
	CONSTRAINT "lesson_progress_position" CHECK (0 <= "lesson_progress"."position_sec" and "lesson_progress"."position_sec" <= "lesson_progress"."furthest_sec" and "lesson_progress"."furthest_sec" <= 86400)
);
--> statement-breakpoint
CREATE TABLE "usage_daily" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"day" date NOT NULL,
	"video_delivered_bytes" bigint,
	"video_stored_bytes" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "usage_daily_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "usage_daily_tenant_day_key" UNIQUE("tenant_id","day"),
	CONSTRAINT "usage_daily_delivered_safe" CHECK ("usage_daily"."video_delivered_bytes" between 0 and 9007199254740991),
	CONSTRAINT "usage_daily_stored_safe" CHECK ("usage_daily"."video_stored_bytes" between 0 and 9007199254740991)
);
--> statement-breakpoint
ALTER TABLE "lesson_progress" ADD CONSTRAINT "lesson_progress_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lesson_progress" ADD CONSTRAINT "lesson_progress_lesson_fk" FOREIGN KEY ("tenant_id","lesson_id") REFERENCES "public"."lessons"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lesson_progress" ADD CONSTRAINT "lesson_progress_student_fk" FOREIGN KEY ("tenant_id","student_id") REFERENCES "public"."students"("tenant_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_daily" ADD CONSTRAINT "usage_daily_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "lesson_progress_recent_idx" ON "lesson_progress" USING btree ("tenant_id","student_id","updated_at");