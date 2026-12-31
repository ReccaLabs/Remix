-- LES-04/10 (ADR 0010 §6): tenant isolation, minimal grants and lifecycle of tutes and their
-- watermarked student copies. Security review required.
ALTER TABLE public.lesson_tutes ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.lesson_tutes FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON public.lesson_tutes TO remix_app, remix_readonly USING (tenant_id = (SELECT public.app_tenant_id())) WITH CHECK (tenant_id = (SELECT public.app_tenant_id()));
--> statement-breakpoint
CREATE POLICY tenant_owner ON public.lesson_tutes TO remix_owner USING (tenant_id = (SELECT public.app_tenant_id())) WITH CHECK (tenant_id = (SELECT public.app_tenant_id()));
--> statement-breakpoint
REVOKE ALL ON public.lesson_tutes FROM remix_app, remix_readonly, remix_platform, PUBLIC;
--> statement-breakpoint
GRANT SELECT ON public.lesson_tutes TO remix_app, remix_readonly;
--> statement-breakpoint
GRANT INSERT (tenant_id, lesson_id, name, size_bytes, object_key, created_by, created_at) ON public.lesson_tutes TO remix_app;
--> statement-breakpoint
GRANT UPDATE (status, failure, clean_key, submitted_at, deleted_at, original_removed_at, removed_at) ON public.lesson_tutes TO remix_app;
--> statement-breakpoint
ALTER TABLE public.tute_copies ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.tute_copies FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON public.tute_copies TO remix_app, remix_readonly USING (tenant_id = (SELECT public.app_tenant_id())) WITH CHECK (tenant_id = (SELECT public.app_tenant_id()));
--> statement-breakpoint
CREATE POLICY tenant_owner ON public.tute_copies TO remix_owner USING (tenant_id = (SELECT public.app_tenant_id())) WITH CHECK (tenant_id = (SELECT public.app_tenant_id()));
--> statement-breakpoint
REVOKE ALL ON public.tute_copies FROM remix_app, remix_readonly, remix_platform, PUBLIC;
--> statement-breakpoint
GRANT SELECT ON public.tute_copies TO remix_app, remix_readonly;
--> statement-breakpoint
GRANT INSERT (tenant_id, tute_id, student_id, object_key, requested_at) ON public.tute_copies TO remix_app;
--> statement-breakpoint
GRANT UPDATE (requested_at, ready_at) ON public.tute_copies TO remix_app;
--> statement-breakpoint
-- Copies are thrown away after a day, or with their tute.
GRANT DELETE ON public.tute_copies TO remix_app;
--> statement-breakpoint
REVOKE ALL ON TYPE public.tute_status, public.tute_failure FROM PUBLIC;
--> statement-breakpoint
GRANT USAGE ON TYPE public.tute_status, public.tute_failure TO remix_app, remix_readonly;
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.lesson_tutes
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.tute_copies
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
--> statement-breakpoint
-- uploading -> processing -> ready | failed (or uploading -> failed), then the result is frozen. A
-- deleted tute stays deleted; only the storage clean-up may still note its progress.
CREATE FUNCTION public.guard_tute_lifecycle() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF OLD.deleted_at IS NOT NULL AND (NEW.deleted_at IS DISTINCT FROM OLD.deleted_at OR NEW.status <> OLD.status) THEN
    RAISE EXCEPTION 'A deleted tute cannot change' USING ERRCODE = '23514';
  END IF;
  IF OLD.status IN ('ready', 'failed') AND (NEW.status, NEW.failure, NEW.clean_key) IS DISTINCT FROM (OLD.status, OLD.failure, OLD.clean_key) THEN
    RAISE EXCEPTION 'A checked tute cannot change' USING ERRCODE = '23514';
  END IF;
  IF (OLD.status = 'uploading' AND NEW.status = 'ready') OR (OLD.status = 'processing' AND NEW.status = 'uploading') THEN
    RAISE EXCEPTION 'A tute must be checked before it is ready' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.guard_tute_lifecycle() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER guard_tute_lifecycle BEFORE UPDATE ON public.lesson_tutes FOR EACH ROW EXECUTE FUNCTION public.guard_tute_lifecycle();
