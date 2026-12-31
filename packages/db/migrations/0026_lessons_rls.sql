-- LES-01…05 (ADR 0010): tenant isolation, minimal grants and the delete rule of lessons.
ALTER TABLE public.lessons ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.lessons FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON public.lessons TO remix_app, remix_readonly USING (tenant_id = (SELECT public.app_tenant_id())) WITH CHECK (tenant_id = (SELECT public.app_tenant_id()));
--> statement-breakpoint
CREATE POLICY tenant_owner ON public.lessons TO remix_owner USING (tenant_id = (SELECT public.app_tenant_id())) WITH CHECK (tenant_id = (SELECT public.app_tenant_id()));
--> statement-breakpoint
REVOKE ALL ON public.lessons FROM remix_app, remix_readonly, remix_platform, PUBLIC;
--> statement-breakpoint
GRANT SELECT ON public.lessons TO remix_app, remix_readonly;
--> statement-breakpoint
GRANT INSERT (tenant_id, class_id, month, title, notes, source, access, status, release_at, youtube_id, video_id, duration_sec, created_by) ON public.lessons TO remix_app;
--> statement-breakpoint
-- The class, the source and the provider id are fixed: they decide who paid and what plays.
GRANT UPDATE (month, title, notes, access, status, release_at, duration_sec, deleted_at) ON public.lessons TO remix_app;
--> statement-breakpoint
REVOKE ALL ON TYPE public.lesson_source, public.lesson_access, public.lesson_status FROM PUBLIC;
--> statement-breakpoint
GRANT USAGE ON TYPE public.lesson_source, public.lesson_access, public.lesson_status TO remix_app, remix_readonly;
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.lessons
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
--> statement-breakpoint
CREATE FUNCTION public.guard_lesson_deleted() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF OLD.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'A deleted lesson cannot change' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.guard_lesson_deleted() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER guard_lesson_deleted BEFORE UPDATE ON public.lessons FOR EACH ROW EXECUTE FUNCTION public.guard_lesson_deleted();
