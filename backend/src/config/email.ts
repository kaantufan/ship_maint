import crypto from 'node:crypto';
import nodemailer, { type Transporter } from 'nodemailer';
import logger from './logger';
import {
    parseSingleMailbox,
    safeEmailDomain,
    validateEmailDisplayName,
    type ParsedMailbox,
} from '../utils/emailSafety';
import { loadSendGridInvitationSmtpConfig } from './sendgrid';
import { checkEmailDeliverability } from '../utils/emailDeliverability';

const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_RETRY_BASE_DELAY_MS = 1000;
const DEFAULT_FROM = 'Neryth <noreply@neryth.com>';
// Consumer mailboxes: automated product mail sent from one of these is a classic spam signal.
const FREE_MAIL_DOMAINS = new Set(['gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'yahoo.com', 'icloud.com']);
const SENDGRID_INVITATION_SMTP_API = JSON.stringify({
    filters: {
        clicktrack: { settings: { enable: 0, enable_text: false } },
    },
});
const SAFE_PROVIDER_CODES = new Set([
    'EAUTH',
    'ECERT',
    'ECONNECTION',
    'ECONNREFUSED',
    'ECONNRESET',
    'EDNS',
    'EENVELOPE',
    'EHOSTUNREACH',
    'EMESSAGE',
    'ENETUNREACH',
    'EPIPE',
    'EPROTOCOL',
    'ESOCKET',
    'ESTREAM',
    'ETIMEDOUT',
    'ETLS',
]);

export type EmailRecipient = string | string[];
export type EmailTransportProfile = 'default' | 'sendgrid_invitation';
export type EmailSubmissionState = 'accepted' | 'partially_accepted';
export type EmailSubmissionFailureState = 'rejected' | 'exhausted' | 'unknown';
export type EmailSubmissionErrorCode =
    | 'EMAIL_RECIPIENTS_REJECTED'
    | 'EMAIL_RECIPIENT_INVALID'
    | 'EMAIL_PROVIDER_RESPONSE_INVALID'
    | 'EMAIL_SUBMISSION_REJECTED'
    | 'EMAIL_SUBMISSION_EXHAUSTED'
    | 'EMAIL_SUBMISSION_UNKNOWN';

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
    /** Opaque internal correlation identity; sender policy owns Message-ID construction. */
    correlationId?: string;
    /** Durable Message-ID armed before the SMTP side effect. */
    transportMessageId?: string;
}

export interface EmailSubmissionOptions {
    maxAttempts?: number;
    retryBaseDelayMs?: number;
    transportProfile?: EmailTransportProfile;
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

export interface EmailSenderPolicy {
    readonly from: ParsedMailbox;
    readonly replyTo?: ParsedMailbox;
    readonly envelopeFrom: string;
}

export class EmailConfigurationError extends Error {
    readonly code: string;

    constructor(code: string) {
        super(code);
        this.name = 'EmailConfigurationError';
        this.code = code;
    }
}

function buildSenderPolicy(): Readonly<EmailSenderPolicy> {
    try {
        const explicitFrom = process.env.EMAIL_FROM || process.env.SMTP_FROM;
        if (!explicitFrom && (process.env.SMTP_HOST || process.env.NODE_ENV === 'production')) {
            throw new EmailConfigurationError('EMAIL_FROM_REQUIRED');
        }
        const configuredFrom = explicitFrom || DEFAULT_FROM;
        const parsedFrom = parseSingleMailbox(configuredFrom, { errorCode: 'EMAIL_FROM_INVALID' });
        const from = Object.freeze({
            name: process.env.EMAIL_FROM_NAME
                ? validateEmailDisplayName(process.env.EMAIL_FROM_NAME, 'EMAIL_FROM_NAME_INVALID')
                : parsedFrom.name || 'Neryth',
            address: parsedFrom.address,
        });
        const configuredReplyTo = process.env.EMAIL_REPLY_TO?.trim();
        const replyTo = configuredReplyTo
            ? parseSingleMailbox(configuredReplyTo, { errorCode: 'EMAIL_REPLY_TO_INVALID' })
            : undefined;
        const configuredEnvelopeFrom = process.env.EMAIL_ENVELOPE_FROM?.trim();
        const envelopeFrom = configuredEnvelopeFrom
            ? parseSingleMailbox(configuredEnvelopeFrom, {
                errorCode: 'EMAIL_ENVELOPE_FROM_INVALID',
                requireBare: true,
            }).address
            : from.address;
        return Object.freeze({ from, ...(replyTo ? { replyTo } : {}), envelopeFrom });
    } catch (error) {
        const code = error && typeof error === 'object' && typeof (error as { code?: unknown }).code === 'string'
            ? (error as { code: string }).code
            : 'EMAIL_SENDER_POLICY_INVALID';
        throw new EmailConfigurationError(code);
    }
}

const senderPolicy = buildSenderPolicy();
export const emailSenderPolicy: Readonly<EmailSenderPolicy> = Object.freeze({
    from: Object.freeze({ ...senderPolicy.from }),
    ...(senderPolicy.replyTo ? { replyTo: Object.freeze({ ...senderPolicy.replyTo }) } : {}),
    envelopeFrom: senderPolicy.envelopeFrom,
});

if (process.env.NODE_ENV === 'production' && FREE_MAIL_DOMAINS.has(safeEmailDomain(senderPolicy.from.address) ?? '')) {
    logger.warn('Email sender uses a free-mail domain; send from the product domain instead', {
        senderDomain: safeEmailDomain(senderPolicy.from.address),
    });
}

// Backward-compatible read-only display value. Submission always uses the private senderPolicy.
export const emailFrom = `${emailSenderPolicy.from.name} <${emailSenderPolicy.from.address}>`;
export const isDevMode = !process.env.SMTP_HOST;

const transporter: Transporter = isDevMode
    ? nodemailer.createTransport({ jsonTransport: true })
    : nodemailer.createTransport({
        host: process.env.SMTP_HOST,
        port: Number.parseInt(process.env.SMTP_PORT || '587', 10),
        secure: process.env.SMTP_SECURE === 'true' || process.env.SMTP_PORT === '465',
        auth: {
            user: process.env.SMTP_USER,
            pass: process.env.SMTP_PASS,
        },
        connectionTimeout: 20_000,
        greetingTimeout: 20_000,
        socketTimeout: 45_000,
    });

const sendGridInvitationConfig = loadSendGridInvitationSmtpConfig();
const sendGridInvitationSenderPolicy: Readonly<EmailSenderPolicy> | undefined = sendGridInvitationConfig.enabled
    ? Object.freeze({
        from: Object.freeze({ ...sendGridInvitationConfig.from }),
        envelopeFrom: sendGridInvitationConfig.from.address,
    })
    : undefined;
const sendGridInvitationTransporter: Transporter | undefined = sendGridInvitationConfig.enabled
    ? nodemailer.createTransport({
        host: sendGridInvitationConfig.host,
        port: 587,
        secure: false,
        requireTLS: true,
        tls: { rejectUnauthorized: true },
        auth: { user: 'apikey', pass: sendGridInvitationConfig.apiKey },
        connectionTimeout: 20_000,
        greetingTimeout: 20_000,
        socketTimeout: 45_000,
    })
    : undefined;

function loadTenantAccessInvitationTransportProfile(): EmailTransportProfile {
    const configured = process.env.TENANT_ACCESS_INVITATION_TRANSPORT_PROFILE?.trim()
        || 'sendgrid_invitation';
    if (configured !== 'default' && configured !== 'sendgrid_invitation') {
        throw new EmailConfigurationError('TENANT_ACCESS_INVITATION_TRANSPORT_PROFILE_INVALID');
    }
    return configured;
}

const tenantAccessInvitationTransportProfile = loadTenantAccessInvitationTransportProfile();

export function getTenantAccessInvitationTransportProfile(): EmailTransportProfile {
    return tenantAccessInvitationTransportProfile;
}

if (isDevMode) {
    logger.info('Email transport configured', { transport: 'json', submissionOnly: true });
} else {
    logger.info('Email transport configured', {
        transport: 'smtp',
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

/**
 * Last line of defence: drop recipients that cannot receive mail. A recipient the gate rejects is
 * never submitted. If none is left the send fails with a non-retryable `EMAIL_RECIPIENT_INVALID`,
 * which every outbox processor finalises as DEAD_LETTER/DROPPED instead of retrying. The JSON
 * transport (no SMTP_HOST, development/test only) delivers nothing, so it skips the network checks.
 */
async function deliverableRecipients(recipients: string[], profile: EmailTransportProfile): Promise<string[]> {
    if (profile === 'default' && isDevMode) return recipients;
    const verdicts = await Promise.all(recipients.map((recipient) => checkEmailDeliverability(recipient)));
    const deliverable = recipients.filter((_, index) => verdicts[index].ok);
    if (deliverable.length === 0) {
        throw new EmailSubmissionError({
            code: 'EMAIL_RECIPIENT_INVALID',
            state: 'rejected',
            retryable: false,
            attemptCount: 0,
            rejectedRecipientCount: recipients.length,
        });
    }
    return deliverable;
}

function recipientDomains(recipients: string[]): string[] {
    return [...new Set(recipients.map(safeEmailDomain).filter((domain): domain is string => Boolean(domain)))];
}

function transportPolicy(profile: EmailTransportProfile): Readonly<EmailSenderPolicy> {
    if (profile === 'sendgrid_invitation') {
        if (!sendGridInvitationSenderPolicy) throw new EmailConfigurationError('SENDGRID_INVITATION_SMTP_UNAVAILABLE');
        return sendGridInvitationSenderPolicy;
    }
    return senderPolicy;
}

export function isEmailTransportProfileReady(profile: EmailTransportProfile): boolean {
    return profile === 'default' || Boolean(sendGridInvitationTransporter && sendGridInvitationSenderPolicy);
}

export function buildEmailTransportMessageId(
    value: string | undefined,
    profile: EmailTransportProfile = 'default',
): string | undefined {
    if (value === undefined) return undefined;
    const validCorrelation = profile === 'sendgrid_invitation'
        ? /^[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/.test(value)
        : /^[A-Za-z0-9._-]{1,128}$/.test(value);
    if (!validCorrelation) {
        throw new EmailSubmissionError({
            code: 'EMAIL_SUBMISSION_REJECTED',
            state: 'rejected',
            retryable: false,
            attemptCount: 0,
        });
    }
    const senderDomain = safeEmailDomain(transportPolicy(profile).from.address);
    if (!senderDomain) {
        throw new EmailConfigurationError('EMAIL_FROM_INVALID');
    }
    return `<${value}@${senderDomain}>`;
}

function normalizedProviderId(value: unknown): string | undefined {
    if (typeof value !== 'string') return undefined;
    return /^[A-Za-z0-9@._<>:+/=-]{1,255}$/.test(value) ? value : undefined;
}

function normalizedProviderCode(error: unknown): string | undefined {
    if (!error || typeof error !== 'object') return undefined;
    const code = (error as { code?: unknown }).code;
    return typeof code === 'string' && SAFE_PROVIDER_CODES.has(code)
        ? code
        : undefined;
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
    if (responseCode !== undefined) {
        if (responseCode >= 400 && responseCode < 500) return true;
        if (responseCode >= 500 && responseCode < 600) return false;
    }
    if (providerCode === 'EAUTH' || providerCode === 'EENVELOPE' || providerCode === 'EMESSAGE') {
        return false;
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
    allowImplicitAcceptance: boolean,
): EmailSubmissionResult {
    const providerInfo = info && typeof info === 'object' ? info as Record<string, unknown> : {};
    const acceptedProvided = Object.prototype.hasOwnProperty.call(providerInfo, 'accepted');
    const rejectedProvided = Object.prototype.hasOwnProperty.call(providerInfo, 'rejected');
    if (
        (acceptedProvided && !Array.isArray(providerInfo.accepted))
        || (rejectedProvided && !Array.isArray(providerInfo.rejected))
    ) {
        throw new EmailSubmissionError({
            code: 'EMAIL_PROVIDER_RESPONSE_INVALID',
            state: 'unknown',
            retryable: false,
            attemptCount,
        });
    }
    const acceptedFromProvider = countProviderRecipients(providerInfo.accepted);
    const rejectedFromProvider = countProviderRecipients(providerInfo.rejected);
    if (acceptedFromProvider === undefined && rejectedFromProvider === undefined && !allowImplicitAcceptance) {
        throw new EmailSubmissionError({
            code: 'EMAIL_PROVIDER_RESPONSE_INVALID',
            state: 'unknown',
            retryable: false,
            attemptCount,
        });
    }
    const acceptedRecipientCount = acceptedFromProvider
        ?? (rejectedFromProvider === undefined ? recipientCount : recipientCount - rejectedFromProvider);
    const rejectedRecipientCount = rejectedFromProvider
        ?? (acceptedFromProvider === undefined ? 0 : recipientCount - acceptedFromProvider);
    if (
        acceptedRecipientCount < 0
        || rejectedRecipientCount < 0
        || acceptedRecipientCount > recipientCount
        || rejectedRecipientCount > recipientCount
        || acceptedRecipientCount + rejectedRecipientCount !== recipientCount
    ) {
        throw new EmailSubmissionError({
            code: 'EMAIL_PROVIDER_RESPONSE_INVALID',
            state: 'unknown',
            retryable: false,
            attemptCount,
        });
    }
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

function boundedAttempts(value: number | undefined, fallback: number): number {
    if (value === undefined || !Number.isFinite(value)) return fallback;
    return Math.max(1, Math.min(Math.trunc(value), 10));
}

function boundedRetryDelayMs(value: number | undefined, fallback: number): number {
    if (value === undefined || !Number.isFinite(value)) return fallback;
    return Math.max(10, Math.min(Math.trunc(value), 60_000));
}

export async function sendMail(
    options: SendMailOptions,
    submissionOptions: EmailSubmissionOptions = {},
): Promise<EmailSubmissionResult> {
    const profile = submissionOptions.transportProfile ?? 'default';
    const selectedPolicy = transportPolicy(profile);
    const selectedTransporter = profile === 'sendgrid_invitation'
        ? sendGridInvitationTransporter
        : transporter;
    if (!selectedTransporter) throw new EmailConfigurationError('SENDGRID_INVITATION_SMTP_UNAVAILABLE');
    const requestedRecipients = recipientsOf(options.to);
    const recipients = await deliverableRecipients(requestedRecipients, profile);
    const gateRejectedCount = requestedRecipients.length - recipients.length;
    const correlationMessageId = buildEmailTransportMessageId(options.correlationId, profile);
    // Without a correlation the Message-ID still carries the sender's domain, never the envelope's.
    const messageId = correlationMessageId ?? `<${crypto.randomUUID()}@${safeEmailDomain(selectedPolicy.from.address)}>`;
    if (options.transportMessageId !== undefined && options.transportMessageId !== correlationMessageId) {
        throw new EmailConfigurationError('EMAIL_TRANSPORT_MESSAGE_ID_MISMATCH');
    }
    const domains = recipientDomains(recipients);
    const domainLogContext = profile === 'default' ? { recipientDomains: domains } : {};
    const maxAttempts = boundedAttempts(submissionOptions.maxAttempts, DEFAULT_MAX_ATTEMPTS);
    const retryBaseDelayMs = boundedRetryDelayMs(
        submissionOptions.retryBaseDelayMs,
        DEFAULT_RETRY_BASE_DELAY_MS,
    );

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        try {
            const info = await selectedTransporter.sendMail({
                to: recipients,
                subject: options.subject,
                html: options.html,
                ...(options.text !== undefined ? { text: options.text } : {}),
                messageId,
                headers: {
                    // RFC 3834: tells auto-responders and filters this is automated, not personal, mail.
                    'Auto-Submitted': 'auto-generated',
                    ...(profile === 'sendgrid_invitation' ? { 'X-SMTPAPI': SENDGRID_INVITATION_SMTP_API } : {}),
                },
                // Nodemailer normalizes mailbox objects in place. Keep the
                // immutable internal sender policy private and give each
                // transport submission fresh, mutable address structures.
                from: { ...selectedPolicy.from },
                ...(selectedPolicy.replyTo ? { replyTo: { ...selectedPolicy.replyTo } } : {}),
                envelope: {
                    from: selectedPolicy.envelopeFrom,
                    to: recipients,
                },
            });
            const result = normalizeSubmissionResult(info, recipients.length, attempt, profile === 'default' && isDevMode);
            if (gateRejectedCount > 0) {
                result.rejectedRecipientCount += gateRejectedCount;
                result.state = 'partially_accepted';
            }
            logger.info('Email submission accepted by transport', {
                state: result.state,
                attemptCount: result.attemptCount,
                acceptedRecipientCount: result.acceptedRecipientCount,
                rejectedRecipientCount: result.rejectedRecipientCount,
                ...domainLogContext,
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
                    ...domainLogContext,
                });
                throw error;
            }

            const retryable = isRetryableTransportError(error);
            const providerCode = normalizedProviderCode(error);
            const providerResponseCode = normalizedResponseCode(error);

            // Once the transport call has started, a connection reset, timeout,
            // or missing SMTP response cannot prove rejection. Retrying here can
            // duplicate an already accepted message, so ambiguity is surfaced to
            // the durable outbox owner and never retried inside this helper.
            if (providerResponseCode === undefined) {
                logger.error('Email transport submission result unknown', {
                    retryable: false,
                    acceptanceUnknown: true,
                    attemptCount: attempt,
                    recipientCount: recipients.length,
                    ...domainLogContext,
                    providerCode,
                });
                throw new EmailSubmissionError({
                    code: 'EMAIL_SUBMISSION_UNKNOWN',
                    state: 'unknown',
                    retryable: false,
                    attemptCount: attempt,
                    providerCode,
                });
            }
            logger.error('Email transport submission failed', {
                retryable,
                attemptCount: attempt,
                maxAttempts,
                recipientCount: recipients.length,
                ...domainLogContext,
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
