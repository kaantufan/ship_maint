import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { EmailTemplateId } from './emailTemplates';

// Builds every mail the backend can send through sendMail and real nodemailer MIME composition
// (stream transport: nothing leaves the process), then checks the message against spam-filter hygiene.
const built: string[] = [];
vi.mock('nodemailer', async (importOriginal) => {
  const real = await importOriginal<typeof import('nodemailer')>();
  const nodemailer = (real as unknown as { default?: typeof real }).default ?? real;
  return {
    default: {
      createTransport: () => {
        const stream = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'unix' });
        return {
          sendMail: async (mail: { to: string[] }) => {
            const info = await stream.sendMail(mail);
            built.push((info.message as Buffer).toString('utf8'));
            return { ...info, accepted: mail.to, rejected: [] };
          },
        };
      },
    },
  };
});
vi.mock('../utils/emailDeliverability', () => ({ checkEmailDeliverability: async () => ({ ok: true }) }));
vi.mock('../config/logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

const APP = 'https://app.neryth.com';
const ADMIN = 'https://admin.neryth.com';
const PRODUCT_HOSTS = new Set(['app.neryth.com', 'admin.neryth.com']);
const AT = '2026-11-30T10:00:00.000Z';

// Data shaped as the real senders build it (securityEventOutboxService, tenantAccessInvitationDelivery,
// notificationOutboxService, the operator notices).
const sent: Array<[EmailTemplateId, Record<string, unknown>]> = [
  ['EMAIL_VERIFICATION', { userName: 'Ada', verificationUrl: `${APP}/verify-email?token=a.b.c`, expiresIn: '7 days' }],
  ['SECURITY_PASSWORD_RESET', { userName: 'Ada', resetUrl: `${APP}/reset-password?token=t`, expiresIn: '1 hour' }],
  ['SECURITY_EMAIL_CHANGE_NEW', { userName: 'Ada', confirmUrl: `${APP}/verify-email?purpose=email-change&token=t`, expiresIn: '1 hour' }],
  ['SECURITY_EMAIL_CHANGE_OLD', { userName: 'Ada', newEmail: 'new@example.com', requestedAt: AT }],
  ['SECURITY_PASSWORD_CHANGED', { userName: 'Ada', occurredAt: AT }],
  ['SECURITY_ACCOUNT_DEACTIVATED', { userName: 'Ada', occurredAt: AT }],
  ['SECURITY_NEW_DEVICE_LOGIN', { userName: 'Ada', browser: 'Chrome', os: 'Windows', deviceType: 'desktop', ipAddress: '203.0.113.7', occurredAt: AT, devicesUrl: `${APP}/devices` }],
  ['SECURITY_DEVICE_DELETION_CONFIRMATION', { userName: 'Ada', browser: 'Chrome', os: 'Windows', deviceType: 'desktop', confirmUrl: `${APP}/devices/confirm-delete?token=t`, expiresIn: '1 hour' }],
  ['PROCUREMENT_EVENT', { title: 'Purchase order needs approval', message: 'PO-12 is waiting for you.', actionUrl: `${APP}/purchase-orders/po-12` }],
  ['EVALUATION_REVIEW_REQUEST', { companyName: 'Acme', workspaceCode: 'acme', ownerName: 'Ada', ownerEmail: 'ada@example.com', verifiedAt: AT, adminReviewUrl: `${ADMIN}/admin/registrations` }],
  ['SUPPORT_THREAD_NOTICE', { companyName: 'Acme', createdAt: AT, adminReviewUrl: `${ADMIN}/admin/support` }],
  ['MOBILE_DELETION_REQUEST_NOTICE', { companyName: 'Acme', companyId: 'c1', deletionRequestId: 'r1', userId: 'u1', userRole: 'TECHNICIAN', requestedAt: AT, dueAt: '2026-12-30T10:00:00.000Z' }],
];
// Registered templates no sender uses today; checked so they stay clean if they are wired up.
const generic = {
  userName: 'Ada', companyName: 'Acme', woNumber: '12', woTitle: 'Pump', timeOverdue: '2h', timeRemaining: '1h',
  daysOverdue: 3, certName: 'Cert', expiryDate: '2026-12-01', partName: 'Bolt', currentQty: 1, minThreshold: 5,
  maintenanceName: 'Oil', equipmentName: 'Pump', hoursOverdue: 5, surveyType: 'Annual', dueDate: '2026-12-01',
  daysRemaining: 3, period: 'Weekly', alertType: 'Disk', severity: 'critical', message: 'Low disk', completedBy: 'Bo',
  actionUrl: `${APP}/work-orders/12`, loginUrl: `${APP}/login`, resetUrl: `${APP}/reset-password?token=t`, expiresIn: '1 hour',
  currentReading: 10, threshold: 9, targetReading: 12, hoursRemaining: 2,
};
const unused: EmailTemplateId[] = [
  'WELCOME', 'PASSWORD_RESET', 'WO_ASSIGNED', 'WO_COMPLETED', 'WO_OVERDUE', 'SLA_WARNING', 'SLA_BREACH',
  'CERTIFICATE_EXPIRING', 'CERTIFICATE_EXPIRED', 'LOW_STOCK', 'STOCK_OUT', 'MAINTENANCE_REMINDER',
  'MAINTENANCE_OVERDUE', 'MAINTENANCE_APPROVED', 'MAINTENANCE_REJECTED', 'RUNNING_HOURS_DUE',
  'RUNNING_HOURS_OVERDUE', 'SURVEY_DUE', 'SURVEY_OVERDUE', 'SCHEDULED_REPORT', 'COUNTER_THRESHOLD', 'SYSTEM_ALERT',
];

type Message = { name: string; headers: Map<string, string>; html: string; text: string; size: number };

function decodeQuotedPrintable(value: string): string {
  const soft = value.replace(/=\n/g, '');
  const bytes: number[] = [];
  for (let index = 0; index < soft.length; index += 1) {
    const hex = soft.slice(index + 1, index + 3);
    if (soft[index] === '=' && /^[0-9A-F]{2}$/i.test(hex)) {
      bytes.push(Number.parseInt(hex, 16));
      index += 2;
    } else {
      bytes.push(...Buffer.from(soft[index], 'utf8'));
    }
  }
  return Buffer.from(bytes).toString('utf8');
}

function parse(name: string, raw: string): Message {
  const split = raw.indexOf('\n\n');
  const headers = new Map<string, string>();
  for (const line of raw.slice(0, split).replace(/\n[ \t]+/g, ' ').split('\n')) {
    const colon = line.indexOf(':');
    headers.set(line.slice(0, colon).toLowerCase(), line.slice(colon + 1).trim());
  }
  const boundary = /boundary="([^"]+)"/.exec(headers.get('content-type') ?? '')?.[1] ?? '';
  const parts = raw.slice(split + 2).split(`--${boundary}`).slice(1, -1).map((part) => {
    const body = part.indexOf('\n\n');
    const head = part.slice(0, body);
    const content = part.slice(body + 2).replace(/\n$/, '');
    return {
      type: /Content-Type: ([^;\n]+)/i.exec(head)?.[1] ?? '',
      body: /quoted-printable/i.test(head) ? decodeQuotedPrintable(content)
        : /base64/i.test(head) ? Buffer.from(content, 'base64').toString('utf8') : content,
    };
  });
  return {
    name,
    headers,
    html: parts.find((part) => part.type === 'text/html')?.body ?? '',
    text: parts.find((part) => part.type === 'text/plain')?.body ?? '',
    size: Buffer.byteLength(raw),
  };
}

function decodeSubject(value: string): string {
  return value.replace(/=\?UTF-8\?Q\?([^?]*)\?=\s*/gi, (_match, encoded: string) => decodeQuotedPrintable(encoded.replace(/_/g, ' ')))
    .replace(/=\?UTF-8\?B\?([^?]*)\?=\s*/gi, (_match, encoded: string) => Buffer.from(encoded, 'base64').toString('utf8'));
}

const messages: Message[] = [];
const originalEnv = process.env;

beforeAll(async () => {
  process.env = {
    ...originalEnv,
    NODE_ENV: 'production',
    SMTP_HOST: 'smtp.provider.invalid',
    SMTP_USER: 'user',
    SMTP_PASS: 'not-a-secret',
    EMAIL_FROM: 'Neryth <noreply@neryth.com>',
    EMAIL_FROM_NAME: 'Neryth',
    EMAIL_REPLY_TO: 'support.neryth@gmail.com',
    EMAIL_ENVELOPE_FROM: '',
  };
  vi.resetModules();
  const { sendMail } = await import('../config/email');
  const { renderEmailTemplate } = await import('./emailTemplates');
  const { renderFeedbackNotificationEmail } = await import('./feedbackNotificationEmail');
  const all: ReadonlyArray<readonly [string, { subject: string; html: string; text: string }, string | undefined]> = [
    ...sent.map(([id, data], index) => [id, renderEmailTemplate(id, data), `outbox-${index}`] as const),
    ...unused.map((id) => [id, renderEmailTemplate(id, generic), undefined] as const),
    ['FEEDBACK_NOTIFICATION', renderFeedbackNotificationEmail({
      adminName: 'Ada', submitterName: 'Bo', feedbackType: 'Bug Report', title: 'Crash',
      description: 'It crashed', appName: 'Neryth', appUrl: APP,
    }), undefined],
  ];
  for (const [name, rendered, correlationId] of all) {
    await sendMail({ to: 'user@example.com', ...rendered, ...(correlationId ? { correlationId } : {}) });
    messages.push(parse(name, built[built.length - 1]));
  }
});

afterAll(() => {
  process.env = originalEnv;
});

describe('built mail hygiene', () => {
  it('builds every template', () => {
    expect(messages).toHaveLength(sent.length + unused.length + 1);
  });

  it('sends from the plain brand name on the product domain with a product-domain Message-ID', () => {
    for (const message of messages) {
      expect(message.headers.get('from'), message.name).toBe('Neryth <noreply@neryth.com>');
      expect(message.headers.get('message-id'), message.name).toMatch(/^<[^@\s]+@neryth\.com>$/);
    }
  });

  it('marks every mail auto-generated and claims no unsubscribe endpoint the product does not have', () => {
    for (const message of messages) {
      expect(message.headers.get('auto-submitted'), message.name).toBe('auto-generated');
      expect(message.headers.has('list-unsubscribe'), message.name).toBe(false);
      expect(message.headers.has('list-unsubscribe-post'), message.name).toBe(false);
    }
  });

  it('carries a real plain-text alternative with the same links as the HTML', () => {
    for (const message of messages) {
      expect(message.headers.get('content-type'), message.name).toMatch(/^multipart\/alternative/);
      expect(message.text.length, message.name).toBeGreaterThan(60);
      const hrefs = [...message.html.matchAll(/href="([^"]*)"/g)].map((match) => match[1].replace(/&amp;/g, '&'));
      for (const href of hrefs) expect(message.text, message.name).toContain(href);
    }
  });

  it('links only to absolute https URLs on the product domain, with no other domain in the link text', () => {
    for (const message of messages) {
      for (const [, href, label] of message.html.matchAll(/<a\b[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g)) {
        const url = new URL(href.replace(/&amp;/g, '&'));
        expect(url.protocol, message.name).toBe('https:');
        expect(PRODUCT_HOSTS.has(url.hostname), `${message.name}: ${url.hostname}`).toBe(true);
        expect(label.replace(/<[^>]*>/g, ''), message.name).not.toMatch(/[a-z0-9-]+\.[a-z]{2,}/i);
      }
    }
  });

  it('keeps subjects calm: no shouting, repeated punctuation, or fake reply/forward prefix', () => {
    for (const message of messages) {
      const subject = decodeSubject(message.headers.get('subject') ?? '');
      expect(subject, message.name).not.toMatch(/\b[A-Z]{4,}\b/);
      expect(subject, message.name).not.toMatch(/[!?.]{2,}/);
      expect(subject, message.name).not.toMatch(/^\s*(re|fwd?|fw)\s*:/i);
    }
  });

  it('declares language and charset and has no hidden text, images, or tracking, at a modest size', () => {
    for (const message of messages) {
      expect(message.html, message.name).toMatch(/<html lang="en">/);
      expect(message.html, message.name).toMatch(/<meta charset="utf-8"/);
      expect(message.html, message.name).not.toMatch(/display\s*:\s*none|visibility\s*:\s*hidden|font-size\s*:\s*0(?![.\d])/i);
      expect(message.html, message.name).not.toMatch(/<img\b|background-image|url\(/i);
      expect(message.size, message.name).toBeLessThan(20_000);
    }
  });
});
