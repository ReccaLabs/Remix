-- LIV-02/03/05 (ADR 0011 §5-7): tenant isolation and minimal grants of the weekly repeat, live
-- sessions and registrations, and what 5-C may now change on a class session. Security review
-- required. Nothing here is ever deleted by the app. No host link has a column anywhere.
ALTER TABLE public.session_series ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.session_series FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON public.session_series TO remix_app, remix_readonly USING (tenant_id = (SELECT public.app_tenant_id())) WITH CHECK (tenant_id = (SELECT public.app_tenant_id()));
--> statement-breakpoint
CREATE POLICY tenant_owner ON public.session_series TO remix_owner USING (tenant_id = (SELECT public.app_tenant_id())) WITH CHECK (tenant_id = (SELECT public.app_tenant_id()));
--> statement-breakpoint
REVOKE ALL ON public.session_series FROM remix_app, remix_readonly, remix_platform, PUBLIC;
--> statement-breakpoint
GRANT SELECT ON public.session_series TO remix_app, remix_readonly;
--> statement-breakpoint
GRANT INSERT (tenant_id, class_id, weekday, start_time, duration_minutes, starts_on, until, created_by) ON public.session_series TO remix_app;
--> statement-breakpoint
GRANT UPDATE (until) ON public.session_series TO remix_app;
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.session_series
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
--> statement-breakpoint
ALTER TABLE public.live_sessions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.live_sessions FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON public.live_sessions TO remix_app, remix_readonly USING (tenant_id = (SELECT public.app_tenant_id())) WITH CHECK (tenant_id = (SELECT public.app_tenant_id()));
--> statement-breakpoint
CREATE POLICY tenant_owner ON public.live_sessions TO remix_owner USING (tenant_id = (SELECT public.app_tenant_id())) WITH CHECK (tenant_id = (SELECT public.app_tenant_id()));
--> statement-breakpoint
REVOKE ALL ON public.live_sessions FROM remix_app, remix_readonly, remix_platform, PUBLIC;
--> statement-breakpoint
GRANT SELECT ON public.live_sessions TO remix_app, remix_readonly;
--> statement-breakpoint
GRANT INSERT (tenant_id, session_id, created_by) ON public.live_sessions TO remix_app;
--> statement-breakpoint
GRANT UPDATE (connection_id, meeting_id, meeting_state, meeting_starts_at, meeting_duration, cancel_reason) ON public.live_sessions TO remix_app;
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.live_sessions
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
--> statement-breakpoint
ALTER TABLE public.live_registrants ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.live_registrants FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON public.live_registrants TO remix_app, remix_readonly USING (tenant_id = (SELECT public.app_tenant_id())) WITH CHECK (tenant_id = (SELECT public.app_tenant_id()));
--> statement-breakpoint
CREATE POLICY tenant_owner ON public.live_registrants TO remix_owner USING (tenant_id = (SELECT public.app_tenant_id())) WITH CHECK (tenant_id = (SELECT public.app_tenant_id()));
--> statement-breakpoint
REVOKE ALL ON public.live_registrants FROM remix_app, remix_readonly, remix_platform, PUBLIC;
--> statement-breakpoint
GRANT SELECT ON public.live_registrants TO remix_app;
--> statement-breakpoint
-- Support queries never read a join link, not even sealed, nor the alias.
GRANT SELECT (id, tenant_id, live_session_id, student_id, state, created_at, updated_at) ON public.live_registrants TO remix_readonly;
--> statement-breakpoint
GRANT INSERT (tenant_id, live_session_id, student_id, registrant_id, alias, link_ciphertext, link_nonce, key_id, state) ON public.live_registrants TO remix_app;
--> statement-breakpoint
GRANT UPDATE (registrant_id, alias, link_ciphertext, link_nonce, key_id, state) ON public.live_registrants TO remix_app;
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.live_registrants
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
--> statement-breakpoint
REVOKE ALL ON TYPE public.live_meeting_state, public.live_registrant_state FROM PUBLIC;
--> statement-breakpoint
GRANT USAGE ON TYPE public.live_meeting_state, public.live_registrant_state TO remix_app, remix_readonly;
--> statement-breakpoint
-- A session can now be moved, lengthened, cancelled and joined to a weekly repeat.
GRANT INSERT (series_id) ON public.class_sessions TO remix_app;
--> statement-breakpoint
GRANT UPDATE (starts_at, duration_minutes, status, moved_from, series_id) ON public.class_sessions TO remix_app;
--> statement-breakpoint
-- Cancelled is final: its registrations and meeting are thrown away and never come back.
CREATE FUNCTION public.guard_cancelled_session() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF OLD.status = 'cancelled' AND NEW.status <> 'cancelled' THEN
    RAISE EXCEPTION 'A cancelled class session cannot be scheduled again' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.guard_cancelled_session() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER guard_cancelled_session BEFORE UPDATE ON public.class_sessions
  FOR EACH ROW EXECUTE FUNCTION public.guard_cancelled_session();
--> statement-breakpoint
-- The worker's sweep starts without a tenant. Like the other lookups: tenant ids only.
-- zoom_connections is not FORCED, so the owner can read it here.
CREATE FUNCTION public.zoom_live_tenants() RETURNS TABLE (tenant_id uuid)
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
 SELECT c.tenant_id FROM public.zoom_connections c WHERE c.status <> 'disconnected'
 $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.zoom_live_tenants() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.zoom_live_tenants() TO remix_app;
