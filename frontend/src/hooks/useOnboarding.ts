import { useCallback, useEffect, useState } from 'react';
import { ONBOARDING_STORAGE_KEY } from '../components/onboarding/tourSteps';

const STORAGE_KEY = ONBOARDING_STORAGE_KEY;

interface OnboardingState {
    isComplete: boolean;
    stepIndex: number;
}

export function useOnboarding() {
    const [isReady, setIsReady] = useState(false);
    const [state, setState] = useState<OnboardingState>({
        isComplete: false,
        stepIndex: 0,
    });

    useEffect(() => {
        const stored = localStorage.getItem(STORAGE_KEY);
        if (stored) {
            try {
                const parsed = JSON.parse(stored);
                setState({
                    isComplete: parsed.isComplete ?? false,
                    stepIndex: parsed.stepIndex ?? 0,
                });
            } catch {
                localStorage.removeItem(STORAGE_KEY);
            }
        }
        setIsReady(true);
    }, []);

    const saveState = useCallback((newState: Partial<OnboardingState>) => {
        setState((prev) => {
            const updated = { ...prev, ...newState };
            localStorage.setItem(STORAGE_KEY, JSON.stringify(updated));
            return updated;
        });
    }, []);

    const completeOnboarding = useCallback(() => {
        saveState({ isComplete: true, stepIndex: 0 });
    }, [saveState]);

    const restartTour = useCallback(() => {
        saveState({ isComplete: false, stepIndex: 0 });
    }, [saveState]);

    const setStepIndex = useCallback((index: number) => {
        saveState({ stepIndex: index });
    }, [saveState]);

    return {
        isReady,
        isOnboardingComplete: state.isComplete,
        currentStepIndex: state.stepIndex,
        completeOnboarding,
        restartTour,
        setStepIndex,
    };
}

export function isOnboardingSkipped(): boolean {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (!stored) return false;
    try {
        const parsed = JSON.parse(stored);
        return parsed.isComplete === true;
    } catch {
        return false;
    }
}
