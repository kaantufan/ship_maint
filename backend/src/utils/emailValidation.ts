import disposableDomains from '../data/disposableEmailDomains.json';

const EMAIL_REGEX = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
const DOMAINS_SET = new Set(disposableDomains.domains);

export interface EmailValidationResult {
  valid: boolean;
  reason?: string;
  code: 'VALID' | 'INVALID_FORMAT' | 'DISPOSABLE' | 'NO_MX_RECORDS';
}

export function validateEmailSyntax(email: string): boolean {
  return EMAIL_REGEX.test(email);
}

export function isDisposableEmail(email: string): boolean {
  const domain = email.split('@')[1]?.toLowerCase();
  if (!domain) return false;
  return DOMAINS_SET.has(domain);
}

export async function validateEmailSMTP(email: string): Promise<boolean> {
  // DNS MX lookup simulation - in production, use dns.resolveMx
  // For now, check common domain patterns
  const domain = email.split('@')[1]?.toLowerCase();
  if (!domain) return false;

  // Known good domains (fast path)
  const knownGoodDomains = [
    'gmail.com', 'yahoo.com', 'outlook.com', 'hotmail.com', 'icloud.com',
    'protonmail.com', 'yandex.com', 'mail.ru', 'qq.com', '163.com',
    'foxmail.com', 'live.com', 'msn.com', 'aol.com'
  ];

  if (knownGoodDomains.includes(domain)) return true;

  // For other domains, assume valid (strict MX check can be added later)
  return true;
}

export async function validateEmailComplete(email: string): Promise<EmailValidationResult> {
  // 1. Syntax check
  if (!validateEmailSyntax(email)) {
    return { valid: false, reason: 'Invalid email format', code: 'INVALID_FORMAT' };
  }

  // 2. Disposable check
  if (isDisposableEmail(email)) {
    return { valid: false, reason: 'Disposable email addresses are not allowed', code: 'DISPOSABLE' };
  }

  // 3. MX record check
  const hasMx = await validateEmailSMTP(email);
  if (!hasMx) {
    return { valid: false, reason: 'Email domain has no valid mail server', code: 'NO_MX_RECORDS' };
  }

  return { valid: true, code: 'VALID' };
}
