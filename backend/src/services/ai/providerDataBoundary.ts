import { createHmac, randomBytes } from 'node:crypto';
import type { AIProvider } from '../../config/aiConfig';

export type ProviderDataOperation = 'chat' | 'embedding';
export type ProviderTransmissionMode = 'external-masked' | 'local-ollama';

declare const providerPolicyBrand: unique symbol;

export type ProviderDataBoundaryPolicy = Readonly<{
    configuredProvider: AIProvider;
    destinationProvider: AIProvider;
    operation: ProviderDataOperation;
    transmissionMode: ProviderTransmissionMode;
    maxLength: number;
    readonly [providerPolicyBrand]: true;
}>;

interface ProviderPolicyOptions {
    anthropicEmbeddingBackend?: 'openai' | 'ollama';
    ollamaBaseUrl?: string;
    maxLength?: number;
}

const PROCESS_PLACEHOLDER_KEY = randomBytes(32);
const ISSUED_POLICIES = new WeakSet<object>();
const DEFAULT_MAX_LENGTH: Record<ProviderDataOperation, number> = {
    chat: 16_000,
    embedding: 16_000,
};
const MAX_BOUNDARY_LENGTH = 100_000;
const TRUNCATION_MARKER = '\n[TRUNCATED]';

const CREDENTIAL_KEY = [
    'password',
    'passphrase',
    'passwd',
    'pwd',
    'secret',
    'client[_-]?secret',
    'access[_-]?token',
    'refresh[_-]?token',
    'auth[_-]?token',
    'api[_-]?key',
    'apikey',
    'authorization',
    'private[_-]?key',
    'aws[_-]?secret[_-]?access[_-]?key',
    'aws[_-]?access[_-]?key[_-]?id',
    's3[_-]?secret[_-]?access[_-]?key',
    'database[_-]?url',
    'db[_-]?(?:password|url)',
    'redis[_-]?url',
    'connection[_-]?string',
    'dsn',
    '[a-z0-9]+(?:[_-][a-z0-9]+)*[_-](?:password|passphrase|passwd|pwd|secret|token|api[_-]?key|private[_-]?key)',
].join('|');
const CREDENTIAL_ASSIGNMENT_PATTERN = new RegExp(
    `["']?\\b(${CREDENTIAL_KEY})\\b["']?\\s*[:=]\\s*`,
    'gi',
);

const EMAIL_PATTERN = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,63}\b/gi;
const JWT_PATTERN = /\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\b/g;
const KNOWN_API_TOKEN_PATTERN = /\b(?:sk-(?:proj-)?[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{16,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,})\b/g;
const AUTHORIZATION_VALUE_PATTERN = /^(Basic|Bearer)(\s+)([A-Za-z0-9._~+/=-]{4,})/i;
const BEARER_PATTERN = /(\bBearer\s+)([A-Za-z0-9._~+/=-]{8,})/gi;
const LABELED_PHONE_PATTERN = /(\b(?:phone|mobile|tel(?:ephone)?|telefon|cep)\b\s*[:=]\s*)(\+?[\d(][\d\s().-]{6,}\d)/gi;
const INTERNATIONAL_PHONE_PATTERN = /\+[1-9]\d{0,2}(?:[\s().-]*\d){7,14}\b/g;
const NORTH_AMERICAN_PHONE_PATTERN = /\b(?:\(\d{3}\)\s*|\d{3}[-.\s])\d{3}[-.\s]\d{4}\b/g;
const FORMAT_CHARACTER_PATTERN = /\p{Cf}/gu;

const PERSON_NAME_KEY = [
    'full[_\\s-]?name',
    'tam[_\\s-]?ad',
    'ad[_\\s-]?soyad',
    '(?:chief[_\\s-]?engineer|crew[_\\s-]?member)(?:[_\\s-]?(?:full[_\\s-]?name|name|ad[ıi]|isim))?',
    '(?:employee|personnel|personel|staff|technician|teknisyen|worker|user|çalışan|calisan)[_\\s-]?(?:full[_\\s-]?name|name|ad[ıi]|isim)',
    '(?:assigned[_\\s-]?to|requested[_\\s-]?by|created[_\\s-]?by|completed[_\\s-]?by|performed[_\\s-]?by|approved[_\\s-]?by)(?:[_\\s-]?name)?',
    '(?:atanan|talep[_\\s-]?eden|oluşturan|olusturan|tamamlayan|gerçekleştiren|gerceklestiren|onaylayan)(?:[_\\s-]?(?:ad[ıi]|isim))?',
    'employee',
    'personnel',
    'personel',
    'staff',
    'technician',
    'teknisyen',
    'worker',
    'çalışan',
    'calisan',
].join('|');
const PERSON_IDENTIFIER_KEY = [
    '(?:employee|personnel|personel|staff|technician|teknisyen|worker|user|çalışan|calisan)[_\\s-]?(?:id|identifier|number|no|numarası|numarasi)',
    '(?:chief[_\\s-]?engineer|crew(?:[_\\s-]?member)?)[_\\s-]?(?:id|identifier|number|no|numarası|numarasi)',
    '(?:assigned[_\\s-]?to|requested[_\\s-]?by|created[_\\s-]?by|completed[_\\s-]?by|performed[_\\s-]?by|approved[_\\s-]?by)[_\\s-]?id',
    '(?:atanan|talep[_\\s-]?eden|oluşturan|olusturan|tamamlayan|gerçekleştiren|gerceklestiren|onaylayan)[_\\s-]?(?:id|kimlik|no|numarası|numarasi)',
].join('|');
const PERSON_NAME_ASSIGNMENT_PATTERN = new RegExp(
    `["']?\\b(${PERSON_NAME_KEY})\\b["']?\\s*[:=]\\s*`,
    'giu',
);
const PERSON_IDENTIFIER_ASSIGNMENT_PATTERN = new RegExp(
    `["']?\\b(${PERSON_IDENTIFIER_KEY})\\b["']?\\s*[:=]\\s*`,
    'giu',
);
const PERSON_CONTEXT = [
    'employee',
    'personnel',
    'personel',
    'staff(?:[_\\s-]?member)?',
    'technician',
    'teknisyen',
    'worker',
    'çalışan',
    'calisan',
    'assigned[_\\s-]?to',
    'requested[_\\s-]?by',
    'created[_\\s-]?by',
    'completed[_\\s-]?by',
    'performed[_\\s-]?by',
    'approved[_\\s-]?by',
    'contact[_\\s-]?person',
    'atanan',
    'talep[_\\s-]?eden',
    'oluşturan',
    'olusturan',
    'tamamlayan',
    'gerçekleştiren',
    'gerceklestiren',
    'onaylayan',
].join('|');
const MARITIME_PERSON_CONTEXT = [
    'chief[_\\s-]?engineer',
    'crew[_\\s-]?member',
].join('|');
const PERSON_IDENTITY_CONTEXT = `(?:${PERSON_CONTEXT}|${MARITIME_PERSON_CONTEXT})`;
const PERSON_NAME_TOKEN = String.raw`\p{Lu}[\p{L}\p{M}'’.-]{1,63}`;
const CASE_AGNOSTIC_PERSON_NAME_TOKEN = String.raw`\p{L}[\p{L}\p{M}'’.-]{1,63}`;
const PERSON_NAME_PARTICLE = String.raw`(?:al|bin|da|de|del|der|di|dos|du|el|la|le|van|von)`;
const CONTEXTUAL_PERSON_NAME_PREFIX_PATTERN = new RegExp(
    `\\b(?:${PERSON_CONTEXT})\\b[ \\t]+`,
    'giu',
);
const PERSON_NAME_VALUE_PATTERN = new RegExp(
    `^(${PERSON_NAME_TOKEN}(?:[ \\t]+(?:${PERSON_NAME_PARTICLE}[ \\t]+)?${PERSON_NAME_TOKEN}){1,4})`,
    'u',
);
const PERSON_ACTION = [
    'approved',
    'assigned',
    'checked',
    'completed',
    'created',
    'inspected',
    'performed',
    'recorded',
    'reported',
    'requested',
    'signed',
    'verified',
].join('|');
const ACTION_BOUND_PERSON_NAME_VALUE_PATTERN = new RegExp(
    `^(${CASE_AGNOSTIC_PERSON_NAME_TOKEN}`
    + `(?:[ \\t]+(?:${PERSON_NAME_PARTICLE}[ \\t]+)?${CASE_AGNOSTIC_PERSON_NAME_TOKEN}){1,4}?)`
    + `(?=[ \\t]+(?:${PERSON_ACTION})\\b)`,
    'iu',
);
const ACTION_BOUND_PERSON_NAME_PREFIX_PATTERN = new RegExp(
    `\\b${PERSON_IDENTITY_CONTEXT}\\b[ \\t]+`,
    'giu',
);
const CONTEXTUAL_PERSON_IDENTIFIER_PATTERN = new RegExp(
    `(\\b${PERSON_IDENTITY_CONTEXT}\\b[ _\\t-]+(?:id|identifier|number|no|numarası|numarasi|kimlik)[ \\t]+)`
    + `([A-Za-z0-9][A-Za-z0-9._:-]{2,127})`,
    'giu',
);
const NON_PERSON_CONTEXT_WORDS = new Set([
    'asset',
    'bearing',
    'checklist',
    'company',
    'engine',
    'equipment',
    'facility',
    'inspection',
    'maintenance',
    'order',
    'part',
    'pump',
    'system',
    'work',
    ...PERSON_ACTION.split('|'),
]);

function assertKnownProvider(provider: AIProvider): void {
    if (provider !== 'openai' && provider !== 'anthropic' && provider !== 'ollama') {
        throw new Error('Unsupported AI provider boundary policy');
    }
}

function assertIssuedPolicy(policy: ProviderDataBoundaryPolicy): void {
    if (!policy || typeof policy !== 'object' || !ISSUED_POLICIES.has(policy)) {
        throw new Error('Untrusted provider data boundary policy');
    }
    if (!Object.isFrozen(policy)) {
        throw new Error('Mutable provider data boundary policy');
    }
}

function resolveMaxLength(operation: ProviderDataOperation, requested?: number): number {
    const maxLength = requested ?? DEFAULT_MAX_LENGTH[operation];
    if (!Number.isSafeInteger(maxLength) || maxLength <= 0 || maxLength > MAX_BOUNDARY_LENGTH) {
        throw new Error('Invalid provider data boundary length');
    }
    return maxLength;
}

function isVerifiedLoopbackOllamaEndpoint(baseUrl?: string): boolean {
    if (!baseUrl) return false;
    try {
        const url = new URL(baseUrl);
        if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;

        const hostname = url.hostname.toLowerCase();
        if (hostname === 'localhost' || hostname === '[::1]' || hostname === '::1') {
            return true;
        }

        const octets = hostname.split('.');
        return octets.length === 4
            && octets[0] === '127'
            && octets.every(octet => /^\d{1,3}$/.test(octet) && Number(octet) <= 255);
    } catch {
        return false;
    }
}

function issuePolicy(
    policy: Omit<ProviderDataBoundaryPolicy, typeof providerPolicyBrand>,
): ProviderDataBoundaryPolicy {
    const issuedPolicy = Object.freeze({ ...policy }) as ProviderDataBoundaryPolicy;
    ISSUED_POLICIES.add(issuedPolicy);
    return issuedPolicy;
}

/**
 * Resolve an immutable, module-issued transmission policy. Ollama bypasses
 * masking only when its actual configured endpoint is a literal loopback host.
 */
export function resolveProviderDataBoundaryPolicy(
    configuredProvider: AIProvider,
    operation: ProviderDataOperation,
    options: ProviderPolicyOptions = {},
): ProviderDataBoundaryPolicy {
    assertKnownProvider(configuredProvider);
    if (operation !== 'chat' && operation !== 'embedding') {
        throw new Error('Unsupported provider data operation');
    }

    let destinationProvider = configuredProvider;
    if (operation === 'embedding' && configuredProvider === 'anthropic') {
        destinationProvider = options.anthropicEmbeddingBackend ?? 'openai';
    }
    assertKnownProvider(destinationProvider);

    const trustedLocalOllama = destinationProvider === 'ollama'
        && isVerifiedLoopbackOllamaEndpoint(options.ollamaBaseUrl);

    return issuePolicy({
        configuredProvider,
        destinationProvider,
        operation,
        transmissionMode: trustedLocalOllama ? 'local-ollama' : 'external-masked',
        maxLength: resolveMaxLength(operation, options.maxLength),
    });
}

function normalizeProviderData(value: string): string {
    const compatibilityNormalized = value.normalize('NFKC').replace(FORMAT_CHARACTER_PATTERN, '');
    const normalizedNewlines = compatibilityNormalized.replace(/\r\n?/g, '\n');
    let normalized = '';
    for (const character of normalizedNewlines) {
        const codePoint = character.codePointAt(0) ?? 0;
        const isDisallowedControl = codePoint <= 8
            || (codePoint >= 11 && codePoint <= 31)
            || (codePoint >= 127 && codePoint <= 159);
        normalized += isDisallowedControl ? ' ' : character;
    }
    return normalized;
}

function placeholderFor(value: string): string {
    const fingerprint = createHmac('sha256', PROCESS_PLACEHOLDER_KEY)
        .update(value)
        .digest('hex')
        .slice(0, 16);
    return `[REDACTED:${fingerprint}]`;
}

function isCredentialValueBoundary(value: string, quoteIndex: number): boolean {
    const nextCharacter = value[quoteIndex + 1];
    return nextCharacter === undefined || /[\s,;}\]]/.test(nextCharacter);
}

function findUnquotedCredentialEnd(value: string, valueStart: number): number {
    let cursor = valueStart;
    while (cursor < value.length) {
        if (/[\n,;}{\]]/.test(value[cursor])) return cursor;

        if (/\s/.test(value[cursor])) {
            let nextToken = cursor;
            while (nextToken < value.length && /[\t ]/.test(value[nextToken])) nextToken++;
            const remaining = value.slice(nextToken);
            if (/^["']?[A-Za-z0-9][A-Za-z0-9_.-]*["']?\s*[:=]/.test(remaining)) {
                return cursor;
            }
        }
        cursor++;
    }
    return cursor;
}

function maskCredentialAssignments(value: string): string {
    const output: string[] = [];
    let copiedUntil = 0;
    let match: RegExpExecArray | null;
    CREDENTIAL_ASSIGNMENT_PATTERN.lastIndex = 0;

    while ((match = CREDENTIAL_ASSIGNMENT_PATTERN.exec(value)) !== null) {
        const valueStart = CREDENTIAL_ASSIGNMENT_PATTERN.lastIndex;
        if (valueStart < copiedUntil) continue;

        const quote = value[valueStart];
        if (quote === '"' || quote === "'") {
            let cursor = valueStart + 1;
            let closed = false;

            while (cursor < value.length) {
                if (value[cursor] === '\n') {
                    // A quoted credential cannot legally cross a raw newline;
                    // mask through that boundary if no trustworthy closer exists.
                    break;
                }
                if (value[cursor] === '\\' && cursor + 1 < value.length && value[cursor + 1] !== '\n') {
                    cursor += 2;
                    continue;
                }
                if (value[cursor] === quote && isCredentialValueBoundary(value, cursor)) {
                    closed = true;
                    break;
                }
                cursor++;
            }

            const secretEnd = cursor;
            const assignmentEnd = closed ? cursor + 1 : cursor;
            const secret = value.slice(valueStart + 1, secretEnd);
            output.push(value.slice(copiedUntil, valueStart));
            output.push(secret.length > 0
                ? `${quote}${placeholderFor(secret)}${quote}`
                : value.slice(valueStart, assignmentEnd));
            copiedUntil = assignmentEnd;
            CREDENTIAL_ASSIGNMENT_PATTERN.lastIndex = assignmentEnd;
            continue;
        }

        const normalizedKey = match[1].toLowerCase().replace(/[-_]/g, '');
        if (normalizedKey === 'authorization') {
            const authorization = AUTHORIZATION_VALUE_PATTERN.exec(value.slice(valueStart));
            if (authorization) {
                const assignmentEnd = valueStart + authorization[0].length;
                output.push(value.slice(copiedUntil, valueStart));
                output.push(`${authorization[1]}${authorization[2]}${placeholderFor(authorization[3])}`);
                copiedUntil = assignmentEnd;
                CREDENTIAL_ASSIGNMENT_PATTERN.lastIndex = assignmentEnd;
                continue;
            }
        }

        const assignmentEnd = findUnquotedCredentialEnd(value, valueStart);
        if (assignmentEnd === valueStart) continue;

        output.push(value.slice(copiedUntil, valueStart));
        output.push(placeholderFor(value.slice(valueStart, assignmentEnd)));
        copiedUntil = assignmentEnd;
        CREDENTIAL_ASSIGNMENT_PATTERN.lastIndex = assignmentEnd;
    }

    CREDENTIAL_ASSIGNMENT_PATTERN.lastIndex = 0;
    output.push(value.slice(copiedUntil));
    return output.join('');
}

function findQuotedIdentityEnd(value: string, valueStart: number, quote: string): number {
    let cursor = valueStart + 1;
    while (cursor < value.length) {
        if (value[cursor] === '\n') return cursor;
        if (value[cursor] === '\\' && cursor + 1 < value.length && value[cursor + 1] !== '\n') {
            cursor += 2;
            continue;
        }
        if (value[cursor] === quote && isCredentialValueBoundary(value, cursor)) {
            return cursor;
        }
        cursor++;
    }
    return cursor;
}

function findUnquotedPersonNameEnd(value: string, valueStart: number): number {
    const structuredName = PERSON_NAME_VALUE_PATTERN.exec(value.slice(valueStart));
    if (structuredName) return valueStart + structuredName[1].length;

    let cursor = valueStart;
    while (cursor < value.length && !/[\n,;}{\]]/.test(value[cursor])) cursor++;
    return cursor;
}

function findUnquotedPersonIdentifierEnd(value: string, valueStart: number): number {
    let cursor = valueStart;
    while (cursor < value.length && !/[\s,;}{\]]/.test(value[cursor])) cursor++;
    return cursor;
}

function maskIdentityAssignments(
    value: string,
    assignmentPattern: RegExp,
    findUnquotedEnd: (input: string, valueStart: number) => number,
): string {
    const output: string[] = [];
    let copiedUntil = 0;
    assignmentPattern.lastIndex = 0;

    while (assignmentPattern.exec(value) !== null) {
        const valueStart = assignmentPattern.lastIndex;
        if (valueStart < copiedUntil) continue;

        const quote = value[valueStart];
        if (quote === '"' || quote === "'") {
            const valueEnd = findQuotedIdentityEnd(value, valueStart, quote);
            const identity = value.slice(valueStart + 1, valueEnd);
            if (identity.length === 0) continue;

            output.push(value.slice(copiedUntil, valueStart));
            output.push(`${quote}${placeholderFor(identity)}${value[valueEnd] === quote ? quote : ''}`);
            copiedUntil = value[valueEnd] === quote ? valueEnd + 1 : valueEnd;
            assignmentPattern.lastIndex = copiedUntil;
            continue;
        }

        const valueEnd = findUnquotedEnd(value, valueStart);
        if (valueEnd === valueStart) continue;

        output.push(value.slice(copiedUntil, valueStart));
        output.push(placeholderFor(value.slice(valueStart, valueEnd)));
        copiedUntil = valueEnd;
        assignmentPattern.lastIndex = valueEnd;
    }

    assignmentPattern.lastIndex = 0;
    output.push(value.slice(copiedUntil));
    return output.join('');
}

function maskPersonnelIdentity(value: string): string {
    const namesMasked = maskIdentityAssignments(
        value,
        PERSON_NAME_ASSIGNMENT_PATTERN,
        findUnquotedPersonNameEnd,
    );
    const identifiersMasked = maskIdentityAssignments(
        namesMasked,
        PERSON_IDENTIFIER_ASSIGNMENT_PATTERN,
        findUnquotedPersonIdentifierEnd,
    );
    const contextualIdentifiersMasked = identifiersMasked.replace(
        CONTEXTUAL_PERSON_IDENTIFIER_PATTERN,
        (_match, prefix: string, identifier: string) => `${prefix}${placeholderFor(identifier)}`,
    );
    const titledNamesMasked = maskContextualPersonNames(contextualIdentifiersMasked);
    return maskActionBoundPersonNames(titledNamesMasked);
}

function maskContextualPersonNames(value: string): string {
    const output: string[] = [];
    let copiedUntil = 0;
    CONTEXTUAL_PERSON_NAME_PREFIX_PATTERN.lastIndex = 0;

    while (CONTEXTUAL_PERSON_NAME_PREFIX_PATTERN.exec(value) !== null) {
        const nameStart = CONTEXTUAL_PERSON_NAME_PREFIX_PATTERN.lastIndex;
        if (nameStart < copiedUntil) continue;

        const nameMatch = PERSON_NAME_VALUE_PATTERN.exec(value.slice(nameStart));
        if (!nameMatch || containsNonPersonContextWord(nameMatch[1])) continue;

        const name = nameMatch[1];
        const nameEnd = nameStart + name.length;
        output.push(value.slice(copiedUntil, nameStart));
        output.push(placeholderFor(name));
        copiedUntil = nameEnd;
        CONTEXTUAL_PERSON_NAME_PREFIX_PATTERN.lastIndex = nameEnd;
    }

    CONTEXTUAL_PERSON_NAME_PREFIX_PATTERN.lastIndex = 0;
    output.push(value.slice(copiedUntil));
    return output.join('');
}

function containsNonPersonContextWord(candidate: string): boolean {
    return candidate
        .toLocaleLowerCase('en-US')
        .split(/[ \\t]+/)
        .some(token => NON_PERSON_CONTEXT_WORDS.has(token.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '')));
}

function maskActionBoundPersonNames(value: string): string {
    const output: string[] = [];
    let copiedUntil = 0;
    ACTION_BOUND_PERSON_NAME_PREFIX_PATTERN.lastIndex = 0;

    while (ACTION_BOUND_PERSON_NAME_PREFIX_PATTERN.exec(value) !== null) {
        const nameStart = ACTION_BOUND_PERSON_NAME_PREFIX_PATTERN.lastIndex;
        if (nameStart < copiedUntil) continue;

        const nameMatch = ACTION_BOUND_PERSON_NAME_VALUE_PATTERN.exec(value.slice(nameStart));
        if (!nameMatch || containsNonPersonContextWord(nameMatch[1])) continue;

        const name = nameMatch[1];
        const nameEnd = nameStart + name.length;
        output.push(value.slice(copiedUntil, nameStart));
        output.push(placeholderFor(name));
        copiedUntil = nameEnd;
        ACTION_BOUND_PERSON_NAME_PREFIX_PATTERN.lastIndex = nameEnd;
    }

    ACTION_BOUND_PERSON_NAME_PREFIX_PATTERN.lastIndex = 0;
    output.push(value.slice(copiedUntil));
    return output.join('');
}

function maskExternalSensitiveData(value: string): string {
    let masked = maskCredentialAssignments(value);
    masked = maskPersonnelIdentity(masked);

    masked = masked.replace(JWT_PATTERN, match => placeholderFor(match));
    masked = masked.replace(KNOWN_API_TOKEN_PATTERN, match => placeholderFor(match));
    masked = masked.replace(BEARER_PATTERN, (_match, prefix: string, secret: string) =>
        `${prefix}${placeholderFor(secret)}`
    );
    masked = masked.replace(EMAIL_PATTERN, match => placeholderFor(match));
    masked = masked.replace(
        LABELED_PHONE_PATTERN,
        (_match, prefix: string, phone: string) => `${prefix}${placeholderFor(phone)}`,
    );
    masked = masked.replace(INTERNATIONAL_PHONE_PATTERN, match => placeholderFor(match));
    masked = masked.replace(NORTH_AMERICAN_PHONE_PATTERN, match => placeholderFor(match));

    return masked;
}

function capLength(value: string, maxLength: number): string {
    const codePoints = Array.from(value);
    if (codePoints.length <= maxLength) return value;

    const markerCodePoints = Array.from(TRUNCATION_MARKER);
    if (maxLength <= markerCodePoints.length) {
        return markerCodePoints.slice(0, maxLength).join('');
    }
    return codePoints
        .slice(0, maxLength - markerCodePoints.length)
        .concat(markerCodePoints)
        .join('');
}

/**
 * The single data-minimization boundary used before chat and embedding calls.
 * It accepts only immutable policies issued by this module and stores no
 * reversible mapping for its process-lifetime placeholders.
 */
export function prepareProviderData(
    input: string,
    policy: ProviderDataBoundaryPolicy,
): string {
    if (typeof input !== 'string') {
        throw new Error('Provider-bound data must be a string');
    }
    assertIssuedPolicy(policy);

    const normalized = normalizeProviderData(input);
    const minimized = policy.transmissionMode === 'external-masked'
        ? maskExternalSensitiveData(normalized)
        : normalized;

    return capLength(minimized, policy.maxLength);
}
