import { NotificationReconciliationDecision } from '@prisma/client';

export const EMAIL_RECONCILIATION_REASON_CODES = Object.freeze({
  RETRY_APPROVED: [
    'PROVIDER_CONFIRMED_NOT_ACCEPTED',
  ],
  CANCELLED: [
    'PROVIDER_CONFIRMED_NOT_ACCEPTED',
    'EVIDENCE_UNAVAILABLE',
    'SECURITY_RESPONSE',
    'RECIPIENT_REQUEST',
  ],
} as const);

export function isEmailReconciliationReasonCodeAllowed(
  decision: NotificationReconciliationDecision,
  reasonCode: unknown,
): reasonCode is string {
  return typeof reasonCode === 'string'
    && (EMAIL_RECONCILIATION_REASON_CODES[decision] as readonly string[]).includes(reasonCode);
}
