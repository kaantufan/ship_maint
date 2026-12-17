import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { Tabs, TabsList, TabsTrigger } from './tabs';

function Example() {
    return (
        <Tabs defaultValue="a">
            <TabsList>
                <TabsTrigger value="a">Alpha</TabsTrigger>
                <TabsTrigger value="b">Beta</TabsTrigger>
            </TabsList>
        </Tabs>
    );
}

describe('Tabs selection pill', () => {
    it('keeps exactly one pill and moves it with the selection', () => {
        render(<Example />);
        const alpha = screen.getByRole('tab', { name: 'Alpha' });
        const beta = screen.getByRole('tab', { name: 'Beta' });
        expect(alpha).toHaveAttribute('aria-selected', 'true');
        expect(alpha.querySelector('[aria-hidden="true"]')).not.toBeNull();
        expect(beta.querySelector('[aria-hidden="true"]')).toBeNull();

        fireEvent.click(beta);
        expect(beta).toHaveAttribute('aria-selected', 'true');
        expect(beta.querySelector('[aria-hidden="true"]')).not.toBeNull();
        expect(alpha.querySelector('[aria-hidden="true"]')).toBeNull();
    });
});
