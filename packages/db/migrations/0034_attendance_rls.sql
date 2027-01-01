-- ATT-01/02 (ADR 0011 §9–11): tenant isolation and minimal grants of sessions and attendance.
-- Nothing here is ever deleted by the app. Later tracks grant what they start to write: 5-C the
-- time and status of a session, 5-E the automatic values and the SMS time.
ALTER TABLE public.class_sessions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.class_sessions FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON public.class_sessions TO remix_app, remix_readonly USING (tenant_id = (SELECT public.app_tenant_id())) WITH CHECK (tenant_id = (SELECT public.app_tenant_id()));
--> statement-breakpoint
CREATE POLICY tenant_owner ON public.class_sessions TO remix_owner USING (tenant_id = (SELECT public.app_tenant_id())) WITH CHECK (tenant_id = (SELECT public.app_tenant_id()));
--> statement-breakpoint
REVOKE ALL ON public.class_sessions FROM remix_app, remix_readonly, remix_platform, PUBLIC;
--> statement-breakpoint
GRANT SELECT ON public.class_sessions TO remix_app, remix_readonly;
--> statement-breakpoint
GRANT INSERT (tenant_id, class_id, starts_at, duration_minutes, place) ON public.class_sessions TO remix_app;
--> statement-breakpoint
GRANT UPDATE (register_closed_at, register_closed_by) ON public.class_sessions TO remix_app;
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.class_sessions
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
--> statement-breakpoint
ALTER TABLE public.attendance ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.attendance FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON public.attendance TO remix_app, remix_readonly USING (tenant_id = (SELECT public.app_tenant_id())) WITH CHECK (tenant_id = (SELECT public.app_tenant_id()));
--> statement-breakpoint
CREATE POLICY tenant_owner ON public.attendance TO remix_owner USING (tenant_id = (SELECT public.app_tenant_id())) WITH CHECK (tenant_id = (SELECT public.app_tenant_id()));
--> statement-breakpoint
REVOKE ALL ON public.attendance FROM remix_app, remix_readonly, remix_platform, PUBLIC;
--> statement-breakpoint
GRANT SELECT ON public.attendance TO remix_app, remix_readonly;
--> statement-breakpoint
GRANT INSERT (tenant_id, session_id, student_id, manual_status, manual_by, manual_at) ON public.attendance TO remix_app;
--> statement-breakpoint
GRANT UPDATE (manual_status, manual_by, manual_at) ON public.attendance TO remix_app;
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.attendance
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
--> statement-breakpoint
ALTER TABLE public.attendance_settings ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.attendance_settings FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON public.attendance_settings TO remix_app, remix_readonly USING (tenant_id = (SELECT public.app_tenant_id())) WITH CHECK (tenant_id = (SELECT public.app_tenant_id()));
--> statement-breakpoint
CREATE POLICY tenant_owner ON public.attendance_settings TO remix_owner USING (tenant_id = (SELECT public.app_tenant_id())) WITH CHECK (tenant_id = (SELECT public.app_tenant_id()));
--> statement-breakpoint
REVOKE ALL ON public.attendance_settings FROM remix_app, remix_readonly, remix_platform, PUBLIC;
--> statement-breakpoint
GRANT SELECT ON public.attendance_settings TO remix_app, remix_readonly;
--> statement-breakpoint
GRANT INSERT (tenant_id, late_after_minutes, min_present_percent, absent_sms) ON public.attendance_settings TO remix_app;
--> statement-breakpoint
GRANT UPDATE (late_after_minutes, min_present_percent, absent_sms) ON public.attendance_settings TO remix_app;
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.attendance_settings
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
--> statement-breakpoint
REVOKE ALL ON TYPE public.session_status, public.attendance_status, public.attendance_source FROM PUBLIC;
--> statement-breakpoint
GRANT USAGE ON TYPE public.session_status, public.attendance_status, public.attendance_source TO remix_app, remix_readonly;
