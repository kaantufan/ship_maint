/**
 * Vitest test setup — runs once before all tests.
 * Configures @testing-library/jest-dom matchers and global cleanup.
 */
import '@testing-library/jest-dom/vitest';
import { afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';

// Auto-cleanup after each test (unmount mounted components, clear DOM)
afterEach(() => {
    cleanup();
});

// Mock window.matchMedia (used by various libraries like react-grid-layout, MUI)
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
