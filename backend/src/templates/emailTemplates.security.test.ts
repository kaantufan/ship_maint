import { describe, expect, it } from 'vitest';
import { EmailTemplateId, renderEmailTemplate } from './emailTemplates';

const templateIds: EmailTemplateId[] = [
  'WELCOME', 'EMAIL_VERIFICATION', 'PASSWORD_RESET', 'SECURITY_PASSWORD_RESET',
  'SECURITY_NEW_DEVICE_LOGIN', 'SECURITY_DEVICE_DELETION_CONFIRMATION',
  'SECURITY_PASSWORD_CHANGED', 'SECURITY_EMAIL_CHANGE_NEW', 'SECURITY_EMAIL_CHANGE_OLD',
  'SECURITY_ACCOUNT_DEACTIVATED', 'WO_ASSIGNED', 'WO_COMPLETED', 'WO_OVERDUE',
  'SLA_WARNING', 'SLA_BREACH', 'CERTIFICATE_EXPIRING', 'CERTIFICATE_EXPIRED',
  'LOW_STOCK', 'STOCK_OUT', 'MAINTENANCE_REMINDER', 'MAINTENANCE_OVERDUE',
  'MAINTENANCE_APPROVED', 'MAINTENANCE_REJECTED', 'RUNNING_HOURS_DUE',
  'RUNNING_HOURS_OVERDUE', 'SURVEY_DUE', 'SURVEY_OVERDUE', 'SCHEDULED_REPORT',
  'COUNTER_THRESHOLD', 'SYSTEM_ALERT', 'PROCUREMENT_EVENT',
];

const validPayload = {
  userName: 'Owner', companyName: 'Fleet Co', loginUrl: 'https://example.test/login',
  verificationUrl: 'https://example.test/verify', resetUrl: 'https://example.test/reset',
  confirmUrl: 'https://example.test/confirm', actionUrl: '/work-orders/1',
  browser: 'Browser', os: 'OS', deviceType: 'Laptop', alertType: 'System', severity: 'warning',
  message: 'Message', title: 'Title', period: 'August', stats: { woCompleted: 3 },
};

describe('security email templates', () => {
  it.each([
    ['SECURITY_PASSWORD_CHANGED', { userName: '<Owner>' }, 'password was changed'],
    ['SECURITY_EMAIL_CHANGE_NEW', { userName: '<Owner>', confirmUrl: 'https://example.test/confirm?a=1&b=2', expiresIn: '30 minutes' }, 'confirm your new Neryth email'],
    ['SECURITY_EMAIL_CHANGE_OLD', { userName: '<Owner>', newEmail: 'new+owner@example.test' }, 'email change'],
    ['SECURITY_ACCOUNT_DEACTIVATED', { userName: '<Owner>' }, 'account was deactivated'],
  ] as const)('renders %s with escaped HTML and a plain-text fallback', (templateId, data, textFragment) => {
    const rendered = renderEmailTemplate(templateId, data);

    expect(rendered.subject).toBeTruthy();
    expect(rendered.html).toContain('&lt;Owner&gt;');
    expect(rendered.html).not.toContain('<Owner>');
    expect(rendered.text).toContain(textFragment);
  });

  it('fails closed to the security template fallback for malformed scalar payload values', () => {
    const rendered = renderEmailTemplate('SECURITY_NEW_DEVICE_LOGIN', {
      userName: { unsafe: 'object' },
      browser: ['not', 'a', 'string'],
      occurredAt: { toISOString: 'not-callable' },
    });

    expect(rendered.html).toContain('Hi there,');
    expect(rendered.html).toContain('Unknown browser');
    expect(rendered.html).toContain('Unknown');
    expect(rendered.html).not.toContain('[object Object]');
  });

  it.each(templateIds)('%s excludes malformed object and array payload values across every renderer', (templateId) => {
    for (const malformed of [{ value: 'object' }, ['array']]) {
      const rendered = renderEmailTemplate(templateId, {
        ...validPayload,
        userName: malformed,
        actionUrl: malformed,
        stats: malformed,
      });

      expect(rendered.subject).not.toContain('[object Object]');
      expect(rendered.html).not.toContain('[object Object]');
      expect(rendered.text).not.toContain('[object Object]');
      expect(rendered.html).not.toContain('href="javascript:');
    }
  });

  it.each(templateIds)('%s preserves valid primitive payload output', (templateId) => {
    const rendered = renderEmailTemplate(templateId, validPayload);

    expect(rendered.subject).toBeTruthy();
    expect(rendered.html).toContain('Neryth');
    expect(rendered.text).not.toContain('[object Object]');
  });

  it('preserves representative valid template output and omits invalid action URLs', () => {
    expect(renderEmailTemplate('PROCUREMENT_EVENT', validPayload)).toMatchObject({
      subject: 'Title',
      text: 'Message Open in Neryth: /work-orders/1',
    });
    expect(renderEmailTemplate('WELCOME', validPayload)).toMatchObject({
      subject: 'Welcome to Neryth, Owner!',
      text: 'Welcome to Neryth, Owner! Your account for Fleet Co is ready. Log in: https://example.test/login',
    });

    const unsafeUrl = renderEmailTemplate('PROCUREMENT_EVENT', {
      title: 'Title', message: 'Message', actionUrl: 'javascript:alert(1)',
    });
    expect(unsafeUrl.html).not.toContain('href=');
    expect(unsafeUrl.text).toBe('Message');
  });
});
