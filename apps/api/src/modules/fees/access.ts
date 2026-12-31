import { sql } from 'drizzle-orm';
import { withTenant, type Db, type Tx } from '@remix/db';
import { monthSchema } from '@remix/types/api';
import { safeCents } from './projections';

/** What the ledger says was paid on line `l`; never the mutable invoice status projection. */
const paidOnLine = sql`coalesce((select sum(a.amount_cents) from public.payment_allocations a
  where a.tenant_id = l.tenant_id and a.invoice_line_id = l.id), 0)`;

export interface MonthAccess {
  /** The unlock rule (ADR 0008 §3): a live line of this class and month is paid. */
  unlocked: boolean;
  /** Left to pay on the live line; 0 once unlocked. */
  openCents: number;
}

/**
 * Every billed month of one student in one class, by `YYYY-MM-01`. A month that is missing here has
 * no live invoice line and is locked. Runs in the caller's `withTenant` transaction.
 */
export async function monthAccess(tx: Tx, studentId: string, classId: string): Promise<Map<string, MonthAccess>> {
  const { rows } = await tx.execute<{ month: string; unlocked: boolean; open: string }>(sql`
    select month, bool_or(paid >= amount_cents) as unlocked, min(greatest(amount_cents - paid, 0))::text as open
    from (select l.month::text as month, l.amount_cents, ${paidOnLine} as paid
      from public.invoice_lines l join public.invoices i on i.tenant_id = l.tenant_id and i.id = l.invoice_id
      where i.student_id = ${studentId}::uuid and l.class_id = ${classId}::uuid and l.voided_at is null) lines
    group by month`);
  return new Map(rows.map((r) => [r.month, { unlocked: r.unlocked, openCents: safeCents(r.open) }]));
}

/** The single unlock rule: may this student open the paid content of this class and month? */
export function canAccess(db: Db, tenantId: string, studentId: string, classId: string, month: string): Promise<boolean> {
  const date = monthSchema.parse(month.length === 7 ? `${month}-01` : month);
  return withTenant(db, tenantId, async (tx) => (await monthAccess(tx, studentId, classId)).get(date)?.unlocked ?? false);
}
