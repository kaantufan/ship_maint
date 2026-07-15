import { useCallback, useEffect, useMemo, useState } from 'react';
import { ONBOARDING_STORAGE_KEY } from '../components/onboarding/tourSteps';
import { useAuthStore } from '../store/authStore';
import {
    readPrincipalValue,
    getActivePrincipal,
    toStoragePrincipal,
    writePrincipalValue,
    type StoragePrincipal,
} from '../lib/principalStorage';

const STORAGE_KEY = ONBOARDING_STORAGE_KEY;

interface OnboardingState {
    isComplete: boolean;
    stepIndex: number;
}

export function useOnboarding() {
    const user = useAuthStore((state) => state.user);
    const principal = useMemo(
        () => toStoragePrincipal(user),
        [user],
    );
    const principalKey = principal ? `${principal.companyId}:${principal.userId}` : null;
    const [isReady, setIsReady] = useState(false);
    const [state, setState] = useState<OnboardingState>({
        isComplete: false,
        stepIndex: 0,
    });

    useEffect(() => {
        setIsReady(false);
        const parsed = readPrincipalValue<Partial<OnboardingState>>(STORAGE_KEY, principal);
        if (parsed) {
            const candidateStep = parsed.stepIndex;
            setState({
                isComplete: parsed.isComplete === true,
                stepIndex: typeof candidateStep === 'number'
                    && Number.isInteger(candidateStep)
                    && candidateStep >= 0
                    ? candidateStep
                    : 0,
            });
        } else {
            setState({ isComplete: false, stepIndex: 0 });
        }
        setIsReady(true);
    }, [principalKey, principal]);

    const saveState = useCallback((newState: Partial<OnboardingState>) => {
        setState((prev) => {
            const updated = { ...prev, ...newState };
            writePrincipalValue(STORAGE_KEY, principal, updated);
            return updated;
        });
    }, [principal]);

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

export function isOnboardingSkipped(principal?: StoragePrincipal | null): boolean {
    const stored = readPrincipalValue<Partial<OnboardingState>>(
        STORAGE_KEY,
        principal ?? getActivePrincipal(),
    );
    return stored?.isComplete === true;
}
