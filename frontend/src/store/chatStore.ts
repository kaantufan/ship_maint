/**
 * chatStore — minimal Zustand store for chat panel open/close state.
 *
 * Shared across ChatLauncher and InstallPrompt so that the PWA install banner
 * can hide itself when the chat panel is open (B9 fix — Option A).
 */
import { create } from 'zustand';

interface ChatState {
    isChatOpen: boolean;
    setChatOpen: (open: boolean) => void;
}

export const useChatStore = create<ChatState>((set) => ({
    isChatOpen: false,
    setChatOpen: (open) => set({ isChatOpen: open }),
}));
