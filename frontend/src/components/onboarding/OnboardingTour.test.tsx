import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { Props as JoyrideProps } from 'react-joyride';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
    isReady: true,
    isOnboardingComplete: false,
    persistStepIndex: vi.fn(),
    completeOnboarding: vi.fn(() => true),
    props: null as JoyrideProps | null,
}));

vi.mock('react-joyride', async () => {
    const React = await import('react');
    return {
        Joyride: (props: JoyrideProps) => {
            const [dismissed, setDismissed] = React.useState(false);
            state.props = props;
            if (dismissed) return null;
            return (
                <output data-testid="joyride" data-run={String(props.run)} data-step={String(props.stepIndex)}>
                    <button
                        data-testid="joyride-skip"
                        onClick={() => {
                            setDismissed(true);
                            props.onEvent({ action: 'skip', status: 'skipped' });
                        }}
                    />
                </output>
            );
        },
    };
});
vi.mock('../../hooks/useOnboarding', () => ({
    useOnboarding: () => ({
        isReady: state.isReady,
        isOnboardingComplete: state.isOnboardingComplete,
        setStepIndex: state.persistStepIndex,
        completeOnboarding: state.completeOnboarding,
    }),
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

import OnboardingTour from './OnboardingTour';

function renderTour(path = '/') {
    return render(
        <MemoryRouter
            initialEntries={[path]}
        >
            <OnboardingTour />
        </MemoryRouter>,
    );
}

describe('OnboardingTour lifecycle', () => {
    beforeEach(() => {
        vi.useRealTimers();
        vi.clearAllMocks();
        state.isReady = true;
        state.isOnboardingComplete = false;
        state.props = null;
        state.completeOnboarding.mockImplementation(() => true);
    });

    it('waits for onboarding hydration and hides completed tours', () => {
        state.isReady = false;
        renderTour();
        expect(screen.queryByTestId('joyride')).not.toBeInTheDocument();

        state.isReady = true;
        state.isOnboardingComplete = true;
        renderTour();
        expect(screen.queryByTestId('joyride')).not.toBeInTheDocument();
    });

    it('auto-runs only on the dashboard and exposes translated controlled steps', () => {
        vi.useFakeTimers();
        const view = renderTour('/');

        expect(screen.getByTestId('joyride')).toHaveAttribute('data-run', 'false');
        expect(state.props.steps).toHaveLength(5);
        expect(state.props.locale.next).toBe('onboarding.buttons.next');
        expect(state.props.options.buttons).toEqual(['back', 'primary', 'skip']);
        expect(state.props.options.buttons).not.toContain('close');
        expect(typeof state.props.tooltipComponent).toBe('function');

        act(() => vi.advanceTimersByTime(500));
        expect(screen.getByTestId('joyride')).toHaveAttribute('data-run', 'true');

        act(() => state.props.onEvent({ type: 'tooltip', index: 2 }));
        expect(state.persistStepIndex).toHaveBeenCalledWith(2);

        view.unmount();
        renderTour('/work-orders');
        act(() => vi.advanceTimersByTime(500));
        expect(screen.getByTestId('joyride')).toHaveAttribute('data-run', 'false');
    });

    it('advances, skips missing targets, and completes after a graceful close', () => {
        vi.useFakeTimers();
        const onComplete = vi.fn();
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        render(
            <MemoryRouter
                initialEntries={['/']}
            >
                <OnboardingTour run onComplete={onComplete} />
            </MemoryRouter>,
        );

        act(() => {
            state.props.onEvent({ type: 'step:after', index: 0 });
            state.props.onEvent({ type: 'error:target_not_found', index: 3 });
        });
        expect(state.persistStepIndex).toHaveBeenCalledWith(1);
        expect(state.persistStepIndex).toHaveBeenCalledWith(4);
        expect(warn).toHaveBeenCalledWith('Onboarding: Target not found for step 3, skipping...');

        act(() => state.props.onEvent({ action: 'skip', status: 'skipped' }));
        expect(state.completeOnboarding).toHaveBeenCalledTimes(1);
        expect(onComplete).not.toHaveBeenCalled();
        act(() => vi.advanceTimersByTime(300));
        expect(state.completeOnboarding).toHaveBeenCalledTimes(1);
        expect(onComplete).toHaveBeenCalledTimes(1);
    });

    it('handles stop and finished lifecycle events without persisting a stale step', () => {
        vi.useFakeTimers();
        render(
            <MemoryRouter
                initialEntries={['/']}
            >
                <OnboardingTour run />
            </MemoryRouter>,
        );

        act(() => state.props.onEvent({ action: 'stop' }));
        expect(screen.getByTestId('joyride')).toHaveAttribute('data-run', 'false');
        act(() => state.props.onEvent({ status: 'finished' }));
        expect(state.completeOnboarding).toHaveBeenCalledTimes(1);
        act(() => vi.advanceTimersByTime(300));
        expect(state.completeOnboarding).toHaveBeenCalledTimes(1);
    });

    it('does not visually close when principal-scoped completion cannot persist', () => {
        state.completeOnboarding.mockImplementationOnce(() => false);
        render(
            <MemoryRouter initialEntries={['/']}>
                <OnboardingTour run />
            </MemoryRouter>,
        );

        fireEvent.click(screen.getByTestId('joyride-skip'));

        expect(state.completeOnboarding).toHaveBeenCalledTimes(1);
        expect(screen.getByTestId('joyride')).toHaveAttribute('data-run', 'true');
    });

    it('isolates a centered modal step from the app background and restores it before targeted steps', () => {
        const root = document.createElement('div');
        root.id = 'root';
        document.body.appendChild(root);
        const view = render(
            <MemoryRouter initialEntries={['/']}>
                <OnboardingTour run />
            </MemoryRouter>,
            { container: root },
        );

        expect(root).toHaveAttribute('inert');
        expect(root).toHaveAttribute('aria-hidden', 'true');
        expect(root.style.visibility).toBe('hidden');

        act(() => state.props.onEvent({ type: 'step:after', index: 0 }));
        expect(root).toHaveAttribute('inert');
        expect(root).toHaveAttribute('aria-hidden', 'true');
        expect(root.style.visibility).toBe('');

        view.unmount();
        expect(root).not.toHaveAttribute('inert');
        expect(root).not.toHaveAttribute('aria-hidden');
        expect(root.style.visibility).toBe('');
        root.remove();
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });
});
