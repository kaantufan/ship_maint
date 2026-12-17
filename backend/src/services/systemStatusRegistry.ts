/**
 * The fixed vocabulary of the platform "System status" screen. Nothing outside
 * this file can create a row: monitor.sh log lines are mapped onto these keys and
 * parts, anything else is dropped (or lands on `host-other` when it is a failure),
 * so no free text from the host or from users reaches the table or the API.
 */
export type StatusLevel = 'OK' | 'WARN' | 'FAIL';

export type CheckGroup = 'app' | 'data' | 'email' | 'backup' | 'security' | 'host' | 'external';

export interface CheckDef {
    key: string;
    group: CheckGroup;
    /** A new FAIL of this check is the one monitor mail of the episode. */
    mailOnFail: boolean;
    /** Not listed until it has a row (safety net, not a regular check). */
    optional?: boolean;
}

export const CHECKS: readonly CheckDef[] = [
    { key: 'host-access', group: 'app', mailOnFail: true },
    { key: 'host-containers', group: 'host', mailOnFail: true },
    { key: 'host-resources', group: 'host', mailOnFail: true },
    { key: 'host-tls', group: 'host', mailOnFail: true },
    { key: 'host-backup', group: 'backup', mailOnFail: true },
    { key: 'host-queues', group: 'data', mailOnFail: true },
    { key: 'host-email', group: 'email', mailOnFail: true },
    { key: 'host-scanner', group: 'security', mailOnFail: true },
    { key: 'host-release', group: 'host', mailOnFail: true },
    // The alert mail itself may be what is broken, so this one is never mailed.
    { key: 'host-external', group: 'external', mailOnFail: false },
    { key: 'host-other', group: 'host', mailOnFail: true, optional: true },
    // Panel only: monitor.sh decides on mail inside its failing-run branch, which a green host never enters,
    // so marking this one as mailed would only use up the episode's mail without sending anything.
    { key: 'app-errors', group: 'app', mailOnFail: false },
    { key: 'app-ai', group: 'external', mailOnFail: false },
];

export const CHECK_KEYS: ReadonlySet<string> = new Set(CHECKS.map((check) => check.key));

/** Keys monitor.sh may write; the app-* keys are only written by the CLI's own collectors. */
export const HOST_KEYS: ReadonlySet<string> = new Set(CHECKS.filter((check) => check.key.startsWith('host-')).map((check) => check.key));

export const KEY_PATTERN = /^[a-z0-9-]{3,40}$/;

export const STALE_AFTER_MS = 15 * 60 * 1000;
export const RESOLVED_VISIBLE_MS = 7 * 24 * 60 * 60 * 1000;
export const MAIL_SUPPRESS_MS = 24 * 60 * 60 * 1000;
export const MAX_MONITOR_LINES = 200;

export const APP_ERRORS_WINDOW_MS = 15 * 60 * 1000;
export const APP_ERRORS_WARN_AT = 1;
export const APP_ERRORS_FAIL_AT = 10;

export const AI_WINDOW_MS = 30 * 60 * 1000;
export const AI_MIN_CALLS = 5;
export const AI_FAILED_RATIO = 0.5;

export interface LineRule {
    /** Matched against the label (the text before the first colon) of a monitor.sh log line. */
    label: RegExp;
    key: string;
    /** `null` means the label itself is the part (container names). */
    part: string | null;
    /** Keep the percentage of the line as a number (disk, memory). */
    value?: boolean;
}

// Case matters: `frontend` is the container, `Frontend shell` the public page check.
export const LINE_RULES: readonly LineRule[] = [
    { label: /^API health$/, key: 'host-access', part: 'api' },
    { label: /^Frontend (?:shell|asset)/, key: 'host-access', part: 'frontend' },
    { label: /^Landing/, key: 'host-access', part: 'landing' },
    { label: /^Service worker/, key: 'host-access', part: 'serviceWorker' },
    { label: /^(?:db|redis|backend|worker|frontend)$/, key: 'host-containers', part: null },
    { label: /^clamav$/, key: 'host-scanner', part: 'container' },
    { label: /^ClamAV$/, key: 'host-scanner', part: 'signatures' },
    { label: /^Disk usage$/, key: 'host-resources', part: 'disk', value: true },
    { label: /^Available memory$/, key: 'host-resources', part: 'memory', value: true },
    { label: /^TLS$/, key: 'host-tls', part: 'tls' },
    { label: /^Queue /, key: 'host-queues', part: 'bullmq' },
    { label: /^Job scheduler$/, key: 'host-queues', part: 'scheduler' },
    { label: /^E-mail delivery$/, key: 'host-email', part: 'outbox' },
    { label: /^SendGrid monitor$/, key: 'host-email', part: 'provider' },
    { label: /^Release identity$/, key: 'host-release', part: 'release' },
    { label: /^Scheduled backup$/, key: 'host-backup', part: 'dump' },
    { label: /^Owner-Mac off-site backup$/, key: 'host-backup', part: 'offsite' },
    { label: /^WAL archive$/, key: 'host-backup', part: 'wal' },
    { label: /^Local PITR rotation$/, key: 'host-backup', part: 'pitr' },
    { label: /^Sentry probe$/, key: 'host-external', part: 'sentry' },
    { label: /^Independent uptime/, key: 'host-external', part: 'uptime' },
    { label: /^Alert delivery$/, key: 'host-external', part: 'alertMail' },
    { label: /^Monitor configuration$/, key: 'host-other', part: 'config' },
];

/** A failing line no rule knows: a new monitor check must not vanish from the panel. */
export const UNMAPPED_RULE = { key: 'host-other', part: 'unmapped' } as const;
