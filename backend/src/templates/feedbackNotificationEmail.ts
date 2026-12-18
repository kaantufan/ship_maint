import { escapeHtml } from '../utils/htmlEscape';

export interface FeedbackNotificationEmailInput {
    adminName: unknown;
    submitterName: unknown;
    feedbackType: unknown;
    title: unknown;
    description: unknown;
    appName: unknown;
    appUrl: unknown;
}

export interface FeedbackNotificationEmail {
    subject: string;
    html: string;
    text: string;
}

function headerText(value: unknown): string {
    return Array.from(String(value ?? ''))
        .map((character) => {
            const code = character.charCodeAt(0);
            return code < 32 || code === 127 ? ' ' : character;
        })
        .join('')
        .replace(/[<>]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
}

function feedbackUrl(value: unknown): string | null {
    if (typeof value !== 'string' || value.length > 2_048) return null;
    try {
        const parsed = new URL(value);
        const loopback = ['localhost', '127.0.0.1', '::1'].includes(parsed.hostname);
        if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && loopback)) return null;
        parsed.pathname = '/settings';
        parsed.search = 'tab=feedback';
        parsed.hash = '';
        parsed.username = '';
        parsed.password = '';
        return parsed.toString();
    } catch {
        return null;
    }
}

export function renderFeedbackNotificationEmail(
    input: FeedbackNotificationEmailInput,
): FeedbackNotificationEmail {
    const appName = headerText(input.appName) || 'Neryth';
    const title = headerText(input.title) || 'Feedback';
    const actionUrl = feedbackUrl(input.appUrl);
    const safe = {
        adminName: escapeHtml(input.adminName),
        submitterName: escapeHtml(input.submitterName),
        feedbackType: escapeHtml(input.feedbackType),
        title: escapeHtml(input.title),
        description: escapeHtml(input.description),
        appName: escapeHtml(appName),
        // URL() already percent-encodes quotes and angle brackets; entity-encoding the slashes too
        // would make the link look obfuscated to spam filters.
        actionUrl: actionUrl ? actionUrl.replace(/&/g, '&amp;') : null,
    };
    const action = safe.actionUrl
        ? `<p style="text-align: center; margin: 20px 0 0;"><a href="${safe.actionUrl}" style="display: inline-block; background: #0f766e; color: #fff; text-decoration: none; padding: 10px 24px; border-radius: 8px; font-weight: 600; font-size: 14px;">View Feedback</a></p>`
        : '';

    return {
        subject: `${appName} — New Feedback: ${title}`.slice(0, 240),
        html: `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1.0" /></head>
<body style="margin: 0; padding: 0; background: #f5f5f4;">
            <div style="font-family: -apple-system, sans-serif; max-width: 560px; margin: 20px auto; background: #fff; border-radius: 12px; overflow: hidden; box-shadow: 0 1px 3px rgba(0,0,0,0.1);">
                <div style="background: #0f766e; padding: 20px 28px;">
                    <h1 style="color: #fff; font-size: 18px; margin: 0;">${safe.appName} — New Feedback</h1>
                </div>
                <div style="padding: 28px;">
                    <p style="color: #44403c; font-size: 14px; margin: 0 0 12px;">Hi <strong>${safe.adminName}</strong>,</p>
                    <p style="color: #44403c; font-size: 14px; margin: 0 0 16px;"><strong>${safe.submitterName}</strong> submitted new feedback:</p>
                    <div style="background: #f5f5f4; border-radius: 8px; padding: 16px; margin: 12px 0;">
                        <p style="margin: 4px 0; font-size: 12px; color: #78716c; text-transform: uppercase; letter-spacing: 0.5px;">Type</p>
                        <p style="margin: 4px 0; font-size: 15px; font-weight: 600; color: #1c1917;">${safe.feedbackType}</p>
                        <p style="margin: 12px 0 4px; font-size: 12px; color: #78716c; text-transform: uppercase; letter-spacing: 0.5px;">Title</p>
                        <p style="margin: 4px 0; font-size: 15px; font-weight: 600; color: #1c1917;">${safe.title}</p>
                        <p style="margin: 12px 0 4px; font-size: 12px; color: #78716c; text-transform: uppercase; letter-spacing: 0.5px;">Description</p>
                        <p style="margin: 4px 0; font-size: 14px; color: #44403c; white-space: pre-wrap;">${safe.description}</p>
                    </div>
                    ${action}
                </div>
            </div>
</body>
</html>`,
        text: [
            `${appName} — New Feedback`,
            `Admin: ${headerText(input.adminName)}`,
            `Submitted by: ${headerText(input.submitterName)}`,
            `Type: ${headerText(input.feedbackType)}`,
            `Title: ${title}`,
            `Description: ${headerText(input.description)}`,
            ...(actionUrl ? [`View: ${actionUrl}`] : []),
        ].join('\n'),
    };
}
