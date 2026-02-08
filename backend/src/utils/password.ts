import crypto from 'crypto';

const UPPERCASE = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // No I, O to avoid confusion
const LOWERCASE = 'abcdefghjkmnpqrstuvwxyz'; // No i, l, o
const DIGITS = '23456789'; // No 0, 1 to avoid confusion
const SPECIAL = '!@#$%&*';

/**
 * Generate a secure password with guaranteed character category diversity.
 * At least 2 uppercase, 2 digits, 1 special, rest lowercase.
 */
export function generateSecurePassword(length: number = 12): string {
    if (length < 8) throw new Error('Password length must be at least 8');

    const chars: string[] = [];

    // Guarantee minimum diversity
    chars.push(pickRandom(UPPERCASE), pickRandom(UPPERCASE));
    chars.push(pickRandom(DIGITS), pickRandom(DIGITS));
    chars.push(pickRandom(SPECIAL));

    // Fill remaining with mixed characters
    const all = UPPERCASE + LOWERCASE + DIGITS + SPECIAL;
    while (chars.length < length) {
        chars.push(pickRandom(all));
    }

    // Fisher-Yates shuffle
    for (let i = chars.length - 1; i > 0; i--) {
        const j = crypto.randomInt(0, i + 1);
        [chars[i], chars[j]] = [chars[j], chars[i]];
    }

    return chars.join('');
}

function pickRandom(charset: string): string {
    return charset[crypto.randomInt(0, charset.length)];
}
