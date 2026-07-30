import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
    DropdownMenu,
    DropdownMenuCheckboxItem,
    DropdownMenuContent,
    DropdownMenuGroup,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuSeparator,
    DropdownMenuSub,
    DropdownMenuSubContent,
    DropdownMenuSubTrigger,
    DropdownMenuTrigger,
} from './dropdown-menu';
import { Popover, PopoverContent, PopoverTrigger } from './popover';

describe('DropdownMenu', () => {
    it('opens native trigger, navigates by keyboard and executes item callbacks', () => {
        const onTrigger = vi.fn();
        const onSelect = vi.fn();
        const onClick = vi.fn();
        render(
            <DropdownMenu className="menu-root">
                <DropdownMenuTrigger onClick={onTrigger}>menu-trigger</DropdownMenuTrigger>
                <DropdownMenuContent align="start" sideOffset={8}>
                    <DropdownMenuLabel inset>menu-label</DropdownMenuLabel>
                    <DropdownMenuGroup>
                        <DropdownMenuItem inset onSelect={onSelect} onClick={onClick}>
                            first-item
                        </DropdownMenuItem>
                        <DropdownMenuItem>second-item</DropdownMenuItem>
                    </DropdownMenuGroup>
                    <DropdownMenuSeparator />
                </DropdownMenuContent>
            </DropdownMenu>,
        );
        fireEvent.click(screen.getByText('menu-trigger'));
        expect(onTrigger).toHaveBeenCalled();
        expect(screen.getByRole('menu')).toHaveStyle({ marginTop: '8px' });
        fireEvent.keyDown(document, { key: 'ArrowDown' });
        expect(screen.getByText('first-item')).toHaveFocus();
        fireEvent.keyDown(document, { key: 'ArrowDown' });
        expect(screen.getByText('second-item')).toHaveFocus();
        fireEvent.keyDown(document, { key: 'ArrowUp' });
        expect(screen.getByText('first-item')).toHaveFocus();
        fireEvent.click(screen.getByText('first-item'));
        expect(onSelect).toHaveBeenCalled();
        expect(onClick).toHaveBeenCalled();
        expect(screen.queryByRole('menu')).toBeNull();
    });

    it('supports asChild trigger, checkbox states, all alignments, outside and escape close', () => {
        const onCheckedChange = vi.fn();
        const { rerender } = render(
            <DropdownMenu>
                <DropdownMenuTrigger asChild>
                    <button type="button">child-trigger</button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                    <DropdownMenuCheckboxItem checked onCheckedChange={onCheckedChange}>
                        checked-item
                    </DropdownMenuCheckboxItem>
                </DropdownMenuContent>
            </DropdownMenu>,
        );
        fireEvent.click(screen.getByText('child-trigger'));
        expect(document.querySelector('.right-0')).toBeTruthy();
        fireEvent.click(screen.getByText('checked-item'));
        expect(onCheckedChange).toHaveBeenCalledWith(false);

        rerender(
            <DropdownMenu>
                <DropdownMenuTrigger>center-trigger</DropdownMenuTrigger>
                <DropdownMenuContent align="center">
                    <DropdownMenuCheckboxItem checked={false} onCheckedChange={onCheckedChange}>
                        unchecked-item
                    </DropdownMenuCheckboxItem>
                </DropdownMenuContent>
            </DropdownMenu>,
        );
        fireEvent.click(screen.getByText('center-trigger'));
        fireEvent.keyDown(document, { key: 'Escape' });
        expect(screen.queryByRole('menu')).toBeNull();
        fireEvent.click(screen.getByText('center-trigger'));
        fireEvent.mouseDown(document.body);
        expect(screen.queryByRole('menu')).toBeNull();
    });

    it('opens and closes nested submenu content', () => {
        render(
            <DropdownMenuSub>
                <DropdownMenuSubTrigger>sub-trigger</DropdownMenuSubTrigger>
                <DropdownMenuSubContent>sub-content</DropdownMenuSubContent>
            </DropdownMenuSub>,
        );
        expect(screen.queryByText('sub-content')).toBeNull();
        fireEvent.mouseEnter(screen.getByText('sub-trigger'));
        expect(screen.getByText('sub-content')).toBeTruthy();
        fireEvent.mouseLeave(screen.getByText('sub-content'));
        expect(screen.queryByText('sub-content')).toBeNull();
    });

    it('fails fast when context-bound components are used outside their owner', () => {
        expect(() => render(<DropdownMenuTrigger>bad</DropdownMenuTrigger>)).toThrow(
            'DropdownMenuTrigger must be used within DropdownMenu',
        );
        expect(() => render(<DropdownMenuContent>bad</DropdownMenuContent>)).toThrow(
            'DropdownMenuContent must be used within DropdownMenu',
        );
        expect(() => render(<DropdownMenuItem>bad</DropdownMenuItem>)).toThrow(
            'DropdownMenuItem must be used within DropdownMenu',
        );
        expect(() => render(<DropdownMenuSubTrigger>bad</DropdownMenuSubTrigger>)).toThrow(
            'DropdownMenuSubTrigger must be used within DropdownMenuSub',
        );
        expect(() => render(<DropdownMenuSubContent>bad</DropdownMenuSubContent>)).toThrow(
            'DropdownMenuSubContent must be used within DropdownMenuSub',
        );
    });
});

describe('Popover', () => {
    it.each([
        ['top', 'start'],
        ['right', 'center'],
        ['bottom', 'end'],
        ['left', 'start'],
    ] as const)('opens uncontrolled on %s/%s and closes outside', (side, align) => {
        render(
            <Popover
                side={side}
                align={align}
                content={<PopoverContent>popover-content</PopoverContent>}
            >
                <button type="button">popover-trigger</button>
            </Popover>,
        );
        fireEvent.click(screen.getByText('popover-trigger'));
        expect(screen.getByText('popover-content')).toBeTruthy();
        fireEvent.mouseDown(document.body);
        expect(screen.queryByText('popover-content')).toBeNull();
    });

    it('honors controlled state and forwards open changes without mutating itself', () => {
        const onOpenChange = vi.fn();
        const { rerender } = render(
            <Popover
                open
                onOpenChange={onOpenChange}
                content="controlled-content"
                triggerClassName="trigger-class"
                className="content-class"
            >
                controlled-trigger
            </Popover>,
        );
        expect(screen.getByText('controlled-content')).toBeTruthy();
        fireEvent.click(screen.getByText('controlled-trigger'));
        expect(onOpenChange).toHaveBeenCalledWith(false);
        expect(screen.getByText('controlled-content')).toBeTruthy();

        rerender(
            <Popover open={false} onOpenChange={onOpenChange} content="hidden">
                controlled-trigger
            </Popover>,
        );
        expect(screen.queryByText('hidden')).toBeNull();
    });

    it('returns valid child triggers directly and wraps ordinary content', () => {
        const { rerender } = render(
            <PopoverTrigger asChild><button type="button">child</button></PopoverTrigger>,
        );
        expect(screen.getByRole('button', { name: 'child' })).toBeTruthy();
        rerender(<PopoverTrigger>plain trigger</PopoverTrigger>);
        expect(screen.getByText('plain trigger')).toBeTruthy();
    });
});
