CREATE TABLE "lesson_videos" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"video_id" uuid NOT NULL,
	"size_bytes" bigint,
	"removed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "lesson_videos_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "lesson_videos_tenant_video_key" UNIQUE("tenant_id","video_id"),
	CONSTRAINT "lesson_videos_size_safe" CHECK ("lesson_videos"."size_bytes" between 0 and 9007199254740991)
);
--> statement-breakpoint
ALTER TABLE "tenant_settings" ADD COLUMN "video_collection_id" uuid;--> statement-breakpoint
ALTER TABLE "lesson_videos" ADD CONSTRAINT "lesson_videos_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lesson_videos" ADD CONSTRAINT "lesson_videos_lesson_fk" FOREIGN KEY ("tenant_id","video_id") REFERENCES "public"."lessons"("tenant_id","video_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- LES-02 (ADR 0010 §3): access rules of the provider videos. Security review required.
GRANT UPDATE (video_collection_id) ON public.tenant_settings TO remix_app;
--> statement-breakpoint
-- Enabled but not FORCED, like tenant_domains: video_tenants() below reads it as the owner before a
-- tenant is known. The app roles are bound by the policy as everywhere else.
ALTER TABLE public.lesson_videos ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON public.lesson_videos TO remix_app, remix_readonly USING (tenant_id = (SELECT public.app_tenant_id())) WITH CHECK (tenant_id = (SELECT public.app_tenant_id()));
--> statement-breakpoint
REVOKE ALL ON public.lesson_videos FROM remix_app, remix_readonly, remix_platform, PUBLIC;
--> statement-breakpoint
GRANT SELECT ON public.lesson_videos TO remix_app, remix_readonly;
--> statement-breakpoint
GRANT INSERT (tenant_id, video_id) ON public.lesson_videos TO remix_app;
--> statement-breakpoint
GRANT UPDATE (size_bytes, removed_at) ON public.lesson_videos TO remix_app;
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.lesson_videos
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
--> statement-breakpoint
-- The provider's webhook names a video and nothing else. Returns the tenant id only; everything
-- after that runs inside withTenant.
CREATE FUNCTION public.video_tenants(p_video_id uuid) RETURNS TABLE (tenant_id uuid)
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
 SELECT v.tenant_id FROM public.lesson_videos v WHERE v.video_id = p_video_id AND v.removed_at IS NULL
 $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.video_tenants(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.video_tenants(uuid) TO remix_app;
