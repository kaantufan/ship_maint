/**
 * useOnboarding.test.tsx — Tier 2 onboarding hook suite
 *
 * Verifies:
 *  (1) Initial state from empty localStorage: isComplete=false, stepIndex=0
 *  (2) completeOnboarding() sets isComplete=true, persists to localStorage
 *  (3) restartTour() resets isComplete to false
 *  (4) setStepIndex() advances stepIndex, persists
 *  (5) Hydrates from existing localStorage on mount
 *  (6) isOnboardingSkipped() utility function
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { useOnboarding, isOnboardingSkipped } from './useOnboarding';
import { ONBOARDING_STORAGE_KEY } from '../components/onboarding/tourSteps';
import { principalStorageKey } from '../lib/principalStorage';
import { useAuthStore } from '../store/authStore';

const principal = { companyId: 'company-1', userId: 'user-1' };
const scopedKey = () => principalStorageKey(ONBOARDING_STORAGE_KEY, principal)!;

// ─── Cleanup localStorage between tests ────────────��──────────────────────────

beforeEach(() => {
    localStorage.removeItem(scopedKey());
    localStorage.removeItem(ONBOARDING_STORAGE_KEY);
    useAuthStore.setState({
        user: {
            id: principal.userId,
            email: 'user@example.com',
            name: 'User',
            role: 'ADMIN',
            companyId: principal.companyId,
            companyName: 'Tenant',
        },
        isAuthenticated: true,
    });
});

afterEach(() => {
    localStorage.removeItem(scopedKey());
    localStorage.removeItem(ONBOARDING_STORAGE_KEY);
});

// ────────��───────────────────────────────────────────────────��────────────────
// Initial state
// ─────────────────��───────────────────────��─────────────────────────────────���─

describe('useOnboarding — initial state', () => {
    it('starts with isOnboardingComplete=false and stepIndex=0', async () => {
        const { result } = renderHook(() => useOnboarding());

        await waitFor(() => {
            expect(result.current.isReady).toBe(true);
        });

        expect(result.current.isOnboardingComplete).toBe(false);
        expect(result.current.currentStepIndex).toBe(0);
    });

    it('isReady becomes true after hydration', async () => {
        const { result } = renderHook(() => useOnboarding());

        await waitFor(() => {
            expect(result.current.isReady).toBe(true);
        });
    });

    it('exposes all required functions', () => {
        const { result } = renderHook(() => useOnboarding());

        expect(typeof result.current.completeOnboarding).toBe('function');
        expect(typeof result.current.restartTour).toBe('function');
        expect(typeof result.current.setStepIndex).toBe('function');
    });
});

// ──────────────────────────���──────────────────────────────────────────────────
// completeOnboarding()
// ────────────────────────────────────���───────────────────────────────��────────

describe('useOnboarding — completeOnboarding()', () => {
    it('sets isOnboardingComplete to true', async () => {
        const { result } = renderHook(() => useOnboarding());

        await waitFor(() => { expect(result.current.isReady).toBe(true); });

        act(() => { result.current.completeOnboarding(); });

        expect(result.current.isOnboardingComplete).toBe(true);
    });

    it('persists to localStorage', async () => {
        const { result } = renderHook(() => useOnboarding());

        await waitFor(() => { expect(result.current.isReady).toBe(true); });

        act(() => { result.current.completeOnboarding(); });

        const stored = JSON.parse(localStorage.getItem(scopedKey()) || '{}');
        expect(stored.isComplete).toBe(true);
    });

    it('resets stepIndex to 0 on completion', async () => {
        const { result } = renderHook(() => useOnboarding());

        await waitFor(() => { expect(result.current.isReady).toBe(true); });

        act(() => { result.current.setStepIndex(3); });
        act(() => { result.current.completeOnboarding(); });

        expect(result.current.currentStepIndex).toBe(0);
    });

    it('keeps onboarding open when principal-scoped storage rejects completion', async () => {
        const setItem = vi.spyOn(localStorage, 'setItem')
            .mockImplementationOnce(() => { throw new DOMException('denied'); });
        const { result } = renderHook(() => useOnboarding());

        await waitFor(() => { expect(result.current.isReady).toBe(true); });

        let persisted = true;
        act(() => { persisted = result.current.completeOnboarding(); });

        expect(persisted).toBe(false);
        expect(result.current.isOnboardingComplete).toBe(false);
        expect(localStorage.getItem(scopedKey())).toBeNull();
        setItem.mockRestore();
    });
});

// ────────────────────────────────��────────────────────────────────���───────────
// restartTour()
// ────────────────────────────────────────��────────────────────────────────────

describe('useOnboarding — restartTour()', () => {
    it('sets isOnboardingComplete back to false', async () => {
        const { result } = renderHook(() => useOnboarding());

        await waitFor(() => { expect(result.current.isReady).toBe(true); });

        act(() => { result.current.completeOnboarding(); });
        expect(result.current.isOnboardingComplete).toBe(true);

        act(() => { result.current.restartTour(); });
        expect(result.current.isOnboardingComplete).toBe(false);
    });

    it('resets stepIndex to 0', async () => {
        const { result } = renderHook(() => useOnboarding());

        await waitFor(() => { expect(result.current.isReady).toBe(true); });

        act(() => { result.current.setStepIndex(5); });
        act(() => { result.current.restartTour(); });

        expect(result.current.currentStepIndex).toBe(0);
    });
});

// ───────────────────────────────��─────────────────────────────────────────────
// setStepIndex()
// ──────────────────��──────────────────────────��───────────────────────────────

describe('useOnboarding — shared between instances', () => {
    it('lets a restart in one instance (help button) reach another (tour) at once', async () => {
        localStorage.setItem(scopedKey(), JSON.stringify({ isComplete: true, stepIndex: 0 }));
        const tour = renderHook(() => useOnboarding());
        const helpButton = renderHook(() => useOnboarding());
        await waitFor(() => expect(tour.result.current.isOnboardingComplete).toBe(true));

        act(() => { helpButton.result.current.restartTour(); });

        await waitFor(() => expect(tour.result.current.isOnboardingComplete).toBe(false));
    });
});

describe('useOnboarding — setStepIndex()', () => {
    it('advances to the given step index', async () => {
        const { result } = renderHook(() => useOnboarding());

        await waitFor(() => { expect(result.current.isReady).toBe(true); });

        act(() => { result.current.setStepIndex(2); });

        expect(result.current.currentStepIndex).toBe(2);
    });

    it('persists stepIndex to localStorage', async () => {
        const { result } = renderHook(() => useOnboarding());

        await waitFor(() => { expect(result.current.isReady).toBe(true); });

        act(() => { result.current.setStepIndex(4); });

        const stored = JSON.parse(localStorage.getItem(scopedKey()) || '{}');
        expect(stored.stepIndex).toBe(4);
    });
});

// ──────────────────────────────────��──────────────────────────────��───────────
// Hydration from existing localStorage
// ─────────────────────────────────────────────────────────────────────���───────

describe('useOnboarding — localStorage hydration', () => {
    it('restores isComplete=true from localStorage on mount', async () => {
        localStorage.setItem(scopedKey(), JSON.stringify({ isComplete: true, stepIndex: 0 }));

        const { result } = renderHook(() => useOnboarding());

        await waitFor(() => { expect(result.current.isReady).toBe(true); });

        expect(result.current.isOnboardingComplete).toBe(true);
    });

    it('restores stepIndex from localStorage on mount', async () => {
        localStorage.setItem(scopedKey(), JSON.stringify({ isComplete: false, stepIndex: 3 }));

        const { result } = renderHook(() => useOnboarding());

        await waitFor(() => { expect(result.current.isReady).toBe(true); });

        expect(result.current.currentStepIndex).toBe(3);
    });

    it('handles corrupted localStorage gracefully (removes it)', async () => {
        localStorage.setItem(scopedKey(), 'NOT_VALID_JSON{{{');

        const { result } = renderHook(() => useOnboarding());

        await waitFor(() => { expect(result.current.isReady).toBe(true); });

        // Should not throw; falls back to defaults
        expect(result.current.isOnboardingComplete).toBe(false);
        expect(result.current.currentStepIndex).toBe(0);
        // localStorage should be cleaned up
        expect(localStorage.getItem(scopedKey())).toBeNull();
    });
});

// ────────────────────────────────────��────────────────────────────────��───────
// isOnboardingSkipped() utility
// ───────────────────────────────────────���─────────────────────────────────────

describe('isOnboardingSkipped()', () => {
    it('returns false when localStorage is empty', () => {
        expect(isOnboardingSkipped()).toBe(false);
    });

    it('returns true when isComplete=true in localStorage', () => {
        localStorage.setItem(scopedKey(), JSON.stringify({ isComplete: true }));
        expect(isOnboardingSkipped(principal)).toBe(true);
    });

    it('returns false when isComplete=false', () => {
        localStorage.setItem(scopedKey(), JSON.stringify({ isComplete: false }));
        expect(isOnboardingSkipped(principal)).toBe(false);
    });

    it('returns false on parse error', () => {
        localStorage.setItem(scopedKey(), 'GARBAGE');
        expect(isOnboardingSkipped(principal)).toBe(false);
    });
});
