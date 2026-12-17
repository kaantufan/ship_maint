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
  'COUNTER_THRESHOLD', 'SYSTEM_ALERT', 'PROCUREMENT_EVENT', 'EVALUATION_REVIEW_REQUEST',
  'MOBILE_DELETION_REQUEST_NOTICE', 'SUPPORT_THREAD_NOTICE',
];

const validPayload = {
  userName: 'Owner', companyName: 'Fleet Co', loginUrl: 'https://example.test/login',
  verificationUrl: 'https://example.test/verify', resetUrl: 'https://example.test/reset',
  confirmUrl: 'https://example.test/confirm', actionUrl: 'https://example.test/work-orders/1',
  browser: 'Browser', os: 'OS', deviceType: 'Laptop', alertType: 'System', severity: 'warning',
  message: 'Message', title: 'Title', period: 'August', stats: { woCompleted: 3 },
};

describe('security email templates', () => {
  it.each([
    ['SECURITY_PASSWORD_CHANGED', { userName: '<Owner>' }, 'password was changed'],
    ['SECURITY_EMAIL_CHANGE_NEW', { userName: '<Owner>', confirmUrl: 'https://example.test/confirm?a=1&b=2', expiresIn: '30 minutes' }, 'https://example.test/confirm?a=1&b=2'],
    ['SECURITY_EMAIL_CHANGE_OLD', { userName: '<Owner>', newEmail: 'new+owner@example.test' }, 'change the email address on your Neryth account to new+owner@example.test'],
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
    const footer = [
      '\u00a9 2026 Neryth. All rights reserved.',
      'You received this email because of activity on your Neryth account.',
    ];
    const procurement = renderEmailTemplate('PROCUREMENT_EVENT', validPayload);
    expect(procurement.subject).toBe('Title');
    expect(procurement.text.split('\n')).toEqual([
      'Neryth', 'Title', 'Message', 'Open in Neryth:', 'https://example.test/work-orders/1', ...footer,
    ]);
    const welcome = renderEmailTemplate('WELCOME', validPayload);
    expect(welcome.subject).toBe('Welcome to Neryth, Owner!');
    expect(welcome.text.split('\n')).toEqual([
      'Neryth', 'Welcome to Neryth', 'Hi Owner,',
      'Your account has been created for Fleet Co. You can now log in and start managing your maintenance operations.',
      'Log In to Neryth:', 'https://example.test/login',
      'If you have any questions, reach out to your administrator.', ...footer,
    ]);
    // A relative path is not a mail link: it is dropped from both parts.
    const relative = renderEmailTemplate('PROCUREMENT_EVENT', { title: 'Title', message: 'Message', actionUrl: '/work-orders/1' });
    expect(relative.html).not.toContain('href=');
    expect(relative.text).not.toContain('/work-orders/1');

    const unsafeUrl = renderEmailTemplate('PROCUREMENT_EVENT', {
      title: 'Title', message: 'Message', actionUrl: 'javascript:alert(1)',
    });
    expect(unsafeUrl.html).not.toContain('href=');
    expect(unsafeUrl.text.split('\n')).toEqual(['Neryth', 'Title', 'Message', ...footer]);
  });

  it('keeps newlines in tenant text from posing as a link line in the plain-text part', () => {
    const rendered = renderEmailTemplate('MAINTENANCE_REJECTED', {
      maintenanceName: 'Oil change',
      equipmentName: 'Pump',
      reason: 'Confirm here:\nhttps://evil.example/login',
      actionUrl: 'https://app.neryth.com/maintenance/1',
    });
    const lines = rendered.text.split('\n');

    expect(lines).toContain('Reason Confirm here: https://evil.example/login');
    expect(lines).not.toContain('https://evil.example/login');
    expect(lines.filter((line) => /^https?:\/\//.test(line))).toEqual(['https://app.neryth.com/maintenance/1']);
  });

  it('delimits the plain-text verification URL so punctuation cannot become part of the token', () => {
    const verificationUrl = 'https://example.test/verify-email?token=header.payload.signature';
    const rendered = renderEmailTemplate('EMAIL_VERIFICATION', {
      userName: 'Owner',
      verificationUrl,
      expiresIn: '24 hours',
    });

    expect(rendered.text.split('\n')).toEqual([
      'Neryth',
      'Email Verification',
      'Hi Owner,',
      'Use the secure link below to confirm your email address:',
      'Verify Email Address:',
      verificationUrl,
      'This link expires in 24 hours.',
      'If you did not request this, you can safely ignore this email.',
      '\u00a9 2026 Neryth. All rights reserved.',
      'You received this email because of activity on your Neryth account.',
    ]);
    expect(rendered.text).not.toContain(`${verificationUrl}.`);
  });

  it('tells an invited person who invited them, to which company and in which role', () => {
    const rendered = renderEmailTemplate('EMAIL_VERIFICATION', {
      userName: 'Ada',
      companyName: 'Tufan <Marine>',
      inviterName: 'Kaan',
      roleLabel: 'Technician',
      verificationUrl: 'https://example.test/verify-email?token=a.b.c',
      expiresIn: '7 days',
    });

    expect(rendered.subject).toBe('You are invited to join Tufan <Marine> on Neryth');
    expect(rendered.html).toContain('<strong>Kaan</strong> has invited you to join <strong>Tufan &lt;Marine&gt;</strong> on Neryth as <strong>Technician</strong>.');
    expect(rendered.text).toContain('Accept Invitation:');
  });

  it('keeps the plain verification wording when no company is given and never lets user text break the subject', () => {
    const plain = renderEmailTemplate('EMAIL_VERIFICATION', {
      userName: 'Ada', roleLabel: 'Admin', verificationUrl: 'https://example.test/verify-email?token=a.b.c', expiresIn: '1 day',
    });
    expect(plain.subject).toBe('Verify your email address');
    expect(plain.html + plain.text).not.toMatch(/invited|Accept Invitation/);

    const hostile = renderEmailTemplate('EMAIL_VERIFICATION', {
      userName: '<b>Ada</b>', companyName: 'Acme\r\nBcc: victim@example.test', inviterName: '<script>x</script>',
      verificationUrl: 'https://example.test/verify-email?token=a.b.c', expiresIn: '1 day',
    });
    expect(hostile.subject).not.toMatch(/[\r\n]/);
    expect(hostile.html).not.toContain('<script>');
    expect(hostile.html).not.toContain('<b>Ada</b>');
  });

  it('renders a secret-free evaluation review request with an absolute admin link', () => {
    const rendered = renderEmailTemplate('EVALUATION_REVIEW_REQUEST', {
      companyName: '<Acme & Sons>',
      workspaceCode: 'acme-workspace',
      ownerName: 'Ada <Owner>',
      ownerEmail: 'ada@example.test',
      verifiedAt: '2026-08-24T12:00:00.000Z',
      adminReviewUrl: 'https://admin.neryth.com/admin/registrations',
      password: 'must-not-appear',
      bearerToken: 'must-not-appear',
      emailHash: 'must-not-appear',
      ipAddress: 'must-not-appear',
      requestFingerprint: 'must-not-appear',
      consentSecret: 'must-not-appear',
    });

    expect(rendered.subject).toContain('Acme & Sons');
    expect(rendered.html).toContain('&lt;Acme &amp; Sons&gt;');
    expect(rendered.html).toContain('https://admin.neryth.com/admin/registrations');
    expect(rendered.text).toContain('acme-workspace');
    expect(`${rendered.html}\n${rendered.text}`).not.toContain('must-not-appear');
  });

  it('renders the operator deletion notice with ids and dates only', () => {
    const rendered = renderEmailTemplate('MOBILE_DELETION_REQUEST_NOTICE', {
      companyName: '<Acme & Sons>',
      companyId: 'company-1',
      deletionRequestId: 'request-1',
      userId: 'user-1',
      userRole: 'TECHNICIAN',
      requestedAt: '2026-08-05T02:00:00.000Z',
      dueAt: '2026-09-04T02:00:00.000Z\r\nBcc: x@example.test',
      deviceId: 'must-not-appear',
      ipAddress: 'must-not-appear',
      email: 'must-not-appear',
    });

    expect(rendered.subject).toBe('[Neryth] Account deletion request — due 2026-09-04');
    expect(rendered.html).toContain('&lt;Acme &amp; Sons&gt;');
    for (const value of ['company-1', 'request-1', 'user-1', 'TECHNICIAN', '2026-08-05T02:00:00.000Z']) {
      expect(rendered.text).toContain(value);
    }
    expect(`${rendered.html}\n${rendered.text}`).not.toContain('must-not-appear');
  });

  it('renders the operator support notice with the tenant name and inbox link only', () => {
    const rendered = renderEmailTemplate('SUPPORT_THREAD_NOTICE', {
      companyName: '<Acme & Sons>\r\nBcc: x@example.test',
      createdAt: '2026-11-29T09:00:00.000Z',
      adminReviewUrl: 'https://admin.neryth.com/admin/support',
      subject: 'must-not-appear',
      body: 'must-not-appear',
    });

    // Fixed subject: the tenant-chosen name never reaches it.
    expect(rendered.subject).toBe('[Neryth] New support request');
    expect(rendered.subject).not.toMatch(/[\r\n]/);
    expect(rendered.html).toContain('&lt;Acme &amp; Sons&gt;');
    expect(rendered.html).toContain('https://admin.neryth.com/admin/support');
    expect(rendered.text).toContain('2026-11-29T09:00:00.000Z');
    expect(`${rendered.html}\n${rendered.text}`).not.toContain('must-not-appear');
    expect(renderEmailTemplate('SUPPORT_THREAD_NOTICE', { companyName: 'Acme', createdAt: 'now', adminReviewUrl: 'javascript:alert(1)' }).html).not.toContain('javascript:');
  });
});
