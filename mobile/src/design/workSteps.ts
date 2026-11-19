import { isValidMeterInput, validateCompletionDraft, type WorkExecutionDraft } from '@/features/work-execution';

// Presentation gates mirror editable detail fields; submission still uses the domain validator.
export function workDetailsComplete(draft: WorkExecutionDraft, locale: string): boolean {
  return (!draft.meter || (isValidMeterInput(draft.meter.value, locale)
    && Number.isFinite(Number(draft.meter.value.replace(',', '.')))))
    && draft.comment.trim().length <= 10_000
    && draft.inventoryConsumptions.length <= 50
    && new Set(draft.inventoryConsumptions.map((item) => item.inventoryItemId)).size === draft.inventoryConsumptions.length
    && draft.inventoryConsumptions.every((item) => /^\d+(?:\.\d{1,6})?$/.test(item.quantity)
      && Number(item.quantity) > 0 && Number.isInteger(item.expectedVersion) && item.expectedVersion >= 1);
}

export function firstRequiredWorkStep(draft: WorkExecutionDraft | null, locale: string): number {
  if (!draft) return 0;
  const unanswered = draft.checklist.findIndex((item) => item.answer === null);
  if (unanswered >= 0) return unanswered;
  return draft.checklist.length + (workDetailsComplete(draft, locale) ? 1 : 0);
}

export function workReadyForReview(draft: WorkExecutionDraft): boolean {
  if (draft.pausedAt) return false;
  try {
    validateCompletionDraft(draft);
    return true;
  } catch {
    return false;
  }
}
