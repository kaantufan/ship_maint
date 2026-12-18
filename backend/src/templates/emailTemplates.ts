/**
 * Email template system for Neryth: inline-styled HTML, with the plain-text part derived from it.
 */

export type EmailTemplateId =
  | 'WELCOME'
  | 'EMAIL_VERIFICATION'
  | 'PASSWORD_RESET'
  | 'SECURITY_PASSWORD_RESET'
  | 'SECURITY_NEW_DEVICE_LOGIN'
  | 'SECURITY_DEVICE_DELETION_CONFIRMATION'
  | 'SECURITY_PASSWORD_CHANGED'
  | 'SECURITY_EMAIL_CHANGE_NEW'
  | 'SECURITY_EMAIL_CHANGE_OLD'
  | 'SECURITY_ACCOUNT_DEACTIVATED'
  | 'WO_ASSIGNED'
  | 'WO_COMPLETED'
  | 'WO_OVERDUE'
  | 'SLA_WARNING'
  | 'SLA_BREACH'
  | 'CERTIFICATE_EXPIRING'
  | 'CERTIFICATE_EXPIRED'
  | 'LOW_STOCK'
  | 'STOCK_OUT'
  | 'MAINTENANCE_REMINDER'
  | 'MAINTENANCE_OVERDUE'
  | 'MAINTENANCE_APPROVED'
  | 'MAINTENANCE_REJECTED'
  | 'RUNNING_HOURS_DUE'
  | 'RUNNING_HOURS_OVERDUE'
  | 'SURVEY_DUE'
  | 'SURVEY_OVERDUE'
  | 'SCHEDULED_REPORT'
  | 'COUNTER_THRESHOLD'
  | 'SYSTEM_ALERT'
  | 'PROCUREMENT_EVENT'
  | 'EVALUATION_REVIEW_REQUEST'
  | 'MOBILE_DELETION_REQUEST_NOTICE'
  | 'SUPPORT_THREAD_NOTICE';

export interface EmailTemplateResult {
  subject: string;
  html: string;
  text: string;
}

type EmailTemplateData = Record<string, unknown>;
type RenderedEmail = Omit<EmailTemplateResult, 'text'>;

function isEmailTemplateRecord(value: unknown): value is EmailTemplateData {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function safeText(value: unknown, fallback = ''): string {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
    ? String(value)
    : fallback;
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

// A mail link must be absolute: https, or plain http only to a loopback development host.
function isSafeEmailUrl(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname));
  } catch {
    return false;
  }
}

function sanitizeEmailValue(value: unknown, allowRecord = false): unknown {
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value;
  if (value instanceof Date) return value.toISOString();
  if (allowRecord && isEmailTemplateRecord(value)) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, sanitizeEmailValue(item)]));
  }
  return undefined;
}

function sanitizeEmailTemplateData(data: unknown): EmailTemplateData {
  if (!isEmailTemplateRecord(data)) return {};
  return Object.fromEntries(Object.entries(data).map(([key, value]) => {
    const sanitized = sanitizeEmailValue(value, key === 'stats');
    return [key, key === 'actionUrl' || key.endsWith('Url')
      ? (isSafeEmailUrl(sanitized) ? sanitized : undefined)
      : sanitized];
  }));
}

// ---------------------------------------------------------------------------
// HTML wrapper
// ---------------------------------------------------------------------------

function wrapHtml(title: string, bodyContent: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(title)}</title>
</head>
<body style="margin:0;padding:0;background-color:#f4f4f7;font-family:Arial,Helvetica,sans-serif;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#f4f4f7;">
    <tr>
      <td align="center" style="padding:24px 16px;">
        <table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background-color:#ffffff;border-radius:8px;overflow:hidden;">
          <!-- Header -->
          <tr>
            <td style="background-color:#2563eb;padding:24px 32px;text-align:center;">
              <span style="color:#ffffff;font-size:28px;font-weight:bold;letter-spacing:1px;">Neryth</span>
            </td>
          </tr>
          <!-- Body -->
          <tr>
            <td style="padding:32px;">
              ${bodyContent}
            </td>
          </tr>
          <!-- Footer -->
          <tr>
            <td style="background-color:#f9fafb;padding:20px 32px;text-align:center;border-top:1px solid #e5e7eb;">
              <p style="margin:0 0 8px;font-size:13px;color:#6b7280;">&copy; 2026 Neryth. All rights reserved.</p>
              <p style="margin:0;font-size:12px;color:#9ca3af;">You received this email because of activity on your Neryth account.</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

function htmlToText(html: string): string {
  return html
    .replace(/<head>[\s\S]*?<\/head>|<!--[\s\S]*?-->/gi, '')
    // Line breaks come only from markup: a newline inside tenant text must not fake a link line.
    .replace(/\s+/g, ' ')
    // A link becomes its label, then the bare URL on its own line so no punctuation joins it.
    .replace(/<a\b[^>]*\shref="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, '\n$2:\n$1\n')
    .replace(/<\/(?:p|h\d|tr|div|pre|table)>|<br\s*\/?>/gi, '\n')
    .replace(/<\/td>/gi, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&copy;/g, '\u00a9')
    .replace(/&amp;/g, '&')
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
}

function escapeHtml(str: unknown): string {
  return safeText(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function actionButton(url: unknown, label: string): string {
  if (!isSafeEmailUrl(url)) return '';
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:24px 0;">
  <tr>
    <td style="background-color:#2563eb;border-radius:6px;padding:12px 28px;">
      <a href="${escapeHtml(url)}" style="color:#ffffff;text-decoration:none;font-size:15px;font-weight:600;display:inline-block;">${escapeHtml(label)}</a>
    </td>
  </tr>
</table>`;
}

function heading(text: string): string {
  return `<h2 style="margin:0 0 16px;font-size:20px;color:#111827;">${escapeHtml(text)}</h2>`;
}

function paragraph(text: string): string {
  return `<p style="margin:0 0 14px;font-size:15px;line-height:1.6;color:#374151;">${text}</p>`;
}

function facilityBadge(facilityName?: unknown): string {
  if (!facilityName) return '';
  return `<p style="margin:0 0 14px;font-size:13px;color:#6b7280;">Facility: <strong style="color:#374151;">${escapeHtml(facilityName)}</strong></p>`;
}

// ---------------------------------------------------------------------------
// Template renderers
// ---------------------------------------------------------------------------

function renderWelcome(data: EmailTemplateData): RenderedEmail {
  const { userName, companyName, loginUrl } = data;
  const subject = `Welcome to Neryth, ${userName}!`;
  const body = `
    ${heading('Welcome to Neryth')}
    ${paragraph(`Hi ${escapeHtml(userName)},`)}
    ${paragraph(`Your account has been created for <strong>${escapeHtml(companyName)}</strong>. You can now log in and start managing your maintenance operations.`)}
    ${loginUrl ? actionButton(loginUrl, 'Log In to Neryth') : ''}
    ${paragraph('If you have any questions, reach out to your administrator.')}
  `;
  return {
    subject,
    html: wrapHtml(subject, body),
  };
}

function renderEmailVerification(data: EmailTemplateData): RenderedEmail {
  const { userName, code, expiresIn, verificationUrl } = data;
  // An invitation says who invited the reader, to which company and in which role; a bare verification does not.
  const companyName = safeText(data.companyName).replace(/[\r\n]+/g, ' ').trim();
  const inviterName = safeText(data.inviterName).replace(/[\r\n]+/g, ' ').trim();
  const roleLabel = safeText(data.roleLabel).replace(/[\r\n]+/g, ' ').trim();
  const invited = companyName.length > 0;
  const subject = invited ? `You are invited to join ${companyName} on Neryth` : 'Verify your email address';
  const inviteLine = invited
    ? paragraph(`${inviterName ? `<strong>${escapeHtml(inviterName)}</strong> has invited you` : 'You have been invited'} to join <strong>${escapeHtml(companyName)}</strong> on Neryth${roleLabel ? ` as <strong>${escapeHtml(roleLabel)}</strong>` : ''}.`)
    : '';
  const usesLink = typeof verificationUrl === 'string' && verificationUrl.length > 0;
  const body = usesLink
    ? `
      ${heading(invited ? 'You are invited to Neryth' : 'Email Verification')}
      ${paragraph(`Hi ${escapeHtml(userName)},`)}
      ${inviteLine}
      ${paragraph(invited ? 'Use the secure link below to accept the invitation and confirm your email address:' : 'Use the secure link below to confirm your email address:')}
      ${actionButton(verificationUrl, invited ? 'Accept Invitation' : 'Verify Email Address')}
      ${paragraph(`This link expires in <strong>${escapeHtml(String(expiresIn))}</strong>.`)}
      ${paragraph('If you did not request this, you can safely ignore this email.')}
    `
    : `
      ${heading('Email Verification')}
      ${paragraph(`Hi ${escapeHtml(userName)},`)}
      ${paragraph('Use the verification code below to confirm your email address:')}
      <div style="text-align:center;margin:24px 0;">
        <span style="display:inline-block;background-color:#f3f4f6;border:2px dashed #d1d5db;border-radius:8px;padding:16px 32px;font-size:32px;font-weight:bold;letter-spacing:6px;color:#111827;">${escapeHtml(String(code))}</span>
      </div>
      ${paragraph(`This code expires in <strong>${escapeHtml(String(expiresIn))}</strong>.`)}
      ${paragraph('If you did not request this, you can safely ignore this email.')}
    `;
  return {
    subject,
    html: wrapHtml(subject, body),
  };
}

function renderPasswordReset(data: EmailTemplateData): RenderedEmail {
  const { userName, resetUrl, expiresIn } = data;
  const subject = 'Reset your password';
  const body = `
    ${heading('Password Reset')}
    ${paragraph(`Hi ${escapeHtml(userName)},`)}
    ${paragraph('We received a request to reset your password. Click the button below to choose a new password:')}
    ${actionButton(resetUrl, 'Reset Password')}
    ${paragraph(`This link expires in <strong>${escapeHtml(String(expiresIn))}</strong>.`)}
    ${paragraph('If you did not request a password reset, no action is needed.')}
  `;
  return {
    subject,
    html: wrapHtml(subject, body),
  };
}

function renderNewDeviceLogin(data: EmailTemplateData): RenderedEmail {
  const userName = safeText(data.userName, 'there');
  const browser = safeText(data.browser, 'Unknown browser');
  const os = safeText(data.os, 'Unknown operating system');
  const deviceType = safeText(data.deviceType, 'Unknown device');
  const ipAddress = safeText(data.ipAddress, 'Unknown');
  const occurredAt = data.occurredAt instanceof Date
    ? data.occurredAt.toISOString()
    : safeText(data.occurredAt, 'Unknown');
  const devicesUrl = safeText(data.devicesUrl);
  const subject = 'New device login detected';
  const body = `
    ${heading('New Device Login')}
    ${paragraph(`Hi ${escapeHtml(userName)},`)}
    ${paragraph('A new device was used to sign in to your Neryth account.')}
    <table role="presentation" style="width:100%;margin:16px 0;border-collapse:collapse;">
      <tr><td style="padding:8px 0;font-size:14px;color:#6b7280;width:140px;">Browser</td><td style="padding:8px 0;font-size:14px;color:#111827;">${escapeHtml(browser)}</td></tr>
      <tr><td style="padding:8px 0;font-size:14px;color:#6b7280;">Operating system</td><td style="padding:8px 0;font-size:14px;color:#111827;">${escapeHtml(os)}</td></tr>
      <tr><td style="padding:8px 0;font-size:14px;color:#6b7280;">Device type</td><td style="padding:8px 0;font-size:14px;color:#111827;">${escapeHtml(deviceType)}</td></tr>
      <tr><td style="padding:8px 0;font-size:14px;color:#6b7280;">IP address</td><td style="padding:8px 0;font-size:14px;color:#111827;">${escapeHtml(ipAddress)}</td></tr>
      <tr><td style="padding:8px 0;font-size:14px;color:#6b7280;">Time</td><td style="padding:8px 0;font-size:14px;color:#111827;">${escapeHtml(occurredAt)}</td></tr>
    </table>
    ${devicesUrl ? actionButton(devicesUrl, 'Review Devices') : ''}
    ${paragraph('If this was not you, reset your password immediately and contact your administrator.')}
  `;
  return {
    subject,
    html: wrapHtml(subject, body),
  };
}

function renderDeviceDeletionConfirmation(data: EmailTemplateData): RenderedEmail {
  const userName = safeText(data.userName, 'there');
  const browser = safeText(data.browser, 'Unknown browser');
  const os = safeText(data.os, 'Unknown operating system');
  const deviceType = safeText(data.deviceType, 'Unknown device');
  const confirmUrl = safeText(data.confirmUrl);
  const expiresIn = safeText(data.expiresIn, '1 hour');
  const subject = 'Confirm device removal';
  const body = `
    ${heading('Confirm Device Removal')}
    ${paragraph(`Hi ${escapeHtml(userName)},`)}
    ${paragraph('You requested to remove this device from your Neryth account:')}
    <table role="presentation" style="width:100%;margin:16px 0;border-collapse:collapse;">
      <tr><td style="padding:8px 0;font-size:14px;color:#6b7280;width:140px;">Browser</td><td style="padding:8px 0;font-size:14px;color:#111827;">${escapeHtml(browser)}</td></tr>
      <tr><td style="padding:8px 0;font-size:14px;color:#6b7280;">Operating system</td><td style="padding:8px 0;font-size:14px;color:#111827;">${escapeHtml(os)}</td></tr>
      <tr><td style="padding:8px 0;font-size:14px;color:#6b7280;">Device type</td><td style="padding:8px 0;font-size:14px;color:#111827;">${escapeHtml(deviceType)}</td></tr>
    </table>
    ${confirmUrl ? actionButton(confirmUrl, 'Confirm Device Removal') : ''}
    ${paragraph(`This confirmation link expires in <strong>${escapeHtml(expiresIn)}</strong>.`)}
    ${paragraph('If you did not request this, no action is needed.')}
  `;
  return {
    subject,
    html: wrapHtml(subject, body),
  };
}

function renderPasswordChanged(data: EmailTemplateData): RenderedEmail {
  const userName = safeText(data.userName, 'there');
  const subject = 'Your Neryth password was changed';
  const body = `${heading('Password Changed')}${paragraph(`Hi ${escapeHtml(userName)},`)}${paragraph('Your Neryth password was changed and all existing sessions were signed out. If you did not make this change, contact your administrator immediately.')}`;
  return { subject, html: wrapHtml(subject, body) };
}

function renderEmailChangeNew(data: EmailTemplateData): RenderedEmail {
  const userName = safeText(data.userName, 'there');
  const confirmUrl = safeText(data.confirmUrl);
  const expiresIn = safeText(data.expiresIn, '1 hour');
  const subject = 'Confirm your new Neryth email address';
  const body = `${heading('Confirm Email Change')}${paragraph(`Hi ${escapeHtml(userName)},`)}${paragraph('Confirm this email address to finish changing the email on your Neryth account.')}${confirmUrl ? actionButton(confirmUrl, 'Confirm New Email') : ''}${paragraph(`This link expires in <strong>${escapeHtml(expiresIn)}</strong>.`)}`;
  return { subject, html: wrapHtml(subject, body) };
}

function renderEmailChangeOld(data: EmailTemplateData): RenderedEmail {
  const userName = safeText(data.userName, 'there');
  const newEmail = safeText(data.newEmail, 'the requested address');
  const subject = 'A Neryth email change was requested';
  const body = `${heading('Email Change Requested')}${paragraph(`Hi ${escapeHtml(userName)},`)}${paragraph(`Someone requested to change the email address on your Neryth account to <strong>${escapeHtml(newEmail)}</strong>. The change will only complete after the new address is confirmed.`)}${paragraph('If you did not request this, reset your password and contact your administrator immediately.')}`;
  return { subject, html: wrapHtml(subject, body) };
}

function renderAccountDeactivated(data: EmailTemplateData): RenderedEmail {
  const userName = safeText(data.userName, 'there');
  const subject = 'Your Neryth account was deactivated';
  const body = `${heading('Account Deactivated')}${paragraph(`Hi ${escapeHtml(userName)},`)}${paragraph('Your Neryth account was deactivated. Existing sessions and devices were signed out. Contact your administrator if you believe this was a mistake.')}`;
  return { subject, html: wrapHtml(subject, body) };
}

function renderWoAssigned(data: EmailTemplateData): RenderedEmail {
  const { userName, woTitle, woNumber, dueDate, equipmentName, facilityName, actionUrl } = data;
  const subject = `Work Order #${woNumber} assigned to you`;
  const body = `
    ${heading('Work Order Assigned')}
    ${paragraph(`Hi ${escapeHtml(userName)},`)}
    ${paragraph(`A work order has been assigned to you:`)}
    <table role="presentation" style="width:100%;margin:16px 0;border-collapse:collapse;">
      <tr><td style="padding:8px 0;font-size:14px;color:#6b7280;width:120px;">Title</td><td style="padding:8px 0;font-size:14px;color:#111827;font-weight:600;">${escapeHtml(woTitle)}</td></tr>
      <tr><td style="padding:8px 0;font-size:14px;color:#6b7280;">WO Number</td><td style="padding:8px 0;font-size:14px;color:#111827;">#${escapeHtml(woNumber)}</td></tr>
      ${equipmentName ? `<tr><td style="padding:8px 0;font-size:14px;color:#6b7280;">Equipment</td><td style="padding:8px 0;font-size:14px;color:#111827;">${escapeHtml(equipmentName)}</td></tr>` : ''}
      ${dueDate ? `<tr><td style="padding:8px 0;font-size:14px;color:#6b7280;">Due Date</td><td style="padding:8px 0;font-size:14px;color:#111827;">${escapeHtml(dueDate)}</td></tr>` : ''}
    </table>
    ${facilityBadge(facilityName)}
    ${actionUrl ? actionButton(actionUrl, 'View Work Order') : ''}
  `;
  return {
    subject,
    html: wrapHtml(subject, body),
  };
}

function renderWoCompleted(data: EmailTemplateData): RenderedEmail {
  const { woTitle, woNumber, completedBy, duration, cost, facilityName } = data;
  const subject = `Work Order #${woNumber} completed`;
  const body = `
    ${heading('Work Order Completed')}
    ${paragraph(`Work order <strong>#${escapeHtml(woNumber)}</strong> has been completed.`)}
    <table role="presentation" style="width:100%;margin:16px 0;border-collapse:collapse;">
      <tr><td style="padding:8px 0;font-size:14px;color:#6b7280;width:120px;">Title</td><td style="padding:8px 0;font-size:14px;color:#111827;font-weight:600;">${escapeHtml(woTitle)}</td></tr>
      <tr><td style="padding:8px 0;font-size:14px;color:#6b7280;">Completed By</td><td style="padding:8px 0;font-size:14px;color:#111827;">${escapeHtml(completedBy)}</td></tr>
      ${duration ? `<tr><td style="padding:8px 0;font-size:14px;color:#6b7280;">Duration</td><td style="padding:8px 0;font-size:14px;color:#111827;">${escapeHtml(duration)}</td></tr>` : ''}
      ${cost ? `<tr><td style="padding:8px 0;font-size:14px;color:#6b7280;">Cost</td><td style="padding:8px 0;font-size:14px;color:#111827;">${escapeHtml(String(cost))}</td></tr>` : ''}
    </table>
    ${facilityBadge(facilityName)}
  `;
  return {
    subject,
    html: wrapHtml(subject, body),
  };
}

function renderSlaWarning(data: EmailTemplateData): RenderedEmail {
  const { woTitle, woNumber, timeRemaining, priority, facilityName, actionUrl } = data;
  const subject = `SLA Warning: WO #${woNumber} — ${timeRemaining} remaining`;
  const body = `
    ${heading('SLA Warning')}
    ${paragraph(`Work order <strong>#${escapeHtml(woNumber)}</strong> is approaching its SLA deadline.`)}
    <table role="presentation" style="width:100%;margin:16px 0;border-collapse:collapse;">
      <tr><td style="padding:8px 0;font-size:14px;color:#6b7280;width:140px;">Work Order</td><td style="padding:8px 0;font-size:14px;color:#111827;">${escapeHtml(woTitle)} (#${escapeHtml(woNumber)})</td></tr>
      <tr><td style="padding:8px 0;font-size:14px;color:#6b7280;">Time Remaining</td><td style="padding:8px 0;font-size:14px;color:#d97706;font-weight:600;">${escapeHtml(timeRemaining)}</td></tr>
      ${priority ? `<tr><td style="padding:8px 0;font-size:14px;color:#6b7280;">Priority</td><td style="padding:8px 0;font-size:14px;color:#111827;">${escapeHtml(priority)}</td></tr>` : ''}
    </table>
    ${facilityBadge(facilityName)}
    ${actionUrl ? actionButton(actionUrl, 'View Work Order') : ''}
  `;
  return {
    subject,
    html: wrapHtml(subject, body),
  };
}

function renderSlaBreach(data: EmailTemplateData): RenderedEmail {
  const { woTitle, woNumber, timeOverdue, escalationLevel, facilityName, actionUrl } = data;
  const subject = `SLA breach: WO #${woNumber} — overdue by ${timeOverdue}`;
  const body = `
    ${heading('SLA Breach')}
    <div style="background-color:#fef2f2;border-left:4px solid #dc2626;padding:12px 16px;margin:0 0 16px;border-radius:0 4px 4px 0;">
      <p style="margin:0;font-size:14px;color:#dc2626;font-weight:600;">This work order has exceeded its SLA target.</p>
    </div>
    <table role="presentation" style="width:100%;margin:16px 0;border-collapse:collapse;">
      <tr><td style="padding:8px 0;font-size:14px;color:#6b7280;width:140px;">Work Order</td><td style="padding:8px 0;font-size:14px;color:#111827;">${escapeHtml(woTitle)} (#${escapeHtml(woNumber)})</td></tr>
      <tr><td style="padding:8px 0;font-size:14px;color:#6b7280;">Time Overdue</td><td style="padding:8px 0;font-size:14px;color:#dc2626;font-weight:600;">${escapeHtml(timeOverdue)}</td></tr>
      ${escalationLevel ? `<tr><td style="padding:8px 0;font-size:14px;color:#6b7280;">Escalation Level</td><td style="padding:8px 0;font-size:14px;color:#111827;">${escapeHtml(String(escalationLevel))}</td></tr>` : ''}
    </table>
    ${facilityBadge(facilityName)}
    ${actionUrl ? actionButton(actionUrl, 'Resolve Now') : ''}
  `;
  return {
    subject,
    html: wrapHtml(subject, body),
  };
}

function renderCertificateExpiring(data: EmailTemplateData): RenderedEmail {
  const { certName, certNumber, expiryDate, facilityName, actionUrl } = data;
  const subject = `Certificate expiring: ${certName}`;
  const body = `
    ${heading('Certificate Expiring Soon')}
    ${paragraph('The following certificate is approaching its expiry date:')}
    <table role="presentation" style="width:100%;margin:16px 0;border-collapse:collapse;">
      <tr><td style="padding:8px 0;font-size:14px;color:#6b7280;width:120px;">Certificate</td><td style="padding:8px 0;font-size:14px;color:#111827;font-weight:600;">${escapeHtml(certName)}</td></tr>
      ${certNumber ? `<tr><td style="padding:8px 0;font-size:14px;color:#6b7280;">Number</td><td style="padding:8px 0;font-size:14px;color:#111827;">${escapeHtml(certNumber)}</td></tr>` : ''}
      <tr><td style="padding:8px 0;font-size:14px;color:#6b7280;">Expiry Date</td><td style="padding:8px 0;font-size:14px;color:#d97706;font-weight:600;">${escapeHtml(expiryDate)}</td></tr>
    </table>
    ${facilityBadge(facilityName)}
    ${actionUrl ? actionButton(actionUrl, 'View Certificate') : ''}
  `;
  return {
    subject,
    html: wrapHtml(subject, body),
  };
}

function renderLowStock(data: EmailTemplateData): RenderedEmail {
  const { partName, partNumber, currentQty, minThreshold, facilityName } = data;
  const subject = `Low stock alert: ${partName}`;
  const body = `
    ${heading('Low Stock Alert')}
    <div style="background-color:#fffbeb;border-left:4px solid #f59e0b;padding:12px 16px;margin:0 0 16px;border-radius:0 4px 4px 0;">
      <p style="margin:0;font-size:14px;color:#92400e;font-weight:600;">Inventory is below the minimum threshold.</p>
    </div>
    <table role="presentation" style="width:100%;margin:16px 0;border-collapse:collapse;">
      <tr><td style="padding:8px 0;font-size:14px;color:#6b7280;width:140px;">Part</td><td style="padding:8px 0;font-size:14px;color:#111827;font-weight:600;">${escapeHtml(partName)}</td></tr>
      ${partNumber ? `<tr><td style="padding:8px 0;font-size:14px;color:#6b7280;">Part Number</td><td style="padding:8px 0;font-size:14px;color:#111827;">${escapeHtml(partNumber)}</td></tr>` : ''}
      <tr><td style="padding:8px 0;font-size:14px;color:#6b7280;">Current Qty</td><td style="padding:8px 0;font-size:14px;color:#dc2626;font-weight:600;">${escapeHtml(String(currentQty))}</td></tr>
      <tr><td style="padding:8px 0;font-size:14px;color:#6b7280;">Min Threshold</td><td style="padding:8px 0;font-size:14px;color:#111827;">${escapeHtml(String(minThreshold))}</td></tr>
    </table>
    ${facilityBadge(facilityName)}
  `;
  return {
    subject,
    html: wrapHtml(subject, body),
  };
}

function renderMaintenanceReminder(data: EmailTemplateData): RenderedEmail {
  const { maintenanceName, equipmentName, reason, facilityName, actionUrl } = data;
  const subject = `Maintenance reminder: ${equipmentName}`;
  const body = `
    ${heading('Maintenance Reminder')}
    ${paragraph(`A maintenance task requires attention:`)}
    <table role="presentation" style="width:100%;margin:16px 0;border-collapse:collapse;">
      <tr><td style="padding:8px 0;font-size:14px;color:#6b7280;width:120px;">Task</td><td style="padding:8px 0;font-size:14px;color:#111827;font-weight:600;">${escapeHtml(maintenanceName)}</td></tr>
      <tr><td style="padding:8px 0;font-size:14px;color:#6b7280;">Equipment</td><td style="padding:8px 0;font-size:14px;color:#111827;">${escapeHtml(equipmentName)}</td></tr>
      ${reason ? `<tr><td style="padding:8px 0;font-size:14px;color:#6b7280;">Reason</td><td style="padding:8px 0;font-size:14px;color:#111827;">${escapeHtml(reason)}</td></tr>` : ''}
    </table>
    ${facilityBadge(facilityName)}
    ${actionUrl ? actionButton(actionUrl, 'View Maintenance') : ''}
  `;
  return {
    subject,
    html: wrapHtml(subject, body),
  };
}

function renderScheduledReport(data: EmailTemplateData): RenderedEmail {
  const { companyName, period, stats } = data;
  const safeStats = isEmailTemplateRecord(stats) ? stats : {};
  const { woCompleted = 0, avgResolution = '-', teamActive = 0, incidents = 0 } = safeStats;
  const subject = `${companyName} — ${period} Maintenance Report`;
  const body = `
    ${heading(`${escapeHtml(period)} Report`)}
    ${paragraph(`Here is the maintenance summary for <strong>${escapeHtml(companyName)}</strong>:`)}
    <table role="presentation" style="width:100%;margin:16px 0;border-collapse:collapse;">
      <tr style="background-color:#f9fafb;">
        <td style="padding:12px 16px;font-size:14px;color:#6b7280;border:1px solid #e5e7eb;">Work Orders Completed</td>
        <td style="padding:12px 16px;font-size:20px;color:#111827;font-weight:700;border:1px solid #e5e7eb;text-align:center;">${escapeHtml(String(woCompleted))}</td>
      </tr>
      <tr>
        <td style="padding:12px 16px;font-size:14px;color:#6b7280;border:1px solid #e5e7eb;">Avg Resolution Time</td>
        <td style="padding:12px 16px;font-size:20px;color:#111827;font-weight:700;border:1px solid #e5e7eb;text-align:center;">${escapeHtml(String(avgResolution))}</td>
      </tr>
      <tr style="background-color:#f9fafb;">
        <td style="padding:12px 16px;font-size:14px;color:#6b7280;border:1px solid #e5e7eb;">Active Team Members</td>
        <td style="padding:12px 16px;font-size:20px;color:#111827;font-weight:700;border:1px solid #e5e7eb;text-align:center;">${escapeHtml(String(teamActive))}</td>
      </tr>
      <tr>
        <td style="padding:12px 16px;font-size:14px;color:#6b7280;border:1px solid #e5e7eb;">Incidents</td>
        <td style="padding:12px 16px;font-size:20px;color:#111827;font-weight:700;border:1px solid #e5e7eb;text-align:center;">${escapeHtml(String(incidents))}</td>
      </tr>
    </table>
  `;
  return {
    subject,
    html: wrapHtml(subject, body),
  };
}

function renderCounterThreshold(data: EmailTemplateData): RenderedEmail {
  const { equipmentName, currentReading, threshold, unit, facilityName, actionUrl } = data;
  const subject = `Counter threshold reached: ${equipmentName}`;
  const body = `
    ${heading('Counter Threshold Reached')}
    ${paragraph(`A monitored counter has reached its maintenance threshold:`)}
    <table role="presentation" style="width:100%;margin:16px 0;border-collapse:collapse;">
      <tr><td style="padding:8px 0;font-size:14px;color:#6b7280;width:140px;">Equipment</td><td style="padding:8px 0;font-size:14px;color:#111827;font-weight:600;">${escapeHtml(equipmentName)}</td></tr>
      <tr><td style="padding:8px 0;font-size:14px;color:#6b7280;">Current Reading</td><td style="padding:8px 0;font-size:14px;color:#d97706;font-weight:600;">${escapeHtml(String(currentReading))} ${escapeHtml(unit || '')}</td></tr>
      <tr><td style="padding:8px 0;font-size:14px;color:#6b7280;">Threshold</td><td style="padding:8px 0;font-size:14px;color:#111827;">${escapeHtml(String(threshold))} ${escapeHtml(unit || '')}</td></tr>
    </table>
    ${facilityBadge(facilityName)}
    ${actionUrl ? actionButton(actionUrl, 'View Equipment') : ''}
  `;
  return {
    subject,
    html: wrapHtml(subject, body),
  };
}

function renderWoOverdue(data: EmailTemplateData): RenderedEmail {
  const { woTitle, woNumber, daysOverdue, priority, facilityName, actionUrl } = data;
  const subject = `Overdue: Work Order #${woNumber} — ${daysOverdue} days late`;
  const body = `
    ${heading('Work Order Overdue')}
    <div style="background-color:#fef2f2;border-left:4px solid #dc2626;padding:12px 16px;margin:0 0 16px;border-radius:0 4px 4px 0;">
      <p style="margin:0;font-size:14px;color:#dc2626;font-weight:600;">This work order has exceeded its due date and requires immediate attention.</p>
    </div>
    <table role="presentation" style="width:100%;margin:16px 0;border-collapse:collapse;">
      <tr><td style="padding:8px 0;font-size:14px;color:#6b7280;width:120px;">Work Order</td><td style="padding:8px 0;font-size:14px;color:#111827;font-weight:600;">${escapeHtml(woTitle)} (#${escapeHtml(woNumber)})</td></tr>
      <tr><td style="padding:8px 0;font-size:14px;color:#6b7280;">Days Overdue</td><td style="padding:8px 0;font-size:14px;color:#dc2626;font-weight:600;">${escapeHtml(String(daysOverdue))}</td></tr>
      ${priority ? `<tr><td style="padding:8px 0;font-size:14px;color:#6b7280;">Priority</td><td style="padding:8px 0;font-size:14px;color:#111827;">${escapeHtml(priority)}</td></tr>` : ''}
    </table>
    ${facilityBadge(facilityName)}
    ${actionUrl ? actionButton(actionUrl, 'Resolve Now') : ''}
  `;
  return {
    subject,
    html: wrapHtml(subject, body),
  };
}

function renderCertificateExpired(data: EmailTemplateData): RenderedEmail {
  const { certName, certNumber, expiryDate, daysExpired, facilityName, actionUrl } = data;
  const subject = `Expired: ${certName} — action required`;
  const body = `
    ${heading('Certificate Expired')}
    <div style="background-color:#fef2f2;border-left:4px solid #dc2626;padding:12px 16px;margin:0 0 16px;border-radius:0 4px 4px 0;">
      <p style="margin:0;font-size:14px;color:#dc2626;font-weight:600;">This certificate has expired and requires immediate renewal.</p>
    </div>
    <table role="presentation" style="width:100%;margin:16px 0;border-collapse:collapse;">
      <tr><td style="padding:8px 0;font-size:14px;color:#6b7280;width:120px;">Certificate</td><td style="padding:8px 0;font-size:14px;color:#111827;font-weight:600;">${escapeHtml(certName)}</td></tr>
      ${certNumber ? `<tr><td style="padding:8px 0;font-size:14px;color:#6b7280;">Number</td><td style="padding:8px 0;font-size:14px;color:#111827;">${escapeHtml(certNumber)}</td></tr>` : ''}
      <tr><td style="padding:8px 0;font-size:14px;color:#6b7280;">Expired On</td><td style="padding:8px 0;font-size:14px;color:#dc2626;font-weight:600;">${escapeHtml(expiryDate)}</td></tr>
      ${daysExpired ? `<tr><td style="padding:8px 0;font-size:14px;color:#6b7280;">Days Expired</td><td style="padding:8px 0;font-size:14px;color:#dc2626;">${escapeHtml(String(daysExpired))}</td></tr>` : ''}
    </table>
    ${facilityBadge(facilityName)}
    ${actionUrl ? actionButton(actionUrl, 'Renew Certificate') : ''}
  `;
  return {
    subject,
    html: wrapHtml(subject, body),
  };
}

function renderStockOut(data: EmailTemplateData): RenderedEmail {
  const { partName, partNumber, facilityName, actionUrl } = data;
  const subject = `Out of stock: ${partName}`;
  const body = `
    ${heading('Out of Stock Alert')}
    <div style="background-color:#fef2f2;border-left:4px solid #dc2626;padding:12px 16px;margin:0 0 16px;border-radius:0 4px 4px 0;">
      <p style="margin:0;font-size:14px;color:#dc2626;font-weight:600;">CRITICAL: Inventory has been depleted.</p>
    </div>
    <table role="presentation" style="width:100%;margin:16px 0;border-collapse:collapse;">
      <tr><td style="padding:8px 0;font-size:14px;color:#6b7280;width:140px;">Part</td><td style="padding:8px 0;font-size:14px;color:#111827;font-weight:600;">${escapeHtml(partName)}</td></tr>
      ${partNumber ? `<tr><td style="padding:8px 0;font-size:14px;color:#6b7280;">Part Number</td><td style="padding:8px 0;font-size:14px;color:#111827;">${escapeHtml(partNumber)}</td></tr>` : ''}
      <tr><td style="padding:8px 0;font-size:14px;color:#6b7280;">Current Stock</td><td style="padding:8px 0;font-size:14px;color:#dc2626;font-weight:600;">0</td></tr>
    </table>
    ${facilityBadge(facilityName)}
    ${actionUrl ? actionButton(actionUrl, 'Order Now') : ''}
  `;
  return {
    subject,
    html: wrapHtml(subject, body),
  };
}

function renderMaintenanceOverdue(data: EmailTemplateData): RenderedEmail {
  const { maintenanceName, equipmentName, daysOverdue, facilityName, actionUrl } = data;
  const subject = `Overdue: Maintenance for ${equipmentName} — ${daysOverdue} days late`;
  const body = `
    ${heading('Maintenance Overdue')}
    <div style="background-color:#fef2f2;border-left:4px solid #dc2626;padding:12px 16px;margin:0 0 16px;border-radius:0 4px 4px 0;">
      <p style="margin:0;font-size:14px;color:#dc2626;font-weight:600;">This maintenance task is past due and requires immediate action.</p>
    </div>
    <table role="presentation" style="width:100%;margin:16px 0;border-collapse:collapse;">
      <tr><td style="padding:8px 0;font-size:14px;color:#6b7280;width:120px;">Task</td><td style="padding:8px 0;font-size:14px;color:#111827;font-weight:600;">${escapeHtml(maintenanceName)}</td></tr>
      <tr><td style="padding:8px 0;font-size:14px;color:#6b7280;">Equipment</td><td style="padding:8px 0;font-size:14px;color:#111827;">${escapeHtml(equipmentName)}</td></tr>
      <tr><td style="padding:8px 0;font-size:14px;color:#6b7280;">Days Overdue</td><td style="padding:8px 0;font-size:14px;color:#dc2626;font-weight:600;">${escapeHtml(String(daysOverdue))}</td></tr>
    </table>
    ${facilityBadge(facilityName)}
    ${actionUrl ? actionButton(actionUrl, 'Schedule Now') : ''}
  `;
  return {
    subject,
    html: wrapHtml(subject, body),
  };
}

function renderMaintenanceApproved(data: EmailTemplateData): RenderedEmail {
  const { maintenanceName, equipmentName, approvedBy, approvedAt, facilityName, actionUrl } = data;
  const subject = `Approved: Maintenance for ${equipmentName}`;
  const body = `
    ${heading('Maintenance Approved')}
    ${paragraph('A maintenance record has been approved:')}
    <table role="presentation" style="width:100%;margin:16px 0;border-collapse:collapse;">
      <tr><td style="padding:8px 0;font-size:14px;color:#6b7280;width:120px;">Task</td><td style="padding:8px 0;font-size:14px;color:#111827;font-weight:600;">${escapeHtml(maintenanceName)}</td></tr>
      <tr><td style="padding:8px 0;font-size:14px;color:#6b7280;">Equipment</td><td style="padding:8px 0;font-size:14px;color:#111827;">${escapeHtml(equipmentName)}</td></tr>
      ${approvedBy ? `<tr><td style="padding:8px 0;font-size:14px;color:#6b7280;">Approved By</td><td style="padding:8px 0;font-size:14px;color:#111827;">${escapeHtml(approvedBy)}</td></tr>` : ''}
      ${approvedAt ? `<tr><td style="padding:8px 0;font-size:14px;color:#6b7280;">Approved At</td><td style="padding:8px 0;font-size:14px;color:#111827;">${escapeHtml(approvedAt)}</td></tr>` : ''}
    </table>
    ${facilityBadge(facilityName)}
    ${actionUrl ? actionButton(actionUrl, 'View Record') : ''}
  `;
  return {
    subject,
    html: wrapHtml(subject, body),
  };
}

function renderMaintenanceRejected(data: EmailTemplateData): RenderedEmail {
  const { maintenanceName, equipmentName, rejectedBy, rejectedAt, reason, facilityName, actionUrl } = data;
  const subject = `Rejected: Maintenance for ${equipmentName} — action required`;
  const body = `
    ${heading('Maintenance Rejected')}
    <div style="background-color:#fef2f2;border-left:4px solid #dc2626;padding:12px 16px;margin:0 0 16px;border-radius:0 4px 4px 0;">
      <p style="margin:0;font-size:14px;color:#dc2626;font-weight:600;">A maintenance record has been rejected and requires correction.</p>
    </div>
    <table role="presentation" style="width:100%;margin:16px 0;border-collapse:collapse;">
      <tr><td style="padding:8px 0;font-size:14px;color:#6b7280;width:120px;">Task</td><td style="padding:8px 0;font-size:14px;color:#111827;font-weight:600;">${escapeHtml(maintenanceName)}</td></tr>
      <tr><td style="padding:8px 0;font-size:14px;color:#6b7280;">Equipment</td><td style="padding:8px 0;font-size:14px;color:#111827;">${escapeHtml(equipmentName)}</td></tr>
      ${rejectedBy ? `<tr><td style="padding:8px 0;font-size:14px;color:#6b7280;">Rejected By</td><td style="padding:8px 0;font-size:14px;color:#111827;">${escapeHtml(rejectedBy)}</td></tr>` : ''}
      ${rejectedAt ? `<tr><td style="padding:8px 0;font-size:14px;color:#6b7280;">Rejected At</td><td style="padding:8px 0;font-size:14px;color:#111827;">${escapeHtml(rejectedAt)}</td></tr>` : ''}
      ${reason ? `<tr><td style="padding:8px 0;font-size:14px;color:#6b7280;">Reason</td><td style="padding:8px 0;font-size:14px;color:#dc2626;">${escapeHtml(reason)}</td></tr>` : ''}
    </table>
    ${facilityBadge(facilityName)}
    ${actionUrl ? actionButton(actionUrl, 'View Record') : ''}
  `;
  return {
    subject,
    html: wrapHtml(subject, body),
  };
}

function renderRunningHoursDue(data: EmailTemplateData): RenderedEmail {
  const { equipmentName, currentReading, targetReading, hoursRemaining, unit, facilityName, actionUrl } = data;
  const subject = `Running hours due soon: ${equipmentName}`;
  const body = `
    ${heading('Running Hours Maintenance Due')}
    ${paragraph('Maintenance is approaching based on running hours:')}
    <table role="presentation" style="width:100%;margin:16px 0;border-collapse:collapse;">
      <tr><td style="padding:8px 0;font-size:14px;color:#6b7280;width:140px;">Equipment</td><td style="padding:8px 0;font-size:14px;color:#111827;font-weight:600;">${escapeHtml(equipmentName)}</td></tr>
      <tr><td style="padding:8px 0;font-size:14px;color:#6b7280;">Current Reading</td><td style="padding:8px 0;font-size:14px;color:#111827;">${escapeHtml(String(currentReading))} ${escapeHtml(unit || '')}</td></tr>
      <tr><td style="padding:8px 0;font-size:14px;color:#6b7280;">Target Reading</td><td style="padding:8px 0;font-size:14px;color:#111827;">${escapeHtml(String(targetReading))} ${escapeHtml(unit || '')}</td></tr>
      <tr><td style="padding:8px 0;font-size:14px;color:#6b7280;">Hours Remaining</td><td style="padding:8px 0;font-size:14px;color:#d97706;font-weight:600;">${escapeHtml(String(hoursRemaining))} ${escapeHtml(unit || '')}</td></tr>
    </table>
    ${facilityBadge(facilityName)}
    ${actionUrl ? actionButton(actionUrl, 'Schedule Maintenance') : ''}
  `;
  return {
    subject,
    html: wrapHtml(subject, body),
  };
}

function renderRunningHoursOverdue(data: EmailTemplateData): RenderedEmail {
  const { equipmentName, currentReading, targetReading, hoursOverdue, unit, facilityName, actionUrl } = data;
  const subject = `Overdue: Running hours for ${equipmentName} — ${hoursOverdue} ${unit || 'hours'} past`;
  const body = `
    ${heading('Running Hours Maintenance Overdue')}
    <div style="background-color:#fef2f2;border-left:4px solid #dc2626;padding:12px 16px;margin:0 0 16px;border-radius:0 4px 4px 0;">
      <p style="margin:0;font-size:14px;color:#dc2626;font-weight:600;">Maintenance is overdue based on running hours.</p>
    </div>
    <table role="presentation" style="width:100%;margin:16px 0;border-collapse:collapse;">
      <tr><td style="padding:8px 0;font-size:14px;color:#6b7280;width:140px;">Equipment</td><td style="padding:8px 0;font-size:14px;color:#111827;font-weight:600;">${escapeHtml(equipmentName)}</td></tr>
      <tr><td style="padding:8px 0;font-size:14px;color:#6b7280;">Current Reading</td><td style="padding:8px 0;font-size:14px;color:#111827;">${escapeHtml(String(currentReading))} ${escapeHtml(unit || '')}</td></tr>
      <tr><td style="padding:8px 0;font-size:14px;color:#6b7280;">Target Reading</td><td style="padding:8px 0;font-size:14px;color:#111827;">${escapeHtml(String(targetReading))} ${escapeHtml(unit || '')}</td></tr>
      <tr><td style="padding:8px 0;font-size:14px;color:#6b7280;">Hours Overdue</td><td style="padding:8px 0;font-size:14px;color:#dc2626;font-weight:600;">${escapeHtml(String(hoursOverdue))} ${escapeHtml(unit || '')}</td></tr>
    </table>
    ${facilityBadge(facilityName)}
    ${actionUrl ? actionButton(actionUrl, 'Schedule Immediately') : ''}
  `;
  return {
    subject,
    html: wrapHtml(subject, body),
  };
}

function renderSurveyDue(data: EmailTemplateData): RenderedEmail {
  const { surveyType, surveyorName, dueDate, daysRemaining, facilityName, actionUrl } = data;
  const subject = `Survey due: ${surveyType} — ${daysRemaining} days remaining`;
  const body = `
    ${heading('Survey Due Soon')}
    ${paragraph('A survey is approaching its due date:')}
    <table role="presentation" style="width:100%;margin:16px 0;border-collapse:collapse;">
      <tr><td style="padding:8px 0;font-size:14px;color:#6b7280;width:140px;">Survey Type</td><td style="padding:8px 0;font-size:14px;color:#111827;font-weight:600;">${escapeHtml(surveyType)}</td></tr>
      ${surveyorName ? `<tr><td style="padding:8px 0;font-size:14px;color:#6b7280;">Surveyor</td><td style="padding:8px 0;font-size:14px;color:#111827;">${escapeHtml(surveyorName)}</td></tr>` : ''}
      <tr><td style="padding:8px 0;font-size:14px;color:#6b7280;">Due Date</td><td style="padding:8px 0;font-size:14px;color:#d97706;font-weight:600;">${escapeHtml(dueDate)}</td></tr>
      <tr><td style="padding:8px 0;font-size:14px;color:#6b7280;">Days Remaining</td><td style="padding:8px 0;font-size:14px;color:#111827;">${escapeHtml(String(daysRemaining))}</td></tr>
    </table>
    ${facilityBadge(facilityName)}
    ${actionUrl ? actionButton(actionUrl, 'View Survey') : ''}
  `;
  return {
    subject,
    html: wrapHtml(subject, body),
  };
}

function renderSurveyOverdue(data: EmailTemplateData): RenderedEmail {
  const { surveyType, surveyorName, dueDate, daysOverdue, facilityName, actionUrl } = data;
  const subject = `Overdue: ${surveyType} — ${daysOverdue} days late`;
  const body = `
    ${heading('Survey Overdue')}
    <div style="background-color:#fef2f2;border-left:4px solid #dc2626;padding:12px 16px;margin:0 0 16px;border-radius:0 4px 4px 0;">
      <p style="margin:0;font-size:14px;color:#dc2626;font-weight:600;">This survey has passed its due date and requires immediate attention.</p>
    </div>
    <table role="presentation" style="width:100%;margin:16px 0;border-collapse:collapse;">
      <tr><td style="padding:8px 0;font-size:14px;color:#6b7280;width:140px;">Survey Type</td><td style="padding:8px 0;font-size:14px;color:#111827;font-weight:600;">${escapeHtml(surveyType)}</td></tr>
      ${surveyorName ? `<tr><td style="padding:8px 0;font-size:14px;color:#6b7280;">Surveyor</td><td style="padding:8px 0;font-size:14px;color:#111827;">${escapeHtml(surveyorName)}</td></tr>` : ''}
      <tr><td style="padding:8px 0;font-size:14px;color:#6b7280;">Due Date</td><td style="padding:8px 0;font-size:14px;color:#dc2626;font-weight:600;">${escapeHtml(dueDate)}</td></tr>
      <tr><td style="padding:8px 0;font-size:14px;color:#6b7280;">Days Overdue</td><td style="padding:8px 0;font-size:14px;color:#dc2626;font-weight:600;">${escapeHtml(String(daysOverdue))}</td></tr>
    </table>
    ${facilityBadge(facilityName)}
    ${actionUrl ? actionButton(actionUrl, 'Resolve Now') : ''}
  `;
  return {
    subject,
    html: wrapHtml(subject, body),
  };
}

function renderSystemAlert(data: EmailTemplateData): RenderedEmail {
  const { alertType, severity, message, details, actionUrl } = data;
  const severityText = safeText(severity);
  const severityLabel = severityText.toUpperCase() || 'ALERT';
  const colors: Record<string, string> = {
    info: '#3b82f6',
    warning: '#d97706',
    error: '#dc2626',
    critical: '#7f1d1d',
  };
  const color = colors[severityText] || colors.info;
  const subject = `System alert (${severityText || 'info'}): ${alertType}`;
  const body = `
    ${heading('System Alert')}
    <div style="background-color:${color}15;border-left:4px solid ${color};padding:12px 16px;margin:0 0 16px;border-radius:0 4px 4px 0;">
      <p style="margin:0;font-size:14px;color:${color};font-weight:600;">${escapeHtml(severityLabel)}: ${escapeHtml(alertType)}</p>
    </div>
    ${paragraph(escapeHtml(message))}
    ${details ? `<div style="background-color:#f9fafb;border-radius:8px;padding:16px;margin:16px 0;"><pre style="margin:0;font-size:13px;color:#374151;white-space:pre-wrap;">${escapeHtml(details)}</pre></div>` : ''}
    ${actionUrl ? actionButton(actionUrl, 'View Details') : ''}
  `;
  return {
    subject,
    html: wrapHtml(subject, body),
  };
}

function renderProcurementEvent(data: EmailTemplateData): RenderedEmail {
  const title = String(data.title || 'Procurement update');
  const message = String(data.message || 'A procurement workflow update is available.');
  const actionUrl = isSafeEmailUrl(data.actionUrl) ? data.actionUrl : undefined;
  const subject = title;
  const body = `${heading(title)}${paragraph(escapeHtml(message))}${actionUrl ? actionButton(actionUrl, 'Open in Neryth') : ''}`;
  return {
    subject,
    html: wrapHtml(subject, body),
  };
}

function renderEvaluationReviewRequest(data: EmailTemplateData): RenderedEmail {
  const companyName = safeText(data.companyName, 'Unknown company');
  const safeCompanySubject = companyName.replace(/[\r\n]+/g, ' ').slice(0, 160);
  const workspaceCode = safeText(data.workspaceCode, 'Unknown workspace');
  const ownerName = safeText(data.ownerName, 'Unknown owner');
  const ownerEmail = safeText(data.ownerEmail, 'Unknown email');
  const verifiedAt = safeText(data.verifiedAt, 'Unknown time');
  const adminReviewUrl = isSafeEmailUrl(data.adminReviewUrl) ? data.adminReviewUrl : undefined;
  const subject = `30-day evaluation review: ${safeCompanySubject}`;
  const body = `
    ${heading('Verified evaluation request')}
    ${paragraph('A verified 30-day evaluation request is waiting for platform-admin review.')}
    ${paragraph(`Company: <strong>${escapeHtml(companyName)}</strong>`)}
    ${paragraph(`Workspace: <strong>${escapeHtml(workspaceCode)}</strong>`)}
    ${paragraph(`Owner: <strong>${escapeHtml(ownerName)}</strong> (${escapeHtml(ownerEmail)})`)}
    ${paragraph(`Email verified at: <strong>${escapeHtml(verifiedAt)}</strong>`)}
    ${adminReviewUrl ? actionButton(adminReviewUrl, 'Review request') : ''}
    ${paragraph('The evaluation remains inactive until an authorized platform administrator approves it.')}
  `;
  return {
    subject,
    html: wrapHtml(subject, body),
  };
}

// Operator-only; fields are internal ids and times, never contact or device data.
function renderMobileDeletionRequestNotice(data: EmailTemplateData): RenderedEmail {
  const companyName = safeText(data.companyName, 'Unknown company');
  const companyId = safeText(data.companyId, 'Unknown id');
  const deletionRequestId = safeText(data.deletionRequestId, 'Unknown id');
  const userId = safeText(data.userId, 'Unknown id');
  const userRole = safeText(data.userRole, 'Unknown role');
  const requestedAt = safeText(data.requestedAt, 'Unknown time');
  const dueAt = safeText(data.dueAt, 'Unknown time');
  const dueDate = dueAt.slice(0, 10).replace(/[^0-9-]/g, '');
  const subject = `[Neryth] Account deletion request — due ${dueDate}`;
  const body = `
    ${heading('Account deletion request')}
    ${paragraph('A mobile user requested deletion of their account. Fulfil it within 30 days.')}
    ${paragraph(`Workspace: <strong>${escapeHtml(companyName)}</strong> (${escapeHtml(companyId)})`)}
    ${paragraph(`Request id: <strong>${escapeHtml(deletionRequestId)}</strong>`)}
    ${paragraph(`User id: <strong>${escapeHtml(userId)}</strong> (role ${escapeHtml(userRole)})`)}
    ${paragraph(`Requested at: <strong>${escapeHtml(requestedAt)}</strong>`)}
    ${paragraph(`Due by: <strong>${escapeHtml(dueAt)}</strong>`)}
  `;
  return {
    subject,
    html: wrapHtml(subject, body),
  };
}

// Operator-only; the tenant name and the inbox link, never the subject or message the tenant wrote.
function renderSupportThreadNotice(data: EmailTemplateData): RenderedEmail {
  const companyName = safeText(data.companyName, 'Unknown company');
  const createdAt = safeText(data.createdAt, 'Unknown time');
  const inboxUrl = isSafeEmailUrl(data.adminReviewUrl) ? data.adminReviewUrl : undefined;
  // Fixed subject: a tenant-chosen company name must not shape a genuine Neryth mail's subject (phishing).
  const subject = '[Neryth] New support request';
  const body = `
    ${heading('New support request')}
    ${paragraph('A tenant opened a support request. Read and answer it in the operator support inbox.')}
    ${paragraph(`Workspace: <strong>${escapeHtml(companyName)}</strong>`)}
    ${paragraph(`Opened at: <strong>${escapeHtml(createdAt)}</strong>`)}
    ${inboxUrl ? actionButton(inboxUrl, 'Open support inbox') : ''}
  `;
  return {
    subject,
    html: wrapHtml(subject, body),
  };
}

// ---------------------------------------------------------------------------
// Template registry
// ---------------------------------------------------------------------------

const templateRenderers: Record<EmailTemplateId, (data: EmailTemplateData) => RenderedEmail> = {
  WELCOME: renderWelcome,
  EMAIL_VERIFICATION: renderEmailVerification,
  PASSWORD_RESET: renderPasswordReset,
  SECURITY_PASSWORD_RESET: renderPasswordReset,
  SECURITY_NEW_DEVICE_LOGIN: renderNewDeviceLogin,
  SECURITY_DEVICE_DELETION_CONFIRMATION: renderDeviceDeletionConfirmation,
  SECURITY_PASSWORD_CHANGED: renderPasswordChanged,
  SECURITY_EMAIL_CHANGE_NEW: renderEmailChangeNew,
  SECURITY_EMAIL_CHANGE_OLD: renderEmailChangeOld,
  SECURITY_ACCOUNT_DEACTIVATED: renderAccountDeactivated,
  WO_ASSIGNED: renderWoAssigned,
  WO_COMPLETED: renderWoCompleted,
  WO_OVERDUE: renderWoOverdue,
  SLA_WARNING: renderSlaWarning,
  SLA_BREACH: renderSlaBreach,
  CERTIFICATE_EXPIRING: renderCertificateExpiring,
  CERTIFICATE_EXPIRED: renderCertificateExpired,
  LOW_STOCK: renderLowStock,
  STOCK_OUT: renderStockOut,
  MAINTENANCE_REMINDER: renderMaintenanceReminder,
  MAINTENANCE_OVERDUE: renderMaintenanceOverdue,
  MAINTENANCE_APPROVED: renderMaintenanceApproved,
  MAINTENANCE_REJECTED: renderMaintenanceRejected,
  RUNNING_HOURS_DUE: renderRunningHoursDue,
  RUNNING_HOURS_OVERDUE: renderRunningHoursOverdue,
  SURVEY_DUE: renderSurveyDue,
  SURVEY_OVERDUE: renderSurveyOverdue,
  SCHEDULED_REPORT: renderScheduledReport,
  COUNTER_THRESHOLD: renderCounterThreshold,
  SYSTEM_ALERT: renderSystemAlert,
  PROCUREMENT_EVENT: renderProcurementEvent,
  EVALUATION_REVIEW_REQUEST: renderEvaluationReviewRequest,
  MOBILE_DELETION_REQUEST_NOTICE: renderMobileDeletionRequestNotice,
  SUPPORT_THREAD_NOTICE: renderSupportThreadNotice,
};

/**
 * Render an email template by ID.
 * Returns { subject, html, text } ready for sendMail().
 */
export function renderEmailTemplate(
  templateId: EmailTemplateId,
  data: unknown,
): EmailTemplateResult {
  const renderer = templateRenderers[templateId];
  if (!renderer) {
    throw new Error(`Unknown email template: ${templateId}`);
  }
  const rendered = renderer(sanitizeEmailTemplateData(data));
  // The plain-text part is derived from the HTML so both always carry the same content and links.
  return { ...rendered, text: htmlToText(rendered.html) };
}
