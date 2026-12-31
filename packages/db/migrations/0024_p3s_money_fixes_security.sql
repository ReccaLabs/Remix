-- Track 3-S (Phase 3 security review): grants and guards for the columns of 0023, and billing for
-- past_due tenants. Security review required.
GRANT UPDATE (previous_merchant_id, previous_secret_ciphertext, previous_secret_nonce, previous_key_id, replaced_at) ON public.tenant_integrations TO remix_app;
--> statement-breakpoint
GRANT UPDATE (second_charge_at, second_provider_payment_id) ON public.payhere_checkouts TO remix_app;
--> statement-breakpoint
-- As in 0022, plus: once recorded, a second charge never changes either.
CREATE OR REPLACE FUNCTION public.guard_checkout_lifecycle() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF OLD.status = 'paid' AND NEW.status <> 'paid' THEN
    RAISE EXCEPTION 'A paid checkout cannot change status' USING ERRCODE = '23514';
  END IF;
  IF OLD.status <> 'pending' AND NEW.status = 'pending' THEN
    RAISE EXCEPTION 'Invalid checkout status change' USING ERRCODE = '23514';
  END IF;
  IF (OLD.provider_payment_id IS NOT NULL AND NEW.provider_payment_id IS DISTINCT FROM OLD.provider_payment_id)
     OR (OLD.payment_id IS NOT NULL AND NEW.payment_id IS DISTINCT FROM OLD.payment_id)
     OR (OLD.chargeback_at IS NOT NULL AND NEW.chargeback_at IS DISTINCT FROM OLD.chargeback_at)
     OR (OLD.second_charge_at IS NOT NULL AND (NEW.second_charge_at IS DISTINCT FROM OLD.second_charge_at
       OR NEW.second_provider_payment_id IS DISTINCT FROM OLD.second_provider_payment_id)) THEN
    RAISE EXCEPTION 'Checkout payment details cannot change' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
-- A past_due tenant keeps the whole product (tenantAccess), so its students must be invoiced too:
-- without a line nobody can pay for, or unlock, the new month. Same narrow shape as in 0012.
CREATE OR REPLACE FUNCTION public.invoice_job_tenants() RETURNS TABLE (id uuid)
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
 SELECT t.id FROM public.tenants t WHERE t.status IN ('active', 'trial', 'past_due') ORDER BY t.id
 $$;
