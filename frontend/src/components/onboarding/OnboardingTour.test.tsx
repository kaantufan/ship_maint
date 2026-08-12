import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { Props as JoyrideProps, TooltipRenderProps } from 'react-joyride';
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
            const Tooltip = props.tooltipComponent;
            const tooltipRenderProps = {
                backProps: { 'aria-label': 'Back', 'data-action': 'back', onClick: vi.fn(), role: 'button', title: 'Back' },
                closeProps: { 'aria-label': 'Close', 'data-action': 'close', onClick: vi.fn(), role: 'button', title: 'Close' },
                continuous: true,
                controls: {},
                index: 1,
                isLastStep: false,
                primaryProps: { 'aria-label': 'Next', 'data-action': 'primary', onClick: vi.fn(), role: 'button', title: 'Next' },
                size: 5,
                skipProps: { 'aria-label': 'Skip', 'data-action': 'skip', onClick: vi.fn(), role: 'button', title: 'Skip' },
                step: { content: 'Accessible content', placement: 'center', target: 'body', title: 'Accessible title' },
                tooltipProps: { 'aria-modal': true, role: 'dialog' },
            } as unknown as TooltipRenderProps;
            return (
                <>
                    <output data-testid="joyride" data-run={String(props.run)} data-step={String(props.stepIndex)}>
                        <button
                            data-testid="joyride-skip"
                            onClick={() => {
                                setDismissed(true);
                                props.onEvent?.({ action: 'skip', status: 'skipped' } as never, {} as never);
                            }}
                        />
                    </output>
                    {Tooltip && <Tooltip {...tooltipRenderProps} />}
                </>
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

function joyrideProps(): JoyrideProps {
    if (!state.props) throw new Error('Joyride props were not captured.');
    return state.props;
}

function emitEvent(event: Record<string, unknown>): void {
    joyrideProps().onEvent?.(event as never, {} as never);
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
        const props = joyrideProps();
        expect(props.steps).toHaveLength(5);
        expect(props.locale?.next).toBe('onboarding.buttons.next');
        expect(props.options?.buttons).toEqual(['back', 'primary', 'skip']);
        expect(props.options?.buttons).not.toContain('close');
        expect(typeof props.tooltipComponent).toBe('function');
        expect(screen.getByRole('dialog', { name: 'Accessible title' })).toHaveAttribute('aria-describedby', 'neryth-onboarding-content');
        expect(screen.getByRole('button', { name: 'Skip' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Back' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Next' })).toBeInTheDocument();

        act(() => vi.advanceTimersByTime(500));
        expect(screen.getByTestId('joyride')).toHaveAttribute('data-run', 'true');

        act(() => emitEvent({ type: 'tooltip', index: 2 }));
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
            emitEvent({ type: 'step:after', index: 0 });
            emitEvent({ type: 'error:target_not_found', index: 3 });
        });
        expect(state.persistStepIndex).toHaveBeenCalledWith(1);
        expect(state.persistStepIndex).toHaveBeenCalledWith(4);
        expect(warn).toHaveBeenCalledWith('Onboarding: Target not found for step 3, skipping...');

        act(() => emitEvent({ action: 'skip', status: 'skipped' }));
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

        act(() => emitEvent({ action: 'stop' }));
        expect(screen.getByTestId('joyride')).toHaveAttribute('data-run', 'false');
        act(() => emitEvent({ status: 'finished' }));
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

        act(() => emitEvent({ type: 'step:after', index: 0 }));
        expect(root).toHaveAttribute('inert');
        expect(root).toHaveAttribute('aria-hidden', 'true');
        expect(root.style.visibility).toBe('');

        view.unmount();
        expect(root).not.toHaveAttribute('inert');
        expect(root).not.toHaveAttribute('aria-hidden');
        expect(root.style.visibility).toBe('');
        root.remove();
    });

    it('restores a pre-existing app-shell aria-hidden value after the tour stops', () => {
        const root = document.createElement('div');
        root.id = 'root';
        root.setAttribute('aria-hidden', 'legacy');
        document.body.appendChild(root);
        const view = render(
            <MemoryRouter initialEntries={['/']}>
                <OnboardingTour run />
            </MemoryRouter>,
            { container: root },
        );

        expect(root).toHaveAttribute('aria-hidden', 'true');
        view.unmount();
        expect(root).toHaveAttribute('aria-hidden', 'legacy');
        root.remove();
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });
});
