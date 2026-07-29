import { describe, expect, it } from 'vitest';
import { CHATBOT_SYSTEM_PROMPTS } from './aiConfig';

describe('AI chatbot system prompts', () => {
    it('requires MANUAL answers to be complete, exact, evidence-bound, and citation-safe', () => {
        const prompt = CHATBOT_SYSTEM_PROMPTS.MANUAL;

        expect(prompt).toMatch(/answer every clause/i);
        expect(prompt).toMatch(/exact values and units/i);
        expect(prompt).toMatch(/distinguish similar/i);
        expect(prompt).toMatch(/never infer missing numeric or safety/i);
        expect(prompt).toMatch(/abstain/i);
        expect(prompt).toMatch(/provider-visible source/i);
    });

    it('does not apply MANUAL-only evidence wording to HELP or MAINTENANCE', () => {
        expect(CHATBOT_SYSTEM_PROMPTS.HELP).not.toMatch(/provider-visible source/i);
        expect(CHATBOT_SYSTEM_PROMPTS.MAINTENANCE).not.toMatch(/provider-visible source/i);
    });
});
