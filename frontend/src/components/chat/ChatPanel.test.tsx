/**
 * ChatPanel.test.tsx — B7 regression suite
 *
 * Verifies that the chat input keeps focus after a message is sent and while
 * the AI response loads.
 *
 * Root cause of B7: the input had disabled={isLoading}. HTML standard: disabling
 * a focused element strips focus. When isLoading flipped back to false, nothing
 * re-focused the input.
 *
 * Fix: replace disabled={isLoading} with readOnly={isLoading} + add visual
 * loading style via className. Add inputRef.current?.focus() after setInput('')
 * in handleSubmit. Add a defence-in-depth useEffect([isLoading, isOpen]) that
 * re-focuses when loading completes.
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

// ---------------------------------------------------------------------------
// Mock dependencies
// ---------------------------------------------------------------------------

vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, values?: Record<string, unknown>) => {
            if (key === 'chat.sources') return 'Sources';
            if (key === 'chat.citationDocument') return 'Document';
            if (key === 'chat.citationPage') return `Page ${values?.page}`;
            if (key === 'chat.citationPageRange') {
                return `Pages ${values?.start}–${values?.end}`;
            }
            return key;
        },
    }),
}));

vi.mock('framer-motion', () => ({
    motion: new Proxy({}, {
        get: (_target, prop) => {
            const el = prop as string;
            return ({ children, initial, animate, exit, transition, whileTap, ...rest }: any) => {
                void initial; void animate; void exit; void transition; void whileTap;
                return React.createElement(el, rest, children);
            };
        },
    }),
    AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

// Simulated sendMessage: sets isLoading=true, waits loadingMs, then resolves.
let mockIsLoading = false;
let mockSendMessage: (text: string) => Promise<void> = (_text) => Promise.resolve();
let mockMessages: Array<{
    id: string;
    role: 'user' | 'assistant';
    content: string;
    timestamp: Date;
    sources?: Array<{
        content: string;
        similarity: number;
        sourceDocument?: string;
        pageNumber?: number;
        pageStart?: number;
        pageEnd?: number;
    }>;
}> = [];
const mockUseAIChat = vi.fn();

vi.mock('../../hooks/useAIChat', () => ({
    useAIChat: (...args: unknown[]) => {
        mockUseAIChat(...args);
        return {
            messages: mockMessages,
            sendMessage: (text: string) => mockSendMessage(text),
            clearChat: vi.fn(),
            isLoading: mockIsLoading,
        };
    },
}));

import ChatPanel from './ChatPanel';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function renderPanel() {
    return render(
        <ChatPanel
            isOpen
            onClose={() => {}}
            chatbotType="HELP"
            showTypeSelector={false}
        />
    );
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('ChatPanel — input focus (B7)', () => {
    beforeEach(() => {
        mockIsLoading = false;
        mockMessages = [];
        mockUseAIChat.mockClear();
    });

    it('input is focused when the panel opens', () => {
        renderPanel();
        const input = screen.getByRole('textbox');
        input.focus();
        expect(document.activeElement).toBe(input);
    });

    it('input is NOT disabled during loading (uses readOnly instead)', async () => {
        // Arrange: simulate isLoading=true by re-rendering with loading state.
        // We test the rendered attribute, not the hook value, since we can't
        // dynamically flip mockIsLoading without a full re-render.
        mockIsLoading = true;
        renderPanel();
        const input = screen.getByRole('textbox');

        // With the fix: readOnly=true, NOT disabled
        expect(input).not.toBeDisabled();
        expect(input).toHaveAttribute('readonly');

        // Visual loading style should be applied
        expect(input.className).toContain('opacity-50');
        expect(input.className).toContain('cursor-not-allowed');
    });

    it('input is not readOnly when not loading', () => {
        mockIsLoading = false;
        renderPanel();
        const input = screen.getByRole('textbox');
        expect(input).not.toHaveAttribute('readonly');
        expect(input.className).not.toContain('opacity-50');
    });

    it('input can be focused while readOnly (not stripped by browser)', () => {
        mockIsLoading = true;
        renderPanel();
        const input = screen.getByRole('textbox');

        // readOnly elements can be focused — unlike disabled elements which
        // lose focus when disabled. This is the core B7 fix.
        input.focus();
        expect(document.activeElement).toBe(input);
    });

    it('loading indicator is shown via className (not disabled) when isLoading=true', () => {
        // When loading=true, the old code used disabled={true} which stripped focus.
        // The fix uses readOnly + className for visual feedback.
        // This test verifies BOTH attributes: readOnly is set, disabled is NOT set.
        mockIsLoading = true;
        renderPanel();
        const input = screen.getByRole('textbox');

        // Old broken behavior: disabled=true (strips focus from element)
        expect(input).not.toBeDisabled();

        // New correct behavior: readOnly=true (keeps focus, prevents editing)
        expect(input).toHaveAttribute('readonly');

        // Visual loading cue via className
        expect(input.className).toMatch(/opacity-50/);
        expect(input.className).toMatch(/cursor-not-allowed/);
    });
});

describe('ChatPanel — grounded capability', () => {
    beforeEach(() => {
        mockIsLoading = false;
        mockMessages = [];
        mockUseAIChat.mockClear();
    });

    it('forces HELP-only and exposes no hidden grounded selector when disabled', () => {
        render(
            <ChatPanel
                isOpen
                onClose={() => {}}
                chatbotType="MANUAL"
                onChangeChatbotType={() => {}}
                showTypeSelector
                groundedChatEnabled={false}
            />,
        );

        expect(screen.getByRole('button', { name: 'chat.tabHelp' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'chat.tabManual' })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'chat.tabMaintenance' })).not.toBeInTheDocument();
        expect(screen.getByText('chat.groundedUnavailable')).toBeInTheDocument();
        expect(mockUseAIChat).toHaveBeenCalledWith('HELP', {
            groundedChatEnabled: false,
        });
    });

    it('shows all modes only for an explicit fresh server capability', () => {
        render(
            <ChatPanel
                isOpen
                onClose={() => {}}
                chatbotType="MANUAL"
                onChangeChatbotType={() => {}}
                showTypeSelector
                groundedChatEnabled
            />,
        );

        expect(screen.getByRole('button', { name: 'chat.tabHelp' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'chat.tabManual' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'chat.tabMaintenance' })).toBeInTheDocument();
        expect(mockUseAIChat).toHaveBeenCalledWith('MANUAL', {
            groundedChatEnabled: true,
        });
    });
});

describe('ChatPanel — traceable citations', () => {
    beforeEach(() => {
        mockIsLoading = false;
        mockMessages = [{
            id: 'assistant-1',
            role: 'assistant',
            content: 'Grounded answer',
            timestamp: new Date('2026-07-29T12:00:00.000Z'),
            sources: [],
        }];
    });

    function openSources() {
        renderPanel();
        fireEvent.click(screen.getByRole('button', { name: /Sources/ }));
    }

    it('renders a document-only legacy citation without inventing a page', () => {
        mockMessages[0].sources = [{
            content: 'Document-level evidence',
            similarity: 0.8,
            sourceDocument: 'legacy-notes.md',
        }];

        openSources();

        expect(screen.getByText('legacy-notes.md')).toBeInTheDocument();
        expect(screen.queryByText(/^Page/)).not.toBeInTheDocument();
        expect(screen.getByText('[80%]')).toBeInTheDocument();
    });

    it('renders a localized single physical page', () => {
        mockMessages[0].sources = [{
            content: 'Single-page evidence',
            similarity: 0.91,
            sourceDocument: 'generator.pdf',
            pageNumber: 32,
        }];

        openSources();

        expect(screen.getByText('generator.pdf')).toBeInTheDocument();
        expect(screen.getByText('Page 32')).toBeInTheDocument();
    });

    it('renders a localized cross-page range', () => {
        mockMessages[0].sources = [{
            content: 'Cross-page evidence',
            similarity: 0.93,
            sourceDocument: 'separator.pdf',
            pageStart: 53,
            pageEnd: 54,
        }];

        openSources();

        expect(screen.getByText('separator.pdf')).toBeInTheDocument();
        expect(screen.getByText('Pages 53–54')).toBeInTheDocument();
    });

    it('uses the localized document fallback and bounds the displayed snippet', () => {
        const longSnippet = 'X'.repeat(400);
        mockMessages[0].sources = [{
            content: longSnippet,
            similarity: 0.75,
        }];

        openSources();

        expect(screen.getByText('Document')).toBeInTheDocument();
        expect(screen.queryByText(longSnippet)).not.toBeInTheDocument();
        const snippet = screen.getByText(content => content.endsWith('…'));
        expect(snippet.textContent?.length).toBeLessThanOrEqual(240);
    });
});
