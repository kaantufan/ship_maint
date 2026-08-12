import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
    Joyride,
    type Step,
    type Locale,
    type EventData,
    type Options,
    type TooltipRenderProps,
} from 'react-joyride';
import { tourSteps, joyrideLocale } from './tourSteps';
import { useOnboarding } from '../../hooks/useOnboarding';

// Joyride status/action/event constants (not exported from package)
const STATUS = {
    SKIPPED: 'skipped',
    FINISHED: 'finished',
    RUNNING: 'running',
    READY: 'ready',
} as const;

const ACTIONS = {
    SKIP: 'skip',
    CLOSE: 'close',
    STOP: 'stop',
    NEXT: 'next',
    BACK: 'back',
} as const;

const LIFECYCLE = {
    INIT: 'init',
    READY: 'ready',
    COMPLETE: 'complete',
    BEACON: 'beacon',
    TOOLTIP: 'tooltip',
} as const;

const EVENTS = {
    STEP_AFTER: 'step:after',
    STEP_BEFORE: 'step:before',
    TARGET_NOT_FOUND: 'error:target_not_found',
    TOOLTIP: 'tooltip',
} as const;

interface OnboardingTourProps {
    run?: boolean;
    onComplete?: () => void;
}

function AccessibleOnboardingTooltip({
    backProps,
    index,
    isLastStep,
    primaryProps,
    skipProps,
    step,
    tooltipProps,
}: TooltipRenderProps) {
    return (
        <section
            {...tooltipProps}
            aria-labelledby="neryth-onboarding-title"
            aria-describedby="neryth-onboarding-content"
            className="w-[min(400px,calc(100vw-32px))] overflow-hidden rounded-xl border border-n-border bg-n-panel p-5 text-n-text"
            style={{ isolation: 'isolate' }}
        >
            {step.title && (
                <h2 id="neryth-onboarding-title" className="text-lg font-semibold text-n-text">
                    {step.title}
                </h2>
            )}
            <div id="neryth-onboarding-content" className="mt-2 text-sm leading-6 text-n-text">
                {step.content}
            </div>
            <div className="mt-5 flex flex-wrap items-center justify-end gap-2 border-t border-n-border pt-4">
                {!isLastStep && (
                    <button type="button" {...skipProps} className="btn-ghost min-h-11 px-3 text-sm" />
                )}
                {index > 0 && (
                    <button type="button" {...backProps} className="btn-secondary min-h-11 px-3 text-sm" />
                )}
                <button type="button" {...primaryProps} className="btn-primary min-h-11 px-4 text-sm" />
            </div>
        </section>
    );
}

export default function OnboardingTour({ run: runProp, onComplete }: OnboardingTourProps) {
    const { t } = useTranslation();
    const location = useLocation();
    // S1-T13: only auto-trigger tour on dashboard root, not on every page mount
    const isDashboardRoute = location.pathname === '/' || location.pathname === '/dashboard';
    const {
        isReady,
        isOnboardingComplete,
        setStepIndex: persistStepIndex,
        completeOnboarding,
    } = useOnboarding();

    // Single source of truth for run state
    const [isRunning, setIsRunning] = useState(false);
    // Graceful closure state
    const [isClosing, setIsClosing] = useState(false);
    // Current step index (controlled mode)
    const [currentStep, setCurrentStep] = useState(0);
    // A denied principal-scoped persistence write must restart Joyride's own
    // internal state machine after it has transitioned to SKIPPED.
    const [tourInstanceKey, setTourInstanceKey] = useState(0);
    // Track if tour was manually started
    const manuallyStartedRef = useRef(false);
    // Timer refs for proper cleanup (browser timer type is number)
    const autoRunTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    // Memoized steps to prevent re-renders from t function reference changes
    const steps = useMemo<Step[]>(() => {
        if (!isReady) return [];
        return tourSteps(t).map(({ id: _id, ...step }) => step);
    }, [isReady, t]);

    // Unified run control effect with priority: runProp > auto-run > false
    useEffect(() => {
        // Clear any existing auto-run timer
        if (autoRunTimerRef.current) {
            clearTimeout(autoRunTimerRef.current);
            autoRunTimerRef.current = null;
        }

        // Priority 1: External prop (highest priority)
        if (runProp !== undefined) {
            setIsRunning(runProp);
            if (runProp) {
                manuallyStartedRef.current = true;
            }
        }
        // Priority 2: Auto-run for first-time users (only if not manually started)
        else if (isReady && !isOnboardingComplete && !isClosing && !manuallyStartedRef.current && isDashboardRoute) {
            autoRunTimerRef.current = setTimeout(() => {
                setIsRunning(true);
            }, 500);
        }
        // Default: ensure stopped
        else if (!runProp && !isClosing) {
            setIsRunning(false);
        }

        return () => {
            if (autoRunTimerRef.current) {
                clearTimeout(autoRunTimerRef.current);
            }
        };
    }, [runProp, isReady, isOnboardingComplete, isClosing, isDashboardRoute]);

    // Cleanup on unmount - critical for memory management
    useEffect(() => {
        return () => {
            if (autoRunTimerRef.current) {
                clearTimeout(autoRunTimerRef.current);
            }
            if (closeTimerRef.current) {
                clearTimeout(closeTimerRef.current);
            }
        };
    }, []);

    // Joyride portals the dialog outside #root. While the modal is running,
    // keep the application shell out of the accessibility tree and pointer
    // order. Centered welcome/finish steps have no visual target, so hiding
    // the shell also gives their copy one deterministic opaque backdrop.
    // Targeted steps restore shell visibility while retaining modal isolation.
    useEffect(() => {
        if (!isRunning) return undefined;

        const appRoot = document.getElementById('root');
        if (!appRoot) return undefined;

        const rootWasInert = appRoot.hasAttribute('inert');
        const previousAriaHidden = appRoot.getAttribute('aria-hidden');
        const previousVisibility = appRoot.style.visibility;
        appRoot.setAttribute('inert', '');
        appRoot.setAttribute('aria-hidden', 'true');
        if (steps[currentStep]?.placement === 'center') {
            appRoot.style.visibility = 'hidden';
        }

        return () => {
            if (!rootWasInert) appRoot.removeAttribute('inert');
            if (previousAriaHidden == null) appRoot.removeAttribute('aria-hidden');
            else appRoot.setAttribute('aria-hidden', previousAriaHidden);
            appRoot.style.visibility = previousVisibility;
        };
    }, [currentStep, isRunning, steps]);

    // Handle graceful closure with delay
    const handleClose = useCallback(() => {
        // A failed principal-scoped write must not create a same-document
        // false completion that reopens after navigation or reload.
        if (!completeOnboarding()) {
            setIsRunning(true);
            setIsClosing(false);
            setTourInstanceKey((key) => key + 1);
            return;
        }
        setIsRunning(false);
        setIsClosing(true);

        // Clear any existing close timer
        if (closeTimerRef.current) {
            clearTimeout(closeTimerRef.current);
        }

        // Delay before completing to allow animations
        closeTimerRef.current = setTimeout(() => {
            setIsClosing(false);
            onComplete?.();
        }, 300);
    }, [completeOnboarding, onComplete]);

    const handleEvent = useCallback(
        (data: EventData) => {
            const {
                action,
                index,
                status,
                type,
                lifecycle,
            } = data;

            // Update persisted step index when tooltip shows (actual step change)
            if (type === EVENTS.TOOLTIP && typeof index === 'number') {
                setCurrentStep(index);
                persistStepIndex(index);
            }

            // Handle skip action (user clicked X or Skip button)
            if (action === ACTIONS.SKIP || action === ACTIONS.CLOSE || status === STATUS.SKIPPED) {
                handleClose();
                return;
            }

            // Handle stop action
            if (action === ACTIONS.STOP) {
                setIsRunning(false);
                return;
            }

            // Handle step advancement (controlled mode)
            // Only advance if we get STEP_AFTER
            if (type === EVENTS.STEP_AFTER) {
                const nextIndex = (index ?? 0) + 1;

                // Bounds checking
                if (nextIndex < steps.length) {
                    setCurrentStep(nextIndex);
                    persistStepIndex(nextIndex);
                } else {
                    // Final step completed - handle finish
                    handleClose();
                }
                return;
            }

            // Handle target not found error
            if (type === EVENTS.TARGET_NOT_FOUND) {
                console.warn(`Onboarding: Target not found for step ${index}, skipping...`);
                const nextIndex = (index ?? 0) + 1;
                if (nextIndex < steps.length) {
                    setCurrentStep(nextIndex);
                    persistStepIndex(nextIndex);
                } else {
                    handleClose();
                }
                return;
            }

            // Handle finish status (tour completed normally)
            if (status === STATUS.FINISHED) {
                handleClose();
                return;
            }

            // Handle complete lifecycle on final step
            if (lifecycle === LIFECYCLE.COMPLETE) {
                handleClose();
                return;
            }
        },
        [handleClose, persistStepIndex, steps.length]
    );

    // Graceful unmount - keep mounted during close animation
    if (!isReady || (isOnboardingComplete && !isClosing)) {
        return null;
    }

    const locale = joyrideLocale(t) as Locale;

    // Options for Joyride theming and behavior
    const joyrideOptions: Partial<Options> = {
        arrowColor: 'rgb(var(--n-panel))',
        backgroundColor: 'rgb(var(--n-panel))',
        overlayColor: 'rgba(0, 0, 0, 0.5)',
        primaryColor: 'rgb(var(--n-accent))',
        textColor: 'rgb(var(--n-text-0))',
        width: 400,
        zIndex: 10000,
        scrollOffset: 100,
        hideOverlay: false,
        showProgress: true,
        buttons: ['back', 'primary', 'skip'],
    };

    return (
        <Joyride
            key={tourInstanceKey}
            onEvent={handleEvent}
            continuous
            run={isRunning}
            stepIndex={currentStep}
            steps={steps}
            scrollToFirstStep
            locale={locale}
            tooltipComponent={AccessibleOnboardingTooltip}
            options={joyrideOptions}
            styles={{
                floater: {
                    filter: 'none',
                },
                tooltip: {
                    backgroundColor: 'rgb(var(--n-panel))',
                    borderRadius: '12px',
                    boxShadow: 'var(--n-shadow-panel)',
                },
                tooltipTitle: {
                    fontSize: '18px',
                    fontWeight: 600,
                    marginBottom: '8px',
                },
                tooltipContent: {
                    fontSize: '14px',
                    lineHeight: '1.5',
                },
                buttonPrimary: {
                    backgroundColor: 'rgb(var(--n-accent))',
                    borderRadius: '8px',
                    color: '#fff',
                    fontSize: '14px',
                    fontWeight: 500,
                    minHeight: 44,
                    minWidth: 44,
                    padding: '10px 16px',
                },
                buttonBack: {
                    color: 'rgb(var(--n-muted))',
                    fontSize: '14px',
                    fontWeight: 500,
                    minHeight: 44,
                    minWidth: 44,
                    marginRight: '12px',
                },
                buttonSkip: {
                    color: 'rgb(var(--n-muted))',
                    fontSize: '14px',
                    minHeight: 44,
                    minWidth: 44,
                    padding: '10px 12px',
                },
                buttonClose: {
                    minHeight: 44,
                    minWidth: 44,
                },
            }}
        />
    );
}
