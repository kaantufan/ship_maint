// Despite the name this is a byte-based upper bound (1 unit per UTF-8 byte, see
// estimateProviderTextTokenUpperBound), so 16_000 units is about 4_000 real
// English tokens, far below the model context window.
export const AI_PROMPT_MAX_INPUT_TOKENS = 16_000;

export interface ProviderPromptHistoryMessage {
    role: 'user' | 'assistant';
    content: string;
}

export interface ProviderPromptBudgetInput {
    systemPrompt: string;
    currentUserMessage: string;
    history: readonly ProviderPromptHistoryMessage[];
    maxInputTokens?: number;
}

export interface ProviderPromptBudgetResult {
    history: ProviderPromptHistoryMessage[];
    estimatedInputTokens: number;
}

const MESSAGE_OVERHEAD_TOKENS = 4;
const RESPONSE_PRIMER_TOKENS = 2;

/**
 * A tokenizer-independent hard upper bound for provider input. One UTF-8 byte
 * per token is intentionally conservative: it cannot undercount CJK, emoji,
 * combining marks, malformed surrogate replacement, or mixed-script input.
 * Message framing overhead is included because the provider tokenizes roles
 * and message boundaries in addition to content.
 */
export function estimateProviderTextTokenUpperBound(value: string): number {
    return Buffer.byteLength(value, 'utf8') + MESSAGE_OVERHEAD_TOKENS;
}

/**
 * Applies one total provider-input budget across the system prompt, current
 * user message, and retained history. Mandatory content is never silently
 * truncated here; oldest history is dropped first and an impossible mandatory
 * payload fails closed.
 */
export function budgetProviderPrompt(
    input: ProviderPromptBudgetInput,
): ProviderPromptBudgetResult {
    const maxInputTokens = input.maxInputTokens
        ?? AI_PROMPT_MAX_INPUT_TOKENS;
    if (!Number.isSafeInteger(maxInputTokens) || maxInputTokens <= 0) {
        throw new Error('AI prompt token budget must be a positive safe integer');
    }
    if (maxInputTokens > AI_PROMPT_MAX_INPUT_TOKENS) {
        throw new Error(
            `AI prompt token budget cannot exceed ${AI_PROMPT_MAX_INPUT_TOKENS} tokens`,
        );
    }

    let estimatedInputTokens = RESPONSE_PRIMER_TOKENS
        + estimateProviderTextTokenUpperBound(input.systemPrompt)
        + estimateProviderTextTokenUpperBound(input.currentUserMessage);
    if (estimatedInputTokens > maxInputTokens) {
        throw new Error(
            `AI prompt mandatory content exceeds ${maxInputTokens} tokens`,
        );
    }

    const selected: ProviderPromptHistoryMessage[] = [];
    for (let index = input.history.length - 1; index >= 0; index -= 1) {
        const message = input.history[index];
        const messageTokens = estimateProviderTextTokenUpperBound(message.content);
        if (estimatedInputTokens + messageTokens > maxInputTokens) break;
        selected.unshift({ ...message });
        estimatedInputTokens += messageTokens;
    }
    // When truncation lands between a user/assistant pair, do not send an
    // orphaned assistant answer without the user turn that gave it meaning.
    if (
        selected.length < input.history.length
        && selected[0]?.role === 'assistant'
    ) {
        estimatedInputTokens -= estimateProviderTextTokenUpperBound(selected[0].content);
        selected.shift();
    }

    return { history: selected, estimatedInputTokens };
}
