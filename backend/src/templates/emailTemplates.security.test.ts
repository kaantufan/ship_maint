import { describe, expect, it } from 'vitest';
import { renderEmailTemplate } from './emailTemplates';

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
});
