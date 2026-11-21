export type SafeErrorPresentationId = 'signInFailed' | 'accountActionFailed';

export const SAFE_ERROR_PRESENTATIONS: Readonly<Record<SafeErrorPresentationId, string>> = {
  signInFailed: 'errors.signInFailed',
  accountActionFailed: 'errors.accountActionFailed',
};

export function safeErrorTranslationKey(id: SafeErrorPresentationId): string {
  return SAFE_ERROR_PRESENTATIONS[id];
}
