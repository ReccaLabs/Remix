-- LIV-01/09 (ADR 0011 §1–2, §8): access rules of the Zoom connection and the OAuth states.
-- Security review required. Tokens live in tenant_integrations, which keeps its grants from 0014.
--
-- Both tables are enabled but not FORCED, like lesson_videos: the three functions below read them as
-- the owner before a tenant is known. The app roles are bound by the policy as everywhere else.
ALTER TABLE public.zoom_connections ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON public.zoom_connections TO remix_app, remix_readonly USING (tenant_id = (SELECT public.app_tenant_id())) WITH CHECK (tenant_id = (SELECT public.app_tenant_id()));
--> statement-breakpoint
REVOKE ALL ON public.zoom_connections FROM remix_app, remix_readonly, remix_platform, PUBLIC;
--> statement-breakpoint
GRANT SELECT ON public.zoom_connections TO remix_app, remix_readonly;
--> statement-breakpoint
GRANT INSERT (tenant_id, zoom_user_id, account_id, email, licensed, capacity, connected_by, connected_at, tokens_refreshed_at) ON public.zoom_connections TO remix_app;
--> statement-breakpoint
GRANT UPDATE (zoom_user_id, account_id, email, licensed, capacity, status, connected_by, connected_at, tokens_refreshed_at) ON public.zoom_connections TO remix_app;
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.zoom_connections
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
--> statement-breakpoint
-- A connection id means one Zoom user for its whole life: later tables hold meetings under it.
-- Disconnected is final; a new connection is a new row.
CREATE FUNCTION public.guard_zoom_connection() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF OLD.status = 'disconnected' THEN
    RAISE EXCEPTION 'A disconnected Zoom connection cannot change' USING ERRCODE = '23514';
  END IF;
  IF NEW.status <> 'disconnected' AND NEW.zoom_user_id IS DISTINCT FROM OLD.zoom_user_id THEN
    RAISE EXCEPTION 'A Zoom connection cannot move to another Zoom user' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.guard_zoom_connection() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER guard_zoom_connection BEFORE UPDATE ON public.zoom_connections
  FOR EACH ROW EXECUTE FUNCTION public.guard_zoom_connection();
--> statement-breakpoint
ALTER TABLE public.zoom_oauth_states ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON public.zoom_oauth_states TO remix_app, remix_readonly USING (tenant_id = (SELECT public.app_tenant_id())) WITH CHECK (tenant_id = (SELECT public.app_tenant_id()));
--> statement-breakpoint
REVOKE ALL ON public.zoom_oauth_states FROM remix_app, remix_readonly, remix_platform, PUBLIC;
--> statement-breakpoint
GRANT SELECT ON public.zoom_oauth_states TO remix_app;
--> statement-breakpoint
GRANT SELECT (id, tenant_id, user_id, expires_at, used_at, created_at) ON public.zoom_oauth_states TO remix_readonly;
--> statement-breakpoint
GRANT INSERT (tenant_id, state_hash, user_id, session_id, return_host, expires_at, created_at) ON public.zoom_oauth_states TO remix_app;
--> statement-breakpoint
GRANT UPDATE (used_at) ON public.zoom_oauth_states TO remix_app;
--> statement-breakpoint
-- Old states are thrown away when the owner starts again or disconnects.
GRANT DELETE ON public.zoom_oauth_states TO remix_app;
--> statement-breakpoint
REVOKE ALL ON TYPE public.zoom_connection_status FROM PUBLIC;
--> statement-breakpoint
GRANT USAGE ON TYPE public.zoom_connection_status TO remix_app, remix_readonly;
--> statement-breakpoint
-- The OAuth callback and Zoom's webhooks arrive without a tenant. Each lookup returns tenant ids
-- only; everything after that runs inside withTenant.
CREATE FUNCTION public.zoom_state_tenant(p_state_hash text) RETURNS TABLE (tenant_id uuid)
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
 SELECT s.tenant_id FROM public.zoom_oauth_states s WHERE s.state_hash = p_state_hash
 $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.zoom_state_tenant(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.zoom_state_tenant(text) TO remix_app;
--> statement-breakpoint
CREATE FUNCTION public.zoom_user_tenant(p_zoom_user_id text) RETURNS TABLE (tenant_id uuid)
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
 SELECT c.tenant_id FROM public.zoom_connections c
 WHERE c.zoom_user_id = p_zoom_user_id AND c.status <> 'disconnected'
 $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.zoom_user_tenant(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.zoom_user_tenant(text) TO remix_app;
--> statement-breakpoint
-- ADR 0011 §2 daily job: who has not had new tokens since p_before.
CREATE FUNCTION public.zoom_refresh_tenants(p_before timestamptz) RETURNS TABLE (tenant_id uuid)
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
 SELECT c.tenant_id FROM public.zoom_connections c
 WHERE c.status = 'connected' AND c.tokens_refreshed_at < p_before
 $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.zoom_refresh_tenants(timestamptz) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.zoom_refresh_tenants(timestamptz) TO remix_app;
