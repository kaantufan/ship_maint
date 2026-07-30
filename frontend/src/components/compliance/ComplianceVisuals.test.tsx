import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const arborist = vi.hoisted(() => ({
    toggles: new Map<string, ReturnType<typeof vi.fn>>(),
}));

vi.mock('react-arborist', () => ({
    Tree: ({
        data,
        children,
    }: {
        data: any[];
        children: (args: { node: any; style: Record<string, unknown> }) => any;
    }) => (
        <div>
            {data.map((item, index) => {
                const toggle = vi.fn();
                arborist.toggles.set(item.id, toggle);
                return (
                    <div key={item.id}>
                        {children({
                            node: {
                                data: item,
                                isSelected: index === 0,
                                isOpen: index % 2 === 0,
                                level: index % 3,
                                toggle,
                            },
                            style: { top: index * 40 },
                        })}
                    </div>
                );
            })}
        </div>
    ),
}));

import {
    ComplianceBadge,
    ComplianceProgressBar,
} from './ComplianceProgressBar';
import {
    ComplianceTree,
    type ComplianceNode,
} from './ComplianceTree';

function check(
    id: string,
    status: 'compliant' | 'non_compliant' | 'partially_compliant' | 'not_assessed' | 'not_applicable',
) {
    return {
        id,
        requirement: `Requirement ${id}`,
        status,
        assessedDate: null,
        assessedBy: null,
        notes: null,
        priority: 'MEDIUM',
    };
}

function node(
    id: string,
    checks: ReturnType<typeof check>[] = [],
    children: ComplianceNode[] = [],
): ComplianceNode {
    return {
        id,
        sectionNo: id,
        title: `Section ${id}`,
        description: null,
        checks,
        children,
        _count: { checks: checks.length, children: children.length },
    };
}

describe('compliance tree', () => {
    it('renders its empty state', () => {
        render(<ComplianceTree data={[]} facilityId="facility-1" />);
        expect(screen.getByText('No sections available')).toBeTruthy();
    });

    it('aggregates every status, renders open checks, and delegates interactions', () => {
        const onCheckClick = vi.fn();
        const data = [
            node('all-checks', [
                check('c', 'compliant'),
                check('nc', 'non_compliant'),
                check('pc', 'partially_compliant'),
                check('na', 'not_assessed'),
                check('napp', 'not_applicable'),
            ]),
            node('partial', [check('partial-only', 'partially_compliant')]),
            node('not-assessed', [check('na-only', 'not_assessed')]),
            node('compliant', [check('c-only', 'compliant')]),
            node('not-applicable', [check('napp-only', 'not_applicable')]),
            node('child-non-compliant', [], [
                node('child', [check('child-check', 'non_compliant')]),
            ]),
            node('child-partial', [], [
                node('child-p', [check('child-p-check', 'partially_compliant')]),
            ]),
            node('child-not-assessed', [], [
                node('child-na', [check('child-na-check', 'not_assessed')]),
            ]),
            node('child-compliant', [], [
                node('child-c', [check('child-c-check', 'compliant')]),
            ]),
            node('empty'),
        ];

        render(
            <ComplianceTree
                data={data}
                facilityId="facility-1"
                selectedCheckId="c"
                onCheckClick={onCheckClick}
            />,
        );
        expect(screen.getByText('Requirement c')).toBeTruthy();
        expect(screen.getByText('Compliant')).toBeTruthy();
        expect(screen.getByText('Non-Compliant')).toBeTruthy();
        expect(screen.getByText('Partial')).toBeTruthy();
        expect(screen.getAllByText('Not Assessed').length).toBeGreaterThan(0);
        expect(screen.getAllByText('N/A').length).toBeGreaterThan(0);

        fireEvent.click(screen.getByText('Section all-checks'));
        expect(arborist.toggles.get('all-checks')).toHaveBeenCalledTimes(1);
        const sectionButton = screen.getByText('Section all-checks')
            .closest('.group')
            ?.querySelector('button') as HTMLButtonElement;
        fireEvent.click(sectionButton);
        expect(arborist.toggles.get('all-checks')).toHaveBeenCalledTimes(2);

        fireEvent.click(screen.getByText('Requirement c'));
        expect(onCheckClick).toHaveBeenCalledWith(
            expect.objectContaining({ id: 'c' }),
            'all-checks',
        );
    });

    it('allows an omitted check callback', () => {
        render(
            <ComplianceTree
                data={[node('one', [check('one-check', 'compliant')])]}
                facilityId="facility-1"
            />,
        );
        fireEvent.click(screen.getByText('Requirement one-check'));
    });
});

describe('compliance progress visuals', () => {
    it.each([
        [95, 'right', 'sm'],
        [70, 'left', 'md'],
        [50, 'inside', 'lg'],
        [20, 'right', 'md'],
        [150, 'left', 'sm'],
        [-10, 'inside', 'lg'],
    ] as const)('renders %s percent at %s in %s', (percentage, labelPosition, size) => {
        const { container } = render(
            <ComplianceProgressBar
                percentage={percentage}
                labelPosition={labelPosition}
                size={size}
            />,
        );
        expect(screen.getByText(`${percentage}%`)).toBeTruthy();
        const widths = Array.from(container.querySelectorAll('[style]'))
            .map((element) => (element as HTMLElement).style.width);
        expect(widths.some((width) => width === `${Math.max(0, Math.min(100, percentage))}%`)).toBe(true);
    });

    it('can hide its label', () => {
        render(<ComplianceProgressBar percentage={30} showLabel={false} />);
        expect(screen.queryByText('30%')).toBeNull();
    });

    it.each([
        [90, 'Compliant', 'sm'],
        [70, 'Partial', 'md'],
        [50, 'At Risk', 'lg'],
        [10, 'Critical', 'md'],
    ] as const)('maps %s to %s badge', (percentage, label, size) => {
        render(<ComplianceBadge percentage={percentage} size={size} />);
        expect(screen.getByText(label)).toBeTruthy();
        expect(screen.getByText(`(${percentage}%)`)).toBeTruthy();
    });
});
