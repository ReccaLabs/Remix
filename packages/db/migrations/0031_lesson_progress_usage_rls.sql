-- LES-09/11 (ADR 0010 §5): tenant isolation and minimal grants of watch progress and daily usage.
ALTER TABLE public.lesson_progress ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.lesson_progress FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON public.lesson_progress TO remix_app, remix_readonly USING (tenant_id = (SELECT public.app_tenant_id())) WITH CHECK (tenant_id = (SELECT public.app_tenant_id()));
--> statement-breakpoint
CREATE POLICY tenant_owner ON public.lesson_progress TO remix_owner USING (tenant_id = (SELECT public.app_tenant_id())) WITH CHECK (tenant_id = (SELECT public.app_tenant_id()));
--> statement-breakpoint
REVOKE ALL ON public.lesson_progress FROM remix_app, remix_readonly, remix_platform, PUBLIC;
--> statement-breakpoint
GRANT SELECT ON public.lesson_progress TO remix_app, remix_readonly;
--> statement-breakpoint
GRANT INSERT (tenant_id, lesson_id, student_id, position_sec, furthest_sec, completed_at) ON public.lesson_progress TO remix_app;
--> statement-breakpoint
GRANT UPDATE (position_sec, furthest_sec, completed_at) ON public.lesson_progress TO remix_app;
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.lesson_progress
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
--> statement-breakpoint
ALTER TABLE public.usage_daily ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.usage_daily FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON public.usage_daily TO remix_app, remix_readonly USING (tenant_id = (SELECT public.app_tenant_id())) WITH CHECK (tenant_id = (SELECT public.app_tenant_id()));
--> statement-breakpoint
CREATE POLICY tenant_owner ON public.usage_daily TO remix_owner USING (tenant_id = (SELECT public.app_tenant_id())) WITH CHECK (tenant_id = (SELECT public.app_tenant_id()));
--> statement-breakpoint
REVOKE ALL ON public.usage_daily FROM remix_app, remix_readonly, remix_platform, PUBLIC;
--> statement-breakpoint
GRANT SELECT ON public.usage_daily TO remix_app, remix_readonly;
--> statement-breakpoint
GRANT INSERT (tenant_id, day, video_delivered_bytes, video_stored_bytes) ON public.usage_daily TO remix_app;
--> statement-breakpoint
GRANT UPDATE (video_delivered_bytes, video_stored_bytes) ON public.usage_daily TO remix_app;
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.usage_daily
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
