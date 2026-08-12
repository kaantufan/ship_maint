import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
    const initialState: OnboardingState = {
        isComplete: false,
        stepIndex: 0,
    };
    const [state, setState] = useState<OnboardingState>(initialState);
    const stateRef = useRef<OnboardingState>(initialState);

    useEffect(() => {
        setIsReady(false);
        const parsed = readPrincipalValue<Partial<OnboardingState>>(STORAGE_KEY, principal);
        if (parsed) {
            const candidateStep = parsed.stepIndex;
            const hydratedState = {
                isComplete: parsed.isComplete === true,
                stepIndex: typeof candidateStep === 'number'
                    && Number.isInteger(candidateStep)
                    && candidateStep >= 0
                    ? candidateStep
                    : 0,
            };
            stateRef.current = hydratedState;
            setState(hydratedState);
        } else {
            const cleanState = { isComplete: false, stepIndex: 0 };
            stateRef.current = cleanState;
            setState(cleanState);
        }
        setIsReady(true);
    }, [principalKey, principal]);

    const saveState = useCallback((newState: Partial<OnboardingState>): boolean => {
        const updated = { ...stateRef.current, ...newState };
        if (!writePrincipalValue(STORAGE_KEY, principal, updated)) {
            return false;
        }
        stateRef.current = updated;
        setState(updated);
        return true;
    }, [principal]);

    const completeOnboarding = useCallback(() => {
        return saveState({ isComplete: true, stepIndex: 0 });
    }, [saveState]);

    const restartTour = useCallback(() => {
        return saveState({ isComplete: false, stepIndex: 0 });
    }, [saveState]);

    const setStepIndex = useCallback((index: number) => {
        return saveState({ stepIndex: index });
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
