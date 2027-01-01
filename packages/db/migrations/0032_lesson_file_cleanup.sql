-- LES-04/10 (ADR 0010 §6, 4-S): lesson files must also be deleted for institutes that are suspended or
-- cancelled. Student copies are personal data with a 24-hour limit, and invoice_job_tenants() leaves
-- those institutes out. Returns tenant ids only; the clean-up itself runs inside withTenant.
CREATE FUNCTION public.file_cleanup_tenants() RETURNS TABLE (id uuid)
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
 SELECT t.id FROM public.tenants t ORDER BY t.id
 $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.file_cleanup_tenants() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.file_cleanup_tenants() TO remix_app;
