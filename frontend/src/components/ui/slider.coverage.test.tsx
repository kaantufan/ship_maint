import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Slider } from './slider';

function track(container: HTMLElement) {
    const element = container.querySelector('.relative.h-2') as HTMLDivElement | null;
    if (!element) throw new Error('slider track missing');
    vi.spyOn(element, 'getBoundingClientRect').mockReturnValue({
        x: 0,
        y: 0,
        left: 0,
        top: 0,
        right: 100,
        bottom: 10,
        width: 100,
        height: 10,
        toJSON: () => ({}),
    });
    return element;
}

function handles(container: HTMLElement) {
    return Array.from(container.querySelectorAll('.w-5.h-5')) as HTMLDivElement[];
}

describe('slider primitive', () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('updates an uncontrolled scalar value by track and drag', () => {
        const onChange = vi.fn();
        const { container } = render(
            <Slider
                defaultValue={10}
                min={0}
                max={100}
                step={10}
                label="Load"
                showTooltip
                formatValue={(value) => `${value}%`}
                onChange={onChange}
            />,
        );
        const sliderTrack = track(container);
        fireEvent.click(sliderTrack, { clientX: 56 });
        expect(onChange).toHaveBeenCalledWith(60);

        const handle = handles(container)[0];
        fireEvent.mouseEnter(handle);
        expect(screen.getAllByText('60%')).toHaveLength(2);
        fireEvent.mouseLeave(handle);

        fireEvent.mouseDown(handle);
        fireEvent.mouseMove(document, { clientX: 81 });
        expect(onChange).toHaveBeenLastCalledWith(80);
        fireEvent.mouseUp(document);
        act(() => vi.advanceTimersByTime(200));
    });

    it('updates the nearest range handle and clamps crossing drags', () => {
        const onChange = vi.fn();
        const { container, rerender } = render(
            <Slider
                value={[20, 80]}
                min={0}
                max={100}
                step={5}
                label="Range"
                showTooltip
                onChange={onChange}
            />,
        );
        let sliderTrack = track(container);
        fireEvent.click(sliderTrack, { clientX: 25 });
        expect(onChange).toHaveBeenCalledWith([25, 80]);
        fireEvent.click(sliderTrack, { clientX: 75 });
        expect(onChange).toHaveBeenLastCalledWith([20, 75]);

        let rangeHandles = handles(container);
        fireEvent.mouseDown(rangeHandles[0]);
        fireEvent.mouseMove(document, { clientX: 95 });
        expect(onChange).toHaveBeenLastCalledWith([80, 80]);
        fireEvent.mouseUp(document);

        rerender(
            <Slider
                value={[20, 80]}
                min={0}
                max={100}
                onChange={onChange}
            />,
        );
        sliderTrack = track(container);
        rangeHandles = handles(container);
        fireEvent.mouseDown(rangeHandles[1]);
        fireEvent.mouseMove(document, { clientX: 5 });
        expect(onChange).toHaveBeenLastCalledWith([20, 20]);
        fireEvent.mouseUp(document);
        fireEvent.click(sliderTrack, { clientX: -50 });
        expect(onChange).toHaveBeenLastCalledWith([0, 80]);
        fireEvent.click(sliderTrack, { clientX: 150 });
        expect(onChange).toHaveBeenLastCalledWith([20, 100]);
    });

    it('does nothing when disabled and renders bare defaults', () => {
        const onChange = vi.fn();
        const { container, rerender } = render(
            <Slider disabled value={50} onChange={onChange} />,
        );
        const sliderTrack = track(container);
        fireEvent.click(sliderTrack, { clientX: 75 });
        fireEvent.mouseDown(handles(container)[0]);
        fireEvent.mouseMove(document, { clientX: 20 });
        expect(onChange).not.toHaveBeenCalled();

        rerender(<Slider />);
        expect(handles(container)).toHaveLength(1);
    });
});
