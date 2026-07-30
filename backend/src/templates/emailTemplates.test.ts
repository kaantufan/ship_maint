import { describe, expect, it } from 'vitest';
import {
  renderEmailTemplate,
  type EmailTemplateId,
} from './emailTemplates';

const ALL_TEMPLATE_IDS: EmailTemplateId[] = [
  'WELCOME',
  'EMAIL_VERIFICATION',
  'PASSWORD_RESET',
  'SECURITY_PASSWORD_RESET',
  'SECURITY_NEW_DEVICE_LOGIN',
  'SECURITY_DEVICE_DELETION_CONFIRMATION',
  'WO_ASSIGNED',
  'WO_COMPLETED',
  'WO_OVERDUE',
  'SLA_WARNING',
  'SLA_BREACH',
  'CERTIFICATE_EXPIRING',
  'CERTIFICATE_EXPIRED',
  'LOW_STOCK',
  'STOCK_OUT',
  'MAINTENANCE_REMINDER',
  'MAINTENANCE_OVERDUE',
  'MAINTENANCE_APPROVED',
  'MAINTENANCE_REJECTED',
  'RUNNING_HOURS_DUE',
  'RUNNING_HOURS_OVERDUE',
  'SURVEY_DUE',
  'SURVEY_OVERDUE',
  'SCHEDULED_REPORT',
  'COUNTER_THRESHOLD',
  'SYSTEM_ALERT',
  'PROCUREMENT_EVENT',
];

const completeData = {
  userName: '<Owner & Crew>',
  companyName: 'Neryth "Marine"',
  loginUrl: 'https://app.example.test/login?next=<dashboard>',
  code: '123456',
  expiresIn: '30 minutes',
  verificationUrl: 'https://app.example.test/verify?token=<secret>',
  resetUrl: 'https://app.example.test/reset',
  browser: 'Firefox <beta>',
  os: 'Linux & BSD',
  deviceType: 'Desktop',
  ipAddress: '203.0.113.10',
  occurredAt: new Date('2026-07-30T10:00:00.000Z'),
  devicesUrl: 'https://app.example.test/devices',
  confirmUrl: 'https://app.example.test/devices/confirm',
  woTitle: 'Inspect <pump>',
  woNumber: 'WO-42',
  dueDate: '2026-08-01',
  equipmentName: 'Main & Standby Pump',
  facilityName: 'Vessel <Alpha>',
  actionUrl: '/work-orders/42',
  completedBy: 'Chief Engineer',
  duration: '2 hours',
  cost: '100 TRY',
  daysOverdue: 4,
  priority: 'HIGH',
  timeRemaining: '30 minutes',
  timeOverdue: '2 hours',
  escalationLevel: 2,
  certName: 'Safety <Certificate>',
  certNumber: 'CERT-1',
  expiryDate: '2026-08-15',
  daysExpired: 3,
  partName: 'Filter <Element>',
  partNumber: 'PART-1',
  currentQty: 1,
  minThreshold: 5,
  maintenanceName: 'Monthly <Inspection>',
  reason: 'Counter threshold',
  approvedBy: 'Manager',
  approvedAt: '2026-07-30',
  rejectedBy: 'Manager',
  rejectedAt: '2026-07-30',
  currentReading: 900,
  targetReading: 1000,
  threshold: 850,
  hoursRemaining: 100,
  hoursOverdue: 10,
  unit: 'h',
  surveyType: 'ANNUAL',
  surveyorName: 'Surveyor <One>',
  daysRemaining: 15,
  company: 'Neryth',
  period: 'July',
  stats: {
    woCompleted: 12,
    avgResolution: '4h',
    teamActive: 8,
    incidents: 1,
  },
  alertType: 'Queue <Failure>',
  severity: 'critical',
  message: 'Queue & worker unavailable',
  details: 'retry <pending>',
  title: 'Procurement <Update>',
};

describe('email template registry', () => {
  it.each(ALL_TEMPLATE_IDS)('renders %s with a complete, hostile payload', (templateId) => {
    const result = renderEmailTemplate(templateId, completeData);

    expect(result.subject).toBeTruthy();
    expect(result.text).toBeTruthy();
    expect(result.html).toContain('<!DOCTYPE html>');
    expect(result.html).not.toContain('<Owner & Crew>');
    expect(result.html).not.toContain('Vessel <Alpha>');
  });

  it.each(ALL_TEMPLATE_IDS)('renders %s when optional fields are absent', (templateId) => {
    const result = renderEmailTemplate(templateId, {});

    expect(result.subject).toEqual(expect.any(String));
    expect(result.html).toContain('Neryth');
    expect(result.text).toEqual(expect.any(String));
  });

  it('supports the verification-code path and sanitizes the code', () => {
    const result = renderEmailTemplate('EMAIL_VERIFICATION', {
      userName: 'Crew',
      code: '<123&456>',
      expiresIn: '10 minutes',
    });

    expect(result.text).toContain('<123&456>');
    expect(result.html).toContain('&lt;123&amp;456&gt;');
    expect(result.html).not.toContain('<123&456>');
  });

  it.each(['info', 'warning', 'error', 'critical', 'unknown'])(
    'renders SYSTEM_ALERT severity %s without leaking markup',
    (severity) => {
      const result = renderEmailTemplate('SYSTEM_ALERT', {
        alertType: '<Alert>',
        severity,
        message: '<script>alert(1)</script>',
      });

      expect(result.html).not.toContain('<script>');
      expect(result.html).toContain('&lt;script&gt;');
    },
  );

  it.each([
    ['/procurement/1', true],
    ['//evil.example.test', false],
    ['https://evil.example.test', false],
    ['', false],
  ])('accepts only application-relative procurement action URL %s', (actionUrl, accepted) => {
    const result = renderEmailTemplate('PROCUREMENT_EVENT', {
      title: 'Update',
      message: 'Changed',
      actionUrl,
    });

    expect(result.html.includes('Open in Neryth')).toBe(accepted);
  });

  it('fails closed for an unknown template identifier', () => {
    expect(() =>
      renderEmailTemplate('UNKNOWN' as EmailTemplateId, {}),
    ).toThrow('Unknown email template: UNKNOWN');
  });
});
