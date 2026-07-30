/**
 * ChatLauncher.test.tsx — Tier 3 chat launcher suite
 *
 * Verifies:
 *  (1) FAB renders with 'Open chat' aria-label initially
 *  (2) Clicking FAB opens the chat panel (aria-label changes to 'Close chat')
 *  (3) Clicking again closes the panel
 *  (4) Unread badge appears after first interaction (hasInteracted=true, closed)
 *  (5) Badge is not shown when panel is open
 *  (6) ChatPanel is mounted with HELP type by default
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import ChatLauncher from './ChatLauncher';

vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string) => ({
            'chat.openChatAria': 'Open chat',
            'chat.closeChatAria': 'Close chat',
        }[key] ?? key),
    }),
}));

// ─── Mock ChatPanel — avoid rendering the full chat panel ────────────────────

vi.mock('./ChatPanel', () => ({
    default: ({ isOpen, chatbotType, groundedChatEnabled }: { isOpen: boolean; onClose: () => void; chatbotType: string; showTypeSelector: boolean; groundedChatEnabled?: boolean; onChangeChatbotType?: (type: string) => void }) => (
        <div
            data-testid="chat-panel"
            data-open={isOpen ? 'true' : 'false'}
            data-chatbot-type={chatbotType}
            data-grounded-enabled={groundedChatEnabled ? 'true' : 'false'}
        />
    ),
}));

let mockGroundedChatEnabled = false;
vi.mock('../../hooks/useAICapabilities', () => ({
    useAICapabilities: () => ({
        groundedChatEnabled: mockGroundedChatEnabled,
        isPending: false,
        isError: false,
    }),
}));

// ─── Mock chatStore ────────────────────────────────────────────────────────────

const mockSetChatOpen = vi.fn();
vi.mock('../../store/chatStore', () => ({
    useChatStore: (selector: (state: any) => any) =>
        selector({ setChatOpen: mockSetChatOpen }),
}));

// ─── Mock framer-motion ───────────────────────────────────────────────────────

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
    AnimatePresence: ({ children, mode }: { children: React.ReactNode; mode?: string }) => {
        void mode;
        return <>{children}</>;
    },
}));

// ─── Reset ────────────────────────────────────────────────────────────────────

beforeEach(() => {
    mockSetChatOpen.mockClear();
    mockGroundedChatEnabled = false;
});

// ─────────────────────────────────────────────────────────────────────────────
// Initial render
// ─────────────────────────────────────────────────────────────────────────────

describe('ChatLauncher — initial render', () => {
    it('renders the FAB with "Open chat" aria-label', () => {
        render(<ChatLauncher />);
        expect(screen.getByRole('button', { name: /open chat/i })).toBeDefined();
    });

    it('panel is closed by default (data-open="false")', () => {
        render(<ChatLauncher />);
        const panel = screen.getByTestId('chat-panel');
        expect(panel.getAttribute('data-open')).toBe('false');
    });

    it('no unread badge on first render (hasInteracted=false)', () => {
        render(<ChatLauncher />);
        // badge is a span with bg-red-500 — should not exist initially
        const badge = document.querySelector('.bg-red-500');
        expect(badge).toBeNull();
    });

    it('passes the fail-closed server capability to the panel', () => {
        render(<ChatLauncher />);
        expect(screen.getByTestId('chat-panel')).toHaveAttribute(
            'data-grounded-enabled',
            'false',
        );
        expect(screen.getByTestId('chat-panel')).toHaveAttribute(
            'data-chatbot-type',
            'HELP',
        );
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// Toggle behavior
// ─────────────────────────────────────────────────────────────────────────────

describe('ChatLauncher — toggle behavior', () => {
    it('clicking FAB opens the panel', () => {
        render(<ChatLauncher />);
        const fab = screen.getByRole('button', { name: /open chat/i });

        act(() => { fireEvent.click(fab); });

        const panel = screen.getByTestId('chat-panel');
        expect(panel.getAttribute('data-open')).toBe('true');
    });

    it('clicking FAB changes aria-label to "Close chat"', () => {
        render(<ChatLauncher />);
        const fab = screen.getByRole('button', { name: /open chat/i });

        act(() => { fireEvent.click(fab); });

        expect(screen.getByRole('button', { name: /close chat/i })).toBeDefined();
    });

    it('clicking FAB a second time closes the panel', () => {
        render(<ChatLauncher />);
        const fab = screen.getByRole('button', { name: /open chat/i });

        act(() => { fireEvent.click(fab); });
        act(() => {
            // Now find the close button
            const closeBtn = screen.getByRole('button', { name: /close chat/i });
            fireEvent.click(closeBtn);
        });

        const panel = screen.getByTestId('chat-panel');
        expect(panel.getAttribute('data-open')).toBe('false');
    });

    it('calls setChatOpen(true) on open', () => {
        render(<ChatLauncher />);
        act(() => { fireEvent.click(screen.getByRole('button', { name: /open chat/i })); });
        expect(mockSetChatOpen).toHaveBeenCalledWith(true);
    });

    it('calls setChatOpen(false) on close', () => {
        render(<ChatLauncher />);
        act(() => { fireEvent.click(screen.getByRole('button', { name: /open chat/i })); });
        act(() => { fireEvent.click(screen.getByRole('button', { name: /close chat/i })); });
        expect(mockSetChatOpen).toHaveBeenCalledWith(false);
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// Unread badge
// ─────────────────────────────────────────────────────────────────────────────

describe('ChatLauncher — unread badge', () => {
    it('badge appears after open then close (hasInteracted=true, closed)', () => {
        render(<ChatLauncher />);

        // Open
        act(() => { fireEvent.click(screen.getByRole('button', { name: /open chat/i })); });
        // Close
        act(() => { fireEvent.click(screen.getByRole('button', { name: /close chat/i })); });

        // Now hasInteracted=true and panel is closed → badge should show
        const badge = document.querySelector('.bg-red-500');
        expect(badge).not.toBeNull();
    });

    it('badge is not shown when panel is open', () => {
        render(<ChatLauncher />);

        // Open (hasInteracted becomes true)
        act(() => { fireEvent.click(screen.getByRole('button', { name: /open chat/i })); });

        // Panel is open — no badge
        const badge = document.querySelector('.bg-red-500');
        expect(badge).toBeNull();
    });
});
