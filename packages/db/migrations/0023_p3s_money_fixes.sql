ALTER TABLE "invoice_lines" DROP CONSTRAINT "invoice_lines_tenant_enrollment_month_key";--> statement-breakpoint
DROP INDEX "bank_slips_tenant_reference_idx";--> statement-breakpoint
ALTER TABLE "payhere_checkouts" ADD COLUMN "second_charge_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "payhere_checkouts" ADD COLUMN "second_provider_payment_id" text;--> statement-breakpoint
ALTER TABLE "tenant_integrations" ADD COLUMN "previous_merchant_id" text;--> statement-breakpoint
ALTER TABLE "tenant_integrations" ADD COLUMN "previous_secret_ciphertext" "bytea";--> statement-breakpoint
ALTER TABLE "tenant_integrations" ADD COLUMN "previous_secret_nonce" "bytea";--> statement-breakpoint
ALTER TABLE "tenant_integrations" ADD COLUMN "previous_key_id" text;--> statement-breakpoint
ALTER TABLE "tenant_integrations" ADD COLUMN "replaced_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "bank_slips_tenant_reference_key_idx" ON "bank_slips" USING btree ("tenant_id",regexp_replace("reference_norm", '[^A-Z0-9]', '', 'g'));--> statement-breakpoint
CREATE UNIQUE INDEX "invoice_lines_tenant_enrollment_month_live_key" ON "invoice_lines" USING btree ("tenant_id","enrollment_id","month") WHERE "invoice_lines"."voided_at" is null;--> statement-breakpoint
ALTER TABLE "payhere_checkouts" ADD CONSTRAINT "payhere_checkouts_second_charge" CHECK (("payhere_checkouts"."second_charge_at" is null) = ("payhere_checkouts"."second_provider_payment_id" is null)
        and ("payhere_checkouts"."second_charge_at" is null or "payhere_checkouts"."status" = 'paid')
        and ("payhere_checkouts"."second_provider_payment_id" is null or (char_length("payhere_checkouts"."second_provider_payment_id") between 1 and 40
          and "payhere_checkouts"."second_provider_payment_id" <> "payhere_checkouts"."provider_payment_id")));--> statement-breakpoint
ALTER TABLE "tenant_integrations" ADD CONSTRAINT "tenant_integrations_previous_envelope" CHECK (("tenant_integrations"."previous_merchant_id" is null and "tenant_integrations"."previous_secret_ciphertext" is null and "tenant_integrations"."previous_secret_nonce" is null and "tenant_integrations"."previous_key_id" is null and "tenant_integrations"."replaced_at" is null)
    or ("tenant_integrations"."previous_merchant_id" ~ '^[0-9]{4,20}$' and "tenant_integrations"."previous_secret_ciphertext" is not null and octet_length("tenant_integrations"."previous_secret_ciphertext") >= 16 and "tenant_integrations"."previous_secret_nonce" is not null and octet_length("tenant_integrations"."previous_secret_nonce") = 12 and "tenant_integrations"."previous_key_id" is not null and char_length("tenant_integrations"."previous_key_id") between 1 and 64 and "tenant_integrations"."replaced_at" is not null and "tenant_integrations"."previous_merchant_id" is not null));