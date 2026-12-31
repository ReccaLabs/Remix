import { StatusBadge } from '@remix/ui';
import type { Payment } from '@remix/types/api';
import { useTranslations } from 'next-intl';

export function PaymentStatus({ payment }: { payment: Pick<Payment, 'method' | 'reversedByPaymentId'> & Partial<Pick<Payment, 'needsRefund' | 'cardIssue'>> }) {
  const t = useTranslations('fees');
  const status = payment.method === 'reversal' ? 'reversal' : payment.reversedByPaymentId ? 'reversed' : 'paid';
  // Staff views only: the student API never sends these two (ADR 0008 §6).
  const issue = payment.cardIssue ?? (payment.needsRefund ? 'refund_due' : null);
  return <span className="inline-flex flex-wrap gap-1">
    <StatusBadge tone={status === 'paid' ? 'success' : 'danger'}>{t(status)}</StatusBadge>
    {issue ? <StatusBadge tone="warning">{t(`cardIssues.${issue}`)}</StatusBadge> : null}
  </span>;
}
