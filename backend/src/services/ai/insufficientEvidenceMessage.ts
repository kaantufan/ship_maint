import type { SystemKbLanguage } from './systemKbIngestionService';

const MESSAGES: Record<SystemKbLanguage, string> = {
    en: 'There is not enough relevant facility evidence to answer this question.',
    tr: 'Bu soruyu yanıtlamak için tesis belgelerinde yeterli ilgili bilgi bulunamadı.',
    de: 'In den Unterlagen der Anlage wurden nicht genügend relevante Informationen gefunden, um diese Frage zu beantworten.',
    es: 'No se encontró suficiente información relevante en los documentos de la instalación para responder a esta pregunta.',
    fr: 'Les documents du site ne contiennent pas suffisamment d\'informations pertinentes pour répondre à cette question.',
    pt: 'Não foram encontradas informações relevantes suficientes nos documentos da instalação para responder a esta pergunta.',
    ru: 'В документах объекта недостаточно релевантной информации, чтобы ответить на этот вопрос.',
    zh: '设施文档中没有足够的相关信息来回答此问题。',
    ja: 'この質問に回答するための関連情報が施設の資料に十分ありません。',
    ko: '이 질문에 답변할 수 있는 관련 정보가 시설 문서에 충분하지 않습니다.',
    ar: 'لا توجد معلومات ذات صلة كافية في مستندات المنشأة للإجابة على هذا السؤال.',
};

// Checked in order: kana before Han so Japanese is not read as Chinese.
const SCRIPTS: Array<[SystemKbLanguage, RegExp]> = [
    ['ja', /[぀-ヿ]/u],
    ['ko', /[가-힯ᄀ-ᇿ]/u],
    ['zh', /[一-鿿]/u],
    ['ru', /[Ѐ-ӿ]/u],
    ['ar', /[؀-ۿ]/u],
];

// Latin-script hints: letters unique to a language count double, common question words once.
const LATIN: Array<[SystemKbLanguage, RegExp, Set<string>]> = [
    ['tr', /[ğışİĞŞ]/u, new Set(['ne', 'nedir', 'nasıl', 'nasil', 'hangi', 'kadar', 'için', 'icin', 'mi', 'mı', 'mu', 'mü', 'var', 'neden', 'nerede', 've', 'bir'])],
    ['de', /[ß]/u, new Set(['der', 'die', 'das', 'ist', 'wie', 'was', 'und', 'nicht', 'welche', 'wann', 'für', 'mit', 'ein', 'eine'])],
    ['es', /[ñ¿¡]/u, new Set(['el', 'los', 'las', 'qué', 'cómo', 'cuál', 'cuánto', 'es', 'del', 'por', 'una', 'y'])],
    ['fr', /[œèêëîïûù]/u, new Set(['le', 'les', 'est', 'quel', 'quelle', 'comment', 'pour', 'du', 'des', 'une', 'et', 'combien'])],
    ['pt', /[ãõ]/u, new Set(['o', 'os', 'qual', 'como', 'quanto', 'não', 'do', 'da', 'uma', 'é', 'e'])],
];

/** Best-effort language of a user question; null when it looks English or is ambiguous. */
export function detectQuestionLanguage(text: string): SystemKbLanguage | null {
    for (const [language, pattern] of SCRIPTS) if (pattern.test(text)) return language;
    const words = text.toLocaleLowerCase().split(/[^\p{L}]+/u).filter(Boolean);
    let best: SystemKbLanguage | null = null;
    let bestScore = 0;
    for (const [language, letters, stopwords] of LATIN) {
        const score = (letters.test(text) ? 2 : 0) + words.filter((word) => stopwords.has(word)).length;
        if (score > bestScore) { best = language; bestScore = score; }
    }
    return bestScore >= 2 ? best : null;
}

/** Abstain text in the question's language, else the route language, else English. */
export function insufficientEvidenceMessage(question: string, routeLanguage?: SystemKbLanguage): string {
    return MESSAGES[detectQuestionLanguage(question) ?? routeLanguage ?? 'en'];
}
