import nodemailer from 'nodemailer';
import logger from './logger';

const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_RETRY_BASE_DELAY_MS = 1000;
const DEFAULT_FROM = 'Neryth <noreply@neryth.io>';

export type EmailRecipient = string | string[];
export type EmailSubmissionState = 'accepted' | 'partially_accepted';
export type EmailSubmissionFailureState = 'rejected' | 'exhausted';
export type EmailSubmissionErrorCode =
    | 'EMAIL_RECIPIENTS_REJECTED'
    | 'EMAIL_SUBMISSION_REJECTED'
    | 'EMAIL_SUBMISSION_EXHAUSTED';

export interface EmailSubmissionResult {
    state: EmailSubmissionState;
    acceptedRecipientCount: number;
    rejectedRecipientCount: number;
    attemptCount: number;
    messageId?: string;
}

export interface SendMailOptions {
    to: EmailRecipient;
    subject: string;
    html: string;
    text?: string;
}

export interface EmailSubmissionOptions {
    maxAttempts?: number;
    retryBaseDelayMs?: number;
}

interface EmailSubmissionErrorDetails {
    code: EmailSubmissionErrorCode;
    state: EmailSubmissionFailureState;
    retryable: boolean;
    attemptCount: number;
    acceptedRecipientCount?: number;
    rejectedRecipientCount?: number;
    messageId?: string;
    providerCode?: string;
    providerResponseCode?: number;
}

export class EmailSubmissionError extends Error {
    readonly code: EmailSubmissionErrorCode;
    readonly state: EmailSubmissionFailureState;
    readonly retryable: boolean;
    readonly attemptCount: number;
    readonly acceptedRecipientCount: number;
    readonly rejectedRecipientCount: number;
    readonly messageId?: string;
    readonly providerCode?: string;
    readonly providerResponseCode?: number;

    constructor(details: EmailSubmissionErrorDetails) {
        super(details.code);
        this.name = 'EmailSubmissionError';
        this.code = details.code;
        this.state = details.state;
        this.retryable = details.retryable;
        this.attemptCount = details.attemptCount;
        this.acceptedRecipientCount = details.acceptedRecipientCount ?? 0;
        this.rejectedRecipientCount = details.rejectedRecipientCount ?? 0;
        this.messageId = details.messageId;
        this.providerCode = details.providerCode;
        this.providerResponseCode = details.providerResponseCode;
    }
}

interface SenderAddress {
    name: string;
    address: string;
}

export interface EmailSenderPolicy {
    from: SenderAddress;
    replyTo?: string;
    envelopeFrom: string;
}

function parseSender(rawValue: string, configuredName?: string): SenderAddress {
    const value = rawValue.trim();
    const formatted = value.match(/^\s*"?([^"<>]*)"?\s*<\s*([^<>\s]+@[^<>\s]+)\s*>\s*$/);
    const embeddedName = formatted?.[1]?.trim();
    const address = (formatted?.[2] || value).trim();
    return {
        name: configuredName?.trim() || embeddedName || 'Neryth',
        address,
    };
}

const configuredFrom = process.env.EMAIL_FROM || process.env.SMTP_FROM || DEFAULT_FROM;
const from = parseSender(configuredFrom, process.env.EMAIL_FROM_NAME);
const configuredReplyTo = process.env.EMAIL_REPLY_TO?.trim();
const configuredEnvelopeFrom = process.env.EMAIL_ENVELOPE_FROM?.trim();

export const emailSenderPolicy: EmailSenderPolicy = {
    from,
    ...(configuredReplyTo ? { replyTo: configuredReplyTo } : {}),
    envelopeFrom: configuredEnvelopeFrom || from.address,
};

// Backward-compatible read-only display value. Submission always uses emailSenderPolicy.
export const emailFrom = `${emailSenderPolicy.from.name} <${emailSenderPolicy.from.address}>`;
export const isDevMode = !process.env.SMTP_HOST;

export const transporter: nodemailer.Transporter = isDevMode
    ? nodemailer.createTransport({ jsonTransport: true })
    : nodemailer.createTransport({
        host: process.env.SMTP_HOST,
        port: Number.parseInt(process.env.SMTP_PORT || '587', 10),
        secure: process.env.SMTP_SECURE === 'true' || process.env.SMTP_PORT === '465',
        auth: {
            user: process.env.SMTP_USER,
            pass: process.env.SMTP_PASS,
        },
    });

if (isDevMode) {
    logger.info('Email transport configured', { transport: 'json', submissionOnly: true });
} else {
    logger.info('Email transport configured', {
        transport: 'smtp',
        smtpHost: process.env.SMTP_HOST,
        smtpPort: Number.parseInt(process.env.SMTP_PORT || '587', 10),
        submissionOnly: true,
    });
}

function recipientsOf(to: EmailRecipient): string[] {
    const recipients = (Array.isArray(to) ? to : [to])
        .map((recipient) => recipient.trim())
        .filter(Boolean);
    if (recipients.length === 0) {
        throw new EmailSubmissionError({
            code: 'EMAIL_SUBMISSION_REJECTED',
            state: 'rejected',
            retryable: false,
            attemptCount: 0,
        });
    }
    return recipients;
}

function recipientDomains(recipients: string[]): string[] {
    return [...new Set(recipients
        .map((recipient) => {
            const separator = recipient.lastIndexOf('@');
            return separator >= 0 ? recipient.slice(separator + 1).toLowerCase() : '';
        })
        .filter(Boolean))];
}

function normalizedProviderId(value: unknown): string | undefined {
    if (typeof value !== 'string') return undefined;
    const normalized = value.replace(/[\r\n\t]/g, '').slice(0, 255);
    return normalized || undefined;
}

function normalizedProviderCode(error: unknown): string | undefined {
    if (!error || typeof error !== 'object') return undefined;
    const code = (error as { code?: unknown }).code;
    return typeof code === 'string' ? code.slice(0, 64) : undefined;
}

function normalizedResponseCode(error: unknown): number | undefined {
    if (!error || typeof error !== 'object') return undefined;
    const responseCode = (error as { responseCode?: unknown }).responseCode;
    return typeof responseCode === 'number' && Number.isFinite(responseCode)
        ? responseCode
        : undefined;
}

function isRetryableTransportError(error: unknown): boolean {
    const providerCode = normalizedProviderCode(error)?.toUpperCase();
    const responseCode = normalizedResponseCode(error);
    if (providerCode === 'EAUTH' || providerCode === 'EENVELOPE' || providerCode === 'EMESSAGE') {
        return false;
    }
    if (responseCode !== undefined) {
        if (responseCode >= 500) return false;
        if (responseCode >= 400) return true;
    }
    return true;
}

function countProviderRecipients(value: unknown): number | undefined {
    return Array.isArray(value) ? value.length : undefined;
}

function normalizeSubmissionResult(
    info: unknown,
    recipientCount: number,
    attemptCount: number,
): EmailSubmissionResult {
    const providerInfo = info && typeof info === 'object' ? info as Record<string, unknown> : {};
    const acceptedFromProvider = countProviderRecipients(providerInfo.accepted);
    const rejectedFromProvider = countProviderRecipients(providerInfo.rejected);
    const rejectedRecipientCount = rejectedFromProvider ?? 0;
    const acceptedRecipientCount = acceptedFromProvider
        ?? Math.max(0, recipientCount - rejectedRecipientCount);
    const messageId = normalizedProviderId(providerInfo.messageId);

    if (acceptedRecipientCount === 0) {
        throw new EmailSubmissionError({
            code: 'EMAIL_RECIPIENTS_REJECTED',
            state: 'rejected',
            retryable: false,
            attemptCount,
            acceptedRecipientCount,
            rejectedRecipientCount: rejectedRecipientCount || recipientCount,
            messageId,
        });
    }

    return {
        state: rejectedRecipientCount > 0 ? 'partially_accepted' : 'accepted',
        acceptedRecipientCount,
        rejectedRecipientCount,
        attemptCount,
        ...(messageId ? { messageId } : {}),
    };
}

function boundedPositiveInteger(value: number | undefined, fallback: number): number {
    if (value === undefined || !Number.isFinite(value)) return fallback;
    return Math.max(1, Math.min(Math.trunc(value), 10));
}

export async function sendMail(
    options: SendMailOptions,
    submissionOptions: EmailSubmissionOptions = {},
): Promise<EmailSubmissionResult> {
    const recipients = recipientsOf(options.to);
    const domains = recipientDomains(recipients);
    const maxAttempts = boundedPositiveInteger(submissionOptions.maxAttempts, DEFAULT_MAX_ATTEMPTS);
    const retryBaseDelayMs = boundedPositiveInteger(
        submissionOptions.retryBaseDelayMs,
        DEFAULT_RETRY_BASE_DELAY_MS,
    );

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        try {
            const info = await transporter.sendMail({
                to: recipients,
                subject: options.subject,
                html: options.html,
                ...(options.text !== undefined ? { text: options.text } : {}),
                from: emailSenderPolicy.from,
                ...(emailSenderPolicy.replyTo ? { replyTo: emailSenderPolicy.replyTo } : {}),
                envelope: {
                    from: emailSenderPolicy.envelopeFrom,
                    to: recipients,
                },
            });
            const result = normalizeSubmissionResult(info, recipients.length, attempt);
            logger.info('Email submission accepted by transport', {
                state: result.state,
                attemptCount: result.attemptCount,
                acceptedRecipientCount: result.acceptedRecipientCount,
                rejectedRecipientCount: result.rejectedRecipientCount,
                recipientDomains: domains,
                messageId: result.messageId,
            });
            return result;
        } catch (error) {
            if (error instanceof EmailSubmissionError) {
                logger.warn('Email submission rejected by transport', {
                    code: error.code,
                    state: error.state,
                    retryable: error.retryable,
                    attemptCount: error.attemptCount,
                    acceptedRecipientCount: error.acceptedRecipientCount,
                    rejectedRecipientCount: error.rejectedRecipientCount,
                    recipientDomains: domains,
                    messageId: error.messageId,
                });
                throw error;
            }

            const retryable = isRetryableTransportError(error);
            const providerCode = normalizedProviderCode(error);
            const providerResponseCode = normalizedResponseCode(error);
            logger.error('Email transport submission failed', {
                retryable,
                attemptCount: attempt,
                maxAttempts,
                recipientCount: recipients.length,
                recipientDomains: domains,
                providerCode,
                providerResponseCode,
            });

            if (!retryable) {
                throw new EmailSubmissionError({
                    code: 'EMAIL_SUBMISSION_REJECTED',
                    state: 'rejected',
                    retryable: false,
                    attemptCount: attempt,
                    providerCode,
                    providerResponseCode,
                });
            }

            if (attempt === maxAttempts) {
                throw new EmailSubmissionError({
                    code: 'EMAIL_SUBMISSION_EXHAUSTED',
                    state: 'exhausted',
                    retryable: true,
                    attemptCount: attempt,
                    providerCode,
                    providerResponseCode,
                });
            }

            await new Promise((resolve) => {
                setTimeout(resolve, retryBaseDelayMs * (2 ** (attempt - 1)));
            });
        }
    }

    throw new EmailSubmissionError({
        code: 'EMAIL_SUBMISSION_EXHAUSTED',
        state: 'exhausted',
        retryable: true,
        attemptCount: maxAttempts,
    });
}
