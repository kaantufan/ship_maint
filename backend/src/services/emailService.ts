import { sendMail } from '../config/email';
import logger from '../config/logger';

const APP_NAME = process.env.APP_NAME || 'Neryth';
const APP_URL = process.env.APP_URL || 'http://localhost:5173';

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
        <p>Hi <strong>${name}</strong>,</p>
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
        text: `Hi ${name}, verify your email: ${verifyUrl}`,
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
        <p>Hi <strong>${name}</strong>,</p>
        <p>Your account has been created. Below are your login credentials:</p>
        <div class="info-box">
            <p class="info-label">Username</p>
            <p class="info-value">${username}</p>
        </div>
        <div class="info-box">
            <p class="info-label">Temporary Password</p>
            <p class="info-value">${password}</p>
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
        text: `Hi ${name}, welcome to ${APP_NAME}! Your username: ${username}, password: ${password}. Login at: ${loginUrl}. Please change your password after your first login.`,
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
        <p>Hi <strong>${name}</strong>,</p>
        <p>Your email has been verified and your account is now active. Below are your login credentials:</p>
        <div class="info-box">
            <p class="info-label">Username</p>
            <p class="info-value">${username}</p>
        </div>
        <div class="info-box">
            <p class="info-label">Temporary Password</p>
            <p class="info-value">${password}</p>
        </div>
        <div class="info-box">
            <p class="info-label">Company</p>
            <p class="info-value">${companyName}</p>
            <p class="info-label">Registered By</p>
            <p class="info-value">${invitedByName}</p>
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
        text: `Hi ${name}, welcome to ${APP_NAME}! Your username: ${username}, password: ${password}. Company: ${companyName}, Registered by: ${invitedByName}, Date: ${formattedDate}. Login at: ${loginUrl}. Please change your password after your first login.`,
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
        <p>Hi <strong>${name}</strong>,</p>
        <p>Your email has been verified. Here are your login credentials:</p>
        <div class="info-box">
            <p class="info-label">Username</p>
            <p class="info-value">${username}</p>
        </div>
        <div class="info-box">
            <p class="info-label">Password</p>
            <p class="info-value">${password}</p>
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
        text: `Hi ${name}, your username: ${username}, password: ${password}. Login at: ${loginUrl}`,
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
        <p>Hi <strong>${name}</strong>,</p>
        <p>A new device was used to sign in to your account:</p>
        <div class="info-box">
            <p><strong>Device:</strong> ${deviceDesc}</p>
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
        text: `Hi ${name}, new device login: ${deviceDesc} from ${ipAddress}. If not you, change your password.`,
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
        <p>Hi <strong>${name}</strong>,</p>
        <p>You requested to remove the following device from your account:</p>
        <div class="info-box">
            <p><strong>Device:</strong> ${deviceDesc}</p>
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
        text: `Hi ${name}, confirm removal of device (${deviceDesc}): ${confirmUrl}`,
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
        <p>Hi <strong>${name}</strong>,</p>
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
        text: `Hi ${name}, reset your password: ${resetUrl}`,
    });
}
