// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { expectNoAxeViolations } from '../../../test/axe';
import { PaymentStatus } from './payment-status';
import { PAYMENT, wrap } from './test-fixtures';

afterEach(cleanup);

describe('payment status badge', () => {
  it('names what the owner must act on, in words', async () => {
    for (const [extra, text] of [
      [{ cardIssue: 'chargeback' as const }, 'Chargeback'],
      [{ cardIssue: 'charged_twice' as const }, 'Charged twice'],
      [{ needsRefund: true }, 'Refund due'],
    ] as const) {
      const { container } = wrap(<PaymentStatus payment={{ ...PAYMENT, method: 'card', ...extra }} />);
      expect(screen.getByText('Paid')).toBeInTheDocument();
      expect(screen.getByText(text)).toBeInTheDocument();
      await expectNoAxeViolations(container);
      cleanup();
    }
  });

  it('shows only the status for ordinary payments and for student data without staff flags', () => {
    wrap(<PaymentStatus payment={{ method: 'card', reversedByPaymentId: null }} />);
    expect(screen.getByText('Paid').parentElement?.children).toHaveLength(1);
  });
});
