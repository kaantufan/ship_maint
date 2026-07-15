/**
 * Vitest test setup — runs once before all tests.
 * Configures @testing-library/jest-dom matchers and global cleanup.
 */
import '@testing-library/jest-dom/vitest';
// Use a real IndexedDB implementation in browser tests.  This lets the
// offline database upgrade contract execute its V1 -> V2 transaction instead
// of only inspecting source strings.
import 'fake-indexeddb/auto';
import { afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';

// Auto-cleanup after each test (unmount mounted components, clear DOM)
afterEach(() => {
    cleanup();
});

// Mock window.matchMedia (used by various libraries, e.g. MUI)
if (typeof window !== 'undefined') {
    Object.defineProperty(window, 'matchMedia', {
        writable: true,
        configurable: true,
        value: (query: string) => ({
            matches: false,
            media: query,
            onchange: null,
            addListener: () => {},
            removeListener: () => {},
            addEventListener: () => {},
            removeEventListener: () => {},
            dispatchEvent: () => false,
        }),
    });

    // Mock ResizeObserver (used by recharts and others)
    (window as any).ResizeObserver = class ResizeObserver {
        observe() {}
        unobserve() {}
        disconnect() {}
    };

    // Mock IntersectionObserver
    (window as any).IntersectionObserver = class IntersectionObserver {
        observe() {}
        unobserve() {}
        disconnect() {}
        takeRecords() { return []; }
    };
}
