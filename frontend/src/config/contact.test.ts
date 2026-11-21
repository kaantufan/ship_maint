import { describe, expect, it } from 'vitest';
import { createSupportMailto, SUPPORT_EMAIL } from './contact';

describe('support contact contract', () => {
    it('routes product and subscription mail links to the active support mailbox', () => {
        expect(SUPPORT_EMAIL).toBe('support.neryth@gmail.com');
        expect(createSupportMailto('Neryth Plan Upgrade')).toBe(
            'mailto:support.neryth@gmail.com?subject=Neryth%20Plan%20Upgrade',
        );
    });

    it.each(['', '   ', '\n\t'])('rejects an empty support subject %j', (subject) => {
        expect(() => createSupportMailto(subject)).toThrow('Support e-mail subject must not be empty');
    });
});
