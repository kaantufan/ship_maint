import { describe, expect, it } from 'vitest';
import { detectQuestionLanguage, insufficientEvidenceMessage } from './insufficientEvidenceMessage';

describe('detectQuestionLanguage', () => {
    it.each([
        ['P-101 pompasının garantisi ne kadar?', 'tr'],
        ['P-101 pompasi icin bakim araligi ne kadar', 'tr'],
        ['Wie hoch ist die maximale Vibration der Pumpe?', 'de'],
        ['¿Cuál es la vibración máxima de la bomba?', 'es'],
        ['Quelle est la vibration maximale de la pompe ?', 'fr'],
        ['Qual é a vibração máxima da bomba?', 'pt'],
        ['Какая максимальная вибрация насоса?', 'ru'],
        ['泵的最大振动是多少？', 'zh'],
        ['ポンプの最大振動はいくらですか？', 'ja'],
        ['펌프의 최대 진동은 얼마입니까?', 'ko'],
        ['ما هو الحد الأقصى لاهتزاز المضخة؟', 'ar'],
    ])('detects %s as %s', (question, language) => {
        expect(detectQuestionLanguage(question)).toBe(language);
    });

    it.each([
        'What is the maximum allowed vibration for pump P-101?',
        'What torque should I use on the impeller nut of P-101?',
        'P-101',
        '',
    ])('returns null for English or ambiguous text: %s', (question) => {
        expect(detectQuestionLanguage(question)).toBeNull();
    });
});

describe('insufficientEvidenceMessage', () => {
    it('answers in the question language, then the route language, then English', () => {
        expect(insufficientEvidenceMessage('P-101 pompasının garantisi ne kadar?', 'en')).toMatch(/^Bu soruyu yanıtlamak/);
        expect(insufficientEvidenceMessage('P-101', 'de')).toMatch(/^In den Unterlagen/);
        expect(insufficientEvidenceMessage('What is the warranty?')).toBe('There is not enough relevant facility evidence to answer this question.');
    });
});
