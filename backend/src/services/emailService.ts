import crypto from 'node:crypto';
import { sendMail } from '../config/email';
import { escapeHtml as e } from '../utils/htmlEscape';

const APP_NAME = process.env.APP_NAME || 'Neryth';
const APP_URL = process.env.APP_URL || 'http://localhost:5173';

const PASSWORD_RESET_DIGEST_DOMAIN = 'neryth:password-reset-outbox:v1';

/**
 * Produces a non-reversible delivery-generation identifier for a 256-bit
 * password-reset token. The outbox persists this digest, never the bearer
 * credential itself; the worker reads the credential from the user record.
 */
export function passwordResetTokenDigest(resetToken: string): string {
    return crypto
        .createHash('sha256')
        .update(PASSWORD_RESET_DIGEST_DOMAIN)
        .update('\0')
        .update(resetToken, 'utf8')
        .digest('hex');
}

// ============================================
// Shared HTML wrapper
// ============================================

function wrapHtml(title: string, body: string): string {
    return `
<!DOCTYPE html>
<html>
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>${title}</title>
    <style>
        body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; margin: 0; padding: 0; background: #f5f5f4; }
        .container { max-width: 560px; margin: 40px auto; background: #ffffff; border-radius: 12px; overflow: hidden; box-shadow: 0 1px 3px rgba(0,0,0,0.1); }
        .header { background: #0f766e; padding: 24px 32px; }
        .header h1 { color: #ffffff; font-size: 20px; margin: 0; }
        .body { padding: 32px; }
        .body p { color: #44403c; font-size: 15px; line-height: 1.6; margin: 0 0 16px; }
        .btn { display: inline-block; background: #0f766e; color: #ffffff !important; text-decoration: none; padding: 12px 28px; border-radius: 8px; font-weight: 600; font-size: 14px; margin: 8px 0; }
        .info-box { background: #f5f5f4; border-radius: 8px; padding: 16px; margin: 16px 0; }
        .info-box p { margin: 4px 0; font-size: 14px; }
        .info-label { color: #78716c; font-size: 12px; text-transform: uppercase; letter-spacing: 0.5px; }
        .info-value { color: #1c1917; font-size: 16px; font-weight: 600; font-family: monospace; }
        .footer { padding: 20px 32px; border-top: 1px solid #e7e5e4; text-align: center; }
        .footer p { color: #a8a29e; font-size: 12px; margin: 0; }
        .warning { color: #b45309; font-size: 13px; }
    </style>
</head>
<body>
    <div class="container">
        <div class="header"><h1>${APP_NAME}</h1></div>
        <div class="body">${body}</div>
        <div class="footer"><p>&copy; ${new Date().getFullYear()} ${APP_NAME}. All rights reserved.</p></div>
    </div>
</body>
</html>`;
}

// ============================================
// Email: Verification
// ============================================

export async function sendVerificationEmail(
    to: string,
    token: string,
    name: string
): Promise<boolean> {
    const verifyUrl = `${APP_URL}/verify-email?token=${token}`;
    const html = wrapHtml('Verify Your Email', `
        <p>Hi <strong>${e(name)}</strong>,</p>
        <p>Your account has been created. Please verify your email address to receive your login credentials.</p>
        <p style="text-align: center;">
            <a href="${verifyUrl}" class="btn">Verify Email Address</a>
        </p>
        <p class="warning">This link expires in 24 hours. If you didn't request this, please ignore this email.</p>
        <p style="font-size: 12px; color: #a8a29e;">If the button doesn't work, copy and paste this URL:<br>${verifyUrl}</p>
    `);

    return sendMail({
        to,
        subject: `${APP_NAME} — Verify Your Email Address`,
        html,
        text: `Hi ${e(name)}, verify your email: ${verifyUrl}`,
    });
}

// ============================================
// Email: Welcome (account created with credentials)
// ============================================

export async function sendWelcomeEmail(
    to: string,
    username: string,
    password: string,
    name: string
): Promise<boolean> {
    const loginUrl = `${APP_URL}/login`;
    const html = wrapHtml('Welcome to ' + APP_NAME, `
        <p>Hi <strong>${e(name)}</strong>,</p>
        <p>Your account has been created. Below are your login credentials:</p>
        <div class="info-box">
            <p class="info-label">Username</p>
            <p class="info-value">${e(username)}</p>
        </div>
        <div class="info-box">
            <p class="info-label">Temporary Password</p>
            <p class="info-value">${e(password)}</p>
        </div>
        <p class="warning"><strong>Important:</strong> Please change your password after your first login. This password will not be shown again.</p>
        <p style="text-align: center;">
            <a href="${loginUrl}" class="btn">Go to Login</a>
        </p>
    `);

    return sendMail({
        to,
        subject: `${APP_NAME} — Welcome! Your account is ready`,
        html,
        text: `Hi ${e(name)}, welcome to ${APP_NAME}! Your username: ${e(username)}, password: ${e(password)}. Login at: ${loginUrl}. Please change your password after your first login.`,
    });
}

// ============================================
// Email: Welcome with full details (after verification)
// ============================================

export async function sendWelcomeEmailWithDetails(
    to: string,
    username: string,
    password: string,
    name: string,
    companyName: string,
    invitedByName: string,
    registeredAt: Date
): Promise<boolean> {
    const loginUrl = `${APP_URL}/login`;
    const formattedDate = new Date(registeredAt).toLocaleDateString('en-US', {
        year: 'numeric',
        month: 'long',
        day: 'numeric'
    });

    const html = wrapHtml('Welcome to ' + APP_NAME, `
        <p>Hi <strong>${e(name)}</strong>,</p>
        <p>Your email has been verified and your account is now active. Below are your login credentials:</p>
        <div class="info-box">
            <p class="info-label">Username</p>
            <p class="info-value">${e(username)}</p>
        </div>
        <div class="info-box">
            <p class="info-label">Temporary Password</p>
            <p class="info-value">${e(password)}</p>
        </div>
        <div class="info-box">
            <p class="info-label">Company</p>
            <p class="info-value">${e(companyName)}</p>
            <p class="info-label">Registered By</p>
            <p class="info-value">${e(invitedByName)}</p>
            <p class="info-label">Registration Date</p>
            <p class="info-value">${formattedDate}</p>
        </div>
        <p class="warning"><strong>Important:</strong> Please change your password after your first login. This password will not be shown again.</p>
        <p style="text-align: center;">
            <a href="${loginUrl}" class="btn">Go to Login</a>
        </p>
        <p class="warning">Do not share these credentials with anyone.</p>
    `);

    return sendMail({
        to,
        subject: `${APP_NAME} — Welcome! Your Account is Active`,
        html,
        text: `Hi ${e(name)}, welcome to ${APP_NAME}! Your username: ${e(username)}, password: ${e(password)}. Company: ${e(companyName)}, Registered by: ${e(invitedByName)}, Date: ${formattedDate}. Login at: ${loginUrl}. Please change your password after your first login.`,
    });
}

export async function sendPasswordEmail(
    to: string,
    username: string,
    password: string,
    name: string
): Promise<boolean> {
    const loginUrl = `${APP_URL}/login`;
    const html = wrapHtml('Your Login Credentials', `
        <p>Hi <strong>${e(name)}</strong>,</p>
        <p>Your email has been verified. Here are your login credentials:</p>
        <div class="info-box">
            <p class="info-label">Username</p>
            <p class="info-value">${e(username)}</p>
        </div>
        <div class="info-box">
            <p class="info-label">Password</p>
            <p class="info-value">${e(password)}</p>
        </div>
        <p><strong>Important:</strong> Please change your password after your first login.</p>
        <p style="text-align: center;">
            <a href="${loginUrl}" class="btn">Go to Login</a>
        </p>
        <p class="warning">Do not share these credentials with anyone.</p>
    `);

    return sendMail({
        to,
        subject: `${APP_NAME} — Your Login Credentials`,
        html,
        text: `Hi ${e(name)}, your username: ${e(username)}, password: ${e(password)}. Login at: ${loginUrl}`,
    });
}

// ============================================
// Email: New device alert
// ============================================

export async function sendNewDeviceAlert(
    to: string,
    deviceInfo: { browser?: string; os?: string; deviceType?: string },
    ipAddress: string,
    name: string
): Promise<boolean> {
    const deviceDesc = [deviceInfo.browser, deviceInfo.os].filter(Boolean).join(' on ') || 'Unknown device';
    const html = wrapHtml('New Device Login', `
        <p>Hi <strong>${e(name)}</strong>,</p>
        <p>A new device was used to sign in to your account:</p>
        <div class="info-box">
            <p><strong>Device:</strong> ${e(deviceDesc)}</p>
            <p><strong>Type:</strong> ${deviceInfo.deviceType || 'Unknown'}</p>
            <p><strong>IP Address:</strong> ${ipAddress}</p>
            <p><strong>Time:</strong> ${new Date().toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })}</p>
        </div>
        <p>If this was you, you can ignore this email.</p>
        <p class="warning">If you don't recognize this login, change your password immediately and contact your administrator.</p>
    `);

    return sendMail({
        to,
        subject: `${APP_NAME} — New Device Login Detected`,
        html,
        text: `Hi ${e(name)}, new device login: ${e(deviceDesc)} from ${ipAddress}. If not you, change your password.`,
    });
}

// ============================================
// Email: Device deletion confirmation
// ============================================

export async function sendDeviceDeletionConfirmation(
    to: string,
    deviceInfo: { browser?: string; os?: string; deviceType?: string },
    confirmToken: string,
    name: string
): Promise<boolean> {
    const confirmUrl = `${APP_URL}/devices/confirm-delete?token=${confirmToken}`;
    const deviceDesc = [deviceInfo.browser, deviceInfo.os].filter(Boolean).join(' on ') || 'Unknown device';
    const html = wrapHtml('Confirm Device Removal', `
        <p>Hi <strong>${e(name)}</strong>,</p>
        <p>You requested to remove the following device from your account:</p>
        <div class="info-box">
            <p><strong>Device:</strong> ${e(deviceDesc)}</p>
            <p><strong>Type:</strong> ${deviceInfo.deviceType || 'Unknown'}</p>
        </div>
        <p>Click below to confirm the removal. The device will be logged out immediately.</p>
        <p style="text-align: center;">
            <a href="${confirmUrl}" class="btn">Confirm Device Removal</a>
        </p>
        <p class="warning">This link expires in 1 hour.</p>
    `);

    return sendMail({
        to,
        subject: `${APP_NAME} — Confirm Device Removal`,
        html,
        text: `Hi ${e(name)}, confirm removal of device (${e(deviceDesc)}): ${confirmUrl}`,
    });
}

// ============================================
// Email: Password reset
// ============================================

export async function sendPasswordResetEmail(
    to: string,
    resetToken: string,
    name: string
): Promise<boolean> {
    const resetUrl = `${APP_URL}/reset-password?token=${resetToken}`;
    const html = wrapHtml('Reset Your Password', `
        <p>Hi <strong>${e(name)}</strong>,</p>
        <p>We received a request to reset your password. Click the button below to set a new password:</p>
        <p style="text-align: center;">
            <a href="${resetUrl}" class="btn">Reset Password</a>
        </p>
        <p class="warning">This link expires in 1 hour. If you didn't request this, please ignore this email.</p>
        <p style="font-size: 12px; color: #a8a29e;">If the button doesn't work, copy and paste this URL:<br>${resetUrl}</p>
    `);

    return sendMail({
        to,
        subject: `${APP_NAME} — Password Reset Request`,
        html,
        text: `Hi ${e(name)}, reset your password: ${resetUrl}`,
    });
}

// ============================================
// Notification Emails (18 Types)
// ============================================

// Work Order Notifications
export async function sendWorkOrderAssignedEmail(
    to: string,
    name: string,
    woNumber: string,
    woTitle: string,
    equipmentName?: string,
    dueDate?: string,
    facilityName?: string,
    actionUrl?: string
): Promise<boolean> {
    const html = wrapHtml('Work Order Assigned', `
        <p>Hi <strong>${e(name)}</strong>,</p>
        <p>A work order has been assigned to you:</p>
        <div class="info-box">
            <p class="info-label">Work Order</p>
            <p class="info-value">#${woNumber} — ${woTitle}</p>
            ${equipmentName ? `<p class="info-label">Equipment</p><p class="info-value">${equipmentName}</p>` : ''}
            ${dueDate ? `<p class="info-label">Due Date</p><p class="info-value">${dueDate}</p>` : ''}
            ${facilityName ? `<p class="info-label">Facility</p><p class="info-value">${facilityName}</p>` : ''}
        </div>
        ${actionUrl ? `<p style="text-align: center;"><a href="${actionUrl}" class="btn">View Work Order</a></p>` : ''}
    `);

    return sendMail({
        to,
        subject: `${APP_NAME} — Work Order #${woNumber} Assigned`,
        html,
        text: `Hi ${e(name)}, Work Order #${woNumber} "${woTitle}" has been assigned to you.${equipmentName ? ` Equipment: ${equipmentName}.` : ''}${dueDate ? ` Due: ${dueDate}.` : ''}${facilityName ? ` Facility: ${facilityName}.` : ''}`,
    });
}

export async function sendWorkOrderCompletedEmail(
    to: string,
    woNumber: string,
    woTitle: string,
    completedBy: string,
    facilityName?: string
): Promise<boolean> {
    const html = wrapHtml('Work Order Completed', `
        <p>Work order <strong>#${woNumber}</strong> has been completed.</p>
        <div class="info-box">
            <p class="info-label">Title</p>
            <p class="info-value">${woTitle}</p>
            <p class="info-label">Completed By</p>
            <p class="info-value">${completedBy}</p>
            ${facilityName ? `<p class="info-label">Facility</p><p class="info-value">${facilityName}</p>` : ''}
        </div>
    `);

    return sendMail({
        to,
        subject: `${APP_NAME} — Work Order #${woNumber} Completed`,
        html,
        text: `Work Order #${woNumber} "${woTitle}" completed by ${completedBy}.${facilityName ? ` Facility: ${facilityName}.` : ''}`,
    });
}

export async function sendWorkOrderOverdueEmail(
    to: string,
    woNumber: string,
    woTitle: string,
    daysOverdue: number,
    priority?: string,
    facilityName?: string,
    actionUrl?: string
): Promise<boolean> {
    const html = wrapHtml('Work Order Overdue', `
        <p class="warning"><strong>URGENT:</strong> A work order has exceeded its due date.</p>
        <div class="info-box">
            <p class="info-label">Work Order</p>
            <p class="info-value">#${woNumber} — ${woTitle}</p>
            <p class="info-label">Days Overdue</p>
            <p class="info-value" style="color: #dc2626;">${daysOverdue}</p>
            ${priority ? `<p class="info-label">Priority</p><p class="info-value">${priority}</p>` : ''}
            ${facilityName ? `<p class="info-label">Facility</p><p class="info-value">${facilityName}</p>` : ''}
        </div>
        ${actionUrl ? `<p style="text-align: center;"><a href="${actionUrl}" class="btn">Resolve Now</a></p>` : ''}
    `);

    return sendMail({
        to,
        subject: `${APP_NAME} — OVERDUE: Work Order #${woNumber}`,
        html,
        text: `URGENT: Work Order #${woNumber} "${woTitle}" is ${daysOverdue} days overdue.${priority ? ` Priority: ${priority}.` : ''}${facilityName ? ` Facility: ${facilityName}.` : ''}`,
    });
}

// SLA Notifications
export async function sendSLAWarningEmail(
    to: string,
    woNumber: string,
    woTitle: string,
    timeRemaining: string,
    facilityName?: string,
    actionUrl?: string
): Promise<boolean> {
    const html = wrapHtml('SLA Warning', `
        <p>Work order <strong>#${woNumber}</strong> is approaching its SLA deadline.</p>
        <div class="info-box">
            <p class="info-label">Title</p>
            <p class="info-value">${woTitle}</p>
            <p class="info-label">Time Remaining</p>
            <p class="info-value" style="color: #d97706;">${timeRemaining}</p>
            ${facilityName ? `<p class="info-label">Facility</p><p class="info-value">${facilityName}</p>` : ''}
        </div>
        ${actionUrl ? `<p style="text-align: center;"><a href="${actionUrl}" class="btn">View Work Order</a></p>` : ''}
    `);

    return sendMail({
        to,
        subject: `${APP_NAME} — SLA Warning: WO #${woNumber}`,
        html,
        text: `SLA Warning: Work Order #${woNumber} "${woTitle}" has ${timeRemaining} remaining.${facilityName ? ` Facility: ${facilityName}.` : ''}`,
    });
}

export async function sendSLABreachEmail(
    to: string,
    woNumber: string,
    woTitle: string,
    timeOverdue: string,
    escalationLevel?: number,
    facilityName?: string,
    actionUrl?: string
): Promise<boolean> {
    const html = wrapHtml('SLA Breach', `
        <p class="warning"><strong>CRITICAL:</strong> SLA target has been exceeded.</p>
        <div class="info-box">
            <p class="info-label">Work Order</p>
            <p class="info-value">#${woNumber} — ${woTitle}</p>
            <p class="info-label">Time Overdue</p>
            <p class="info-value" style="color: #dc2626;">${timeOverdue}</p>
            ${escalationLevel ? `<p class="info-label">Escalation Level</p><p class="info-value">${escalationLevel}</p>` : ''}
            ${facilityName ? `<p class="info-label">Facility</p><p class="info-value">${facilityName}</p>` : ''}
        </div>
        ${actionUrl ? `<p style="text-align: center;"><a href="${actionUrl}" class="btn">Resolve Immediately</a></p>` : ''}
    `);

    return sendMail({
        to,
        subject: `${APP_NAME} — SLA BREACH: WO #${woNumber}`,
        html,
        text: `SLA BREACH: Work Order #${woNumber} "${woTitle}" is overdue by ${timeOverdue}.${escalationLevel ? ` Escalation: ${escalationLevel}.` : ''}${facilityName ? ` Facility: ${facilityName}.` : ''}`,
    });
}

// Certificate Notifications
export async function sendCertificateExpiringEmail(
    to: string,
    certName: string,
    expiryDate: string,
    certNumber?: string,
    facilityName?: string,
    actionUrl?: string
): Promise<boolean> {
    const html = wrapHtml('Certificate Expiring Soon', `
        <p>The following certificate is approaching its expiry date:</p>
        <div class="info-box">
            <p class="info-label">Certificate</p>
            <p class="info-value">${certName}</p>
            ${certNumber ? `<p class="info-label">Number</p><p class="info-value">${certNumber}</p>` : ''}
            <p class="info-label">Expiry Date</p>
            <p class="info-value" style="color: #d97706;">${expiryDate}</p>
            ${facilityName ? `<p class="info-label">Facility</p><p class="info-value">${facilityName}</p>` : ''}
        </div>
        ${actionUrl ? `<p style="text-align: center;"><a href="${actionUrl}" class="btn">View Certificate</a></p>` : ''}
    `);

    return sendMail({
        to,
        subject: `${APP_NAME} — Certificate Expiring: ${certName}`,
        html,
        text: `Certificate "${certName}"${certNumber ? ` (${certNumber})` : ''} expires on ${expiryDate}.${facilityName ? ` Facility: ${facilityName}.` : ''}`,
    });
}

export async function sendCertificateExpiredEmail(
    to: string,
    certName: string,
    expiryDate: string,
    daysExpired: number,
    certNumber?: string,
    facilityName?: string,
    actionUrl?: string
): Promise<boolean> {
    const html = wrapHtml('Certificate Expired', `
        <p class="warning"><strong>CRITICAL:</strong> A certificate has expired and requires immediate renewal.</p>
        <div class="info-box">
            <p class="info-label">Certificate</p>
            <p class="info-value">${certName}</p>
            ${certNumber ? `<p class="info-label">Number</p><p class="info-value">${certNumber}</p>` : ''}
            <p class="info-label">Expired On</p>
            <p class="info-value" style="color: #dc2626;">${expiryDate}</p>
            <p class="info-label">Days Expired</p>
            <p class="info-value" style="color: #dc2626;">${daysExpired}</p>
            ${facilityName ? `<p class="info-label">Facility</p><p class="info-value">${facilityName}</p>` : ''}
        </div>
        ${actionUrl ? `<p style="text-align: center;"><a href="${actionUrl}" class="btn">Renew Certificate</a></p>` : ''}
    `);

    return sendMail({
        to,
        subject: `${APP_NAME} — EXPIRED: ${certName}`,
        html,
        text: `CRITICAL: Certificate "${certName}"${certNumber ? ` (${certNumber})` : ''} expired on ${expiryDate} (${daysExpired} days ago).${facilityName ? ` Facility: ${facilityName}.` : ''}`,
    });
}

// Inventory Notifications
export async function sendLowStockEmail(
    to: string,
    partName: string,
    currentQty: number,
    minThreshold: number,
    partNumber?: string,
    facilityName?: string,
    actionUrl?: string
): Promise<boolean> {
    const html = wrapHtml('Low Stock Alert', `
        <p>Inventory is below the minimum threshold:</p>
        <div class="info-box">
            <p class="info-label">Part</p>
            <p class="info-value">${partName}</p>
            ${partNumber ? `<p class="info-label">Part Number</p><p class="info-value">${partNumber}</p>` : ''}
            <p class="info-label">Current Quantity</p>
            <p class="info-value" style="color: #d97706;">${currentQty}</p>
            <p class="info-label">Min Threshold</p>
            <p class="info-value">${minThreshold}</p>
            ${facilityName ? `<p class="info-label">Facility</p><p class="info-value">${facilityName}</p>` : ''}
        </div>
        ${actionUrl ? `<p style="text-align: center;"><a href="${actionUrl}" class="btn">View Inventory</a></p>` : ''}
    `);

    return sendMail({
        to,
        subject: `${APP_NAME} — Low Stock: ${partName}`,
        html,
        text: `Low stock: ${partName}${partNumber ? ` (${partNumber})` : ''} — current: ${currentQty}, minimum: ${minThreshold}.${facilityName ? ` Facility: ${facilityName}.` : ''}`,
    });
}

export async function sendStockOutEmail(
    to: string,
    partName: string,
    partNumber?: string,
    facilityName?: string,
    actionUrl?: string
): Promise<boolean> {
    const html = wrapHtml('Out of Stock Alert', `
        <p class="warning"><strong>CRITICAL:</strong> A part is completely out of stock.</p>
        <div class="info-box">
            <p class="info-label">Part</p>
            <p class="info-value">${partName}</p>
            ${partNumber ? `<p class="info-label">Part Number</p><p class="info-value">${partNumber}</p>` : ''}
            <p class="info-label">Current Stock</p>
            <p class="info-value" style="color: #dc2626;">0</p>
            ${facilityName ? `<p class="info-label">Facility</p><p class="info-value">${facilityName}</p>` : ''}
        </div>
        ${actionUrl ? `<p style="text-align: center;"><a href="${actionUrl}" class="btn">Order Now</a></p>` : ''}
    `);

    return sendMail({
        to,
        subject: `${APP_NAME} — OUT OF STOCK: ${partName}`,
        html,
        text: `CRITICAL: ${partName}${partNumber ? ` (${partNumber})` : ''} is out of stock (quantity: 0).${facilityName ? ` Facility: ${facilityName}.` : ''}`,
    });
}

// Maintenance Notifications
export async function sendMaintenanceReminderEmail(
    to: string,
    maintenanceName: string,
    equipmentName: string,
    facilityName?: string,
    reason?: string,
    actionUrl?: string
): Promise<boolean> {
    const html = wrapHtml('Maintenance Reminder', `
        <p>A maintenance task requires attention:</p>
        <div class="info-box">
            <p class="info-label">Task</p>
            <p class="info-value">${maintenanceName}</p>
            <p class="info-label">Equipment</p>
            <p class="info-value">${equipmentName}</p>
            ${reason ? `<p class="info-label">Reason</p><p class="info-value">${reason}</p>` : ''}
            ${facilityName ? `<p class="info-label">Facility</p><p class="info-value">${facilityName}</p>` : ''}
        </div>
        ${actionUrl ? `<p style="text-align: center;"><a href="${actionUrl}" class="btn">View Maintenance</a></p>` : ''}
    `);

    return sendMail({
        to,
        subject: `${APP_NAME} — Maintenance Due: ${equipmentName}`,
        html,
        text: `Maintenance reminder: "${maintenanceName}" for ${equipmentName}.${reason ? ` Reason: ${reason}.` : ''}${facilityName ? ` Facility: ${facilityName}.` : ''}`,
    });
}

export async function sendMaintenanceOverdueEmail(
    to: string,
    maintenanceName: string,
    equipmentName: string,
    daysOverdue: number,
    facilityName?: string,
    actionUrl?: string
): Promise<boolean> {
    const html = wrapHtml('Maintenance Overdue', `
        <p class="warning"><strong>URGENT:</strong> Maintenance is past due.</p>
        <div class="info-box">
            <p class="info-label">Task</p>
            <p class="info-value">${maintenanceName}</p>
            <p class="info-label">Equipment</p>
            <p class="info-value">${equipmentName}</p>
            <p class="info-label">Days Overdue</p>
            <p class="info-value" style="color: #dc2626;">${daysOverdue}</p>
            ${facilityName ? `<p class="info-label">Facility</p><p class="info-value">${facilityName}</p>` : ''}
        </div>
        ${actionUrl ? `<p style="text-align: center;"><a href="${actionUrl}" class="btn">Schedule Now</a></p>` : ''}
    `);

    return sendMail({
        to,
        subject: `${APP_NAME} — OVERDUE: ${equipmentName} Maintenance`,
        html,
        text: `URGENT: Maintenance "${maintenanceName}" for ${equipmentName} is ${daysOverdue} days overdue.${facilityName ? ` Facility: ${facilityName}.` : ''}`,
    });
}

export async function sendMaintenanceApprovedEmail(
    to: string,
    maintenanceName: string,
    equipmentName: string,
    approvedBy: string,
    facilityName?: string,
    actionUrl?: string
): Promise<boolean> {
    const html = wrapHtml('Maintenance Approved', `
        <p>A maintenance record has been approved:</p>
        <div class="info-box">
            <p class="info-label">Task</p>
            <p class="info-value">${maintenanceName}</p>
            <p class="info-label">Equipment</p>
            <p class="info-value">${equipmentName}</p>
            <p class="info-label">Approved By</p>
            <p class="info-value">${approvedBy}</p>
            ${facilityName ? `<p class="info-label">Facility</p><p class="info-value">${facilityName}</p>` : ''}
        </div>
        ${actionUrl ? `<p style="text-align: center;"><a href="${actionUrl}" class="btn">View Record</a></p>` : ''}
    `);

    return sendMail({
        to,
        subject: `${APP_NAME} — Maintenance Approved: ${equipmentName}`,
        html,
        text: `Maintenance "${maintenanceName}" for ${equipmentName} approved by ${approvedBy}.${facilityName ? ` Facility: ${facilityName}.` : ''}`,
    });
}

export async function sendMaintenanceRejectedEmail(
    to: string,
    maintenanceName: string,
    equipmentName: string,
    rejectedBy: string,
    reason?: string,
    facilityName?: string,
    actionUrl?: string
): Promise<boolean> {
    const html = wrapHtml('Maintenance Rejected', `
        <p class="warning">A maintenance record has been rejected and requires correction.</p>
        <div class="info-box">
            <p class="info-label">Task</p>
            <p class="info-value">${maintenanceName}</p>
            <p class="info-label">Equipment</p>
            <p class="info-value">${equipmentName}</p>
            <p class="info-label">Rejected By</p>
            <p class="info-value">${rejectedBy}</p>
            ${reason ? `<p class="info-label">Reason</p><p class="info-value" style="color: #dc2626;">${reason}</p>` : ''}
            ${facilityName ? `<p class="info-label">Facility</p><p class="info-value">${facilityName}</p>` : ''}
        </div>
        ${actionUrl ? `<p style="text-align: center;"><a href="${actionUrl}" class="btn">View Record</a></p>` : ''}
    `);

    return sendMail({
        to,
        subject: `${APP_NAME} — Maintenance Rejected: ${equipmentName}`,
        html,
        text: `Maintenance "${maintenanceName}" for ${equipmentName} rejected by ${rejectedBy}.${reason ? ` Reason: ${reason}.` : ''}${facilityName ? ` Facility: ${facilityName}.` : ''}`,
    });
}

// Running Hours Notifications
export async function sendRunningHoursDueEmail(
    to: string,
    equipmentName: string,
    currentReading: number,
    targetReading: number,
    hoursRemaining: number,
    unit: string = 'hours',
    facilityName?: string,
    actionUrl?: string
): Promise<boolean> {
    const html = wrapHtml('Running Hours Maintenance Due', `
        <p>Maintenance is approaching based on running hours:</p>
        <div class="info-box">
            <p class="info-label">Equipment</p>
            <p class="info-value">${equipmentName}</p>
            <p class="info-label">Current Reading</p>
            <p class="info-value">${currentReading} ${unit}</p>
            <p class="info-label">Target Reading</p>
            <p class="info-value">${targetReading} ${unit}</p>
            <p class="info-label">${unit.charAt(0).toUpperCase() + unit.slice(1)} Remaining</p>
            <p class="info-value" style="color: #d97706;">${hoursRemaining}</p>
            ${facilityName ? `<p class="info-label">Facility</p><p class="info-value">${facilityName}</p>` : ''}
        </div>
        ${actionUrl ? `<p style="text-align: center;"><a href="${actionUrl}" class="btn">Schedule Maintenance</a></p>` : ''}
    `);

    return sendMail({
        to,
        subject: `${APP_NAME} — Running Hours Due: ${equipmentName}`,
        html,
        text: `Running hours maintenance due for ${equipmentName}: ${currentReading}/${targetReading} ${unit} (${hoursRemaining} ${unit} remaining).${facilityName ? ` Facility: ${facilityName}.` : ''}`,
    });
}

export async function sendRunningHoursOverdueEmail(
    to: string,
    equipmentName: string,
    currentReading: number,
    targetReading: number,
    hoursOverdue: number,
    unit: string = 'hours',
    facilityName?: string,
    actionUrl?: string
): Promise<boolean> {
    const html = wrapHtml('Running Hours Maintenance Overdue', `
        <p class="warning"><strong>URGENT:</strong> Maintenance is overdue based on running hours.</p>
        <div class="info-box">
            <p class="info-label">Equipment</p>
            <p class="info-value">${equipmentName}</p>
            <p class="info-label">Current Reading</p>
            <p class="info-value">${currentReading} ${unit}</p>
            <p class="info-label">Target Reading</p>
            <p class="info-value">${targetReading} ${unit}</p>
            <p class="info-label">${unit.charAt(0).toUpperCase() + unit.slice(1)} Overdue</p>
            <p class="info-value" style="color: #dc2626;">${hoursOverdue}</p>
            ${facilityName ? `<p class="info-label">Facility</p><p class="info-value">${facilityName}</p>` : ''}
        </div>
        ${actionUrl ? `<p style="text-align: center;"><a href="${actionUrl}" class="btn">Schedule Immediately</a></p>` : ''}
    `);

    return sendMail({
        to,
        subject: `${APP_NAME} — OVERDUE: ${equipmentName} Running Hours`,
        html,
        text: `URGENT: Running hours OVERDUE for ${equipmentName}: ${currentReading}/${targetReading} ${unit} (${hoursOverdue} ${unit} past due).${facilityName ? ` Facility: ${facilityName}.` : ''}`,
    });
}

// Survey Notifications
export async function sendSurveyDueEmail(
    to: string,
    surveyType: string,
    dueDate: string,
    daysRemaining: number,
    surveyorName?: string,
    facilityName?: string,
    actionUrl?: string
): Promise<boolean> {
    const html = wrapHtml('Survey Due Soon', `
        <p>A survey is approaching its due date:</p>
        <div class="info-box">
            <p class="info-label">Survey Type</p>
            <p class="info-value">${surveyType}</p>
            ${surveyorName ? `<p class="info-label">Surveyor</p><p class="info-value">${surveyorName}</p>` : ''}
            <p class="info-label">Due Date</p>
            <p class="info-value" style="color: #d97706;">${dueDate}</p>
            <p class="info-label">Days Remaining</p>
            <p class="info-value">${daysRemaining}</p>
            ${facilityName ? `<p class="info-label">Facility</p><p class="info-value">${facilityName}</p>` : ''}
        </div>
        ${actionUrl ? `<p style="text-align: center;"><a href="${actionUrl}" class="btn">View Survey</a></p>` : ''}
    `);

    return sendMail({
        to,
        subject: `${APP_NAME} — Survey Due: ${surveyType}`,
        html,
        text: `Survey due: ${surveyType}${surveyorName ? ` by ${surveyorName}` : ''} — due ${dueDate} (${daysRemaining} days remaining).${facilityName ? ` Facility: ${facilityName}.` : ''}`,
    });
}

export async function sendSurveyOverdueEmail(
    to: string,
    surveyType: string,
    dueDate: string,
    daysOverdue: number,
    surveyorName?: string,
    facilityName?: string,
    actionUrl?: string
): Promise<boolean> {
    const html = wrapHtml('Survey Overdue', `
        <p class="warning"><strong>URGENT:</strong> A survey has passed its due date.</p>
        <div class="info-box">
            <p class="info-label">Survey Type</p>
            <p class="info-value">${surveyType}</p>
            ${surveyorName ? `<p class="info-label">Surveyor</p><p class="info-value">${surveyorName}</p>` : ''}
            <p class="info-label">Due Date</p>
            <p class="info-value" style="color: #dc2626;">${dueDate}</p>
            <p class="info-label">Days Overdue</p>
            <p class="info-value" style="color: #dc2626;">${daysOverdue}</p>
            ${facilityName ? `<p class="info-label">Facility</p><p class="info-value">${facilityName}</p>` : ''}
        </div>
        ${actionUrl ? `<p style="text-align: center;"><a href="${actionUrl}" class="btn">Resolve Now</a></p>` : ''}
    `);

    return sendMail({
        to,
        subject: `${APP_NAME} — OVERDUE: ${surveyType} Survey`,
        html,
        text: `URGENT: Survey OVERDUE: ${surveyType}${surveyorName ? ` by ${surveyorName}` : ''} — due ${dueDate} (${daysOverdue} days late).${facilityName ? ` Facility: ${facilityName}.` : ''}`,
    });
}

// System Alert Notification
export async function sendSystemAlertEmail(
    to: string,
    alertType: string,
    message: string,
    severity: 'info' | 'warning' | 'error' | 'critical' = 'info',
    details?: string,
    actionUrl?: string
): Promise<boolean> {
    const colors: Record<string, string> = {
        info: '#3b82f6',
        warning: '#d97706',
        error: '#dc2626',
        critical: '#991b1b',
    };
    const color = colors[severity];

    const html = wrapHtml('System Alert', `
        <p style="color: ${color}; font-weight: 600;">[${severity.toUpperCase()}] ${alertType}</p>
        <p>${message}</p>
        ${details ? `<div class="info-box"><pre style="margin: 0; font-size: 13px;">${details}</pre></div>` : ''}
        ${actionUrl ? `<p style="text-align: center;"><a href="${actionUrl}" class="btn">View Details</a></p>` : ''}
    `);

    return sendMail({
        to,
        subject: `${APP_NAME} — [${severity.toUpperCase()}] ${alertType}`,
        html,
        text: `[${severity.toUpperCase()}] ${alertType}: ${message}${details ? `\nDetails: ${details}` : ''}`,
    });
}
