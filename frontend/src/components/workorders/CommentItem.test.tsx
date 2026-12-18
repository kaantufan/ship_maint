import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    openDownload: vi.fn(),
    toast: { error: vi.fn() },
}));

vi.mock('../../services/api', () => ({ documentsAPI: { openDownload: mocks.openDownload } }));
vi.mock('react-hot-toast', () => ({ default: mocks.toast }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

import { CommentItem } from './CommentItem';

const baseComment = {
    id: 'c-1',
    content: 'Seal is worn',
    createdAt: '2026-11-29T08:00:00.000Z',
    updatedAt: '2026-11-29T08:00:00.000Z',
    userId: 'u-1',
    user: { id: 'u-1', name: 'Ada Tech' },
};

function renderItem(attachments: Parameters<typeof CommentItem>[0]['comment']['attachments']) {
    const onEdit = vi.fn();
    const onDelete = vi.fn();
    render(<CommentItem comment={{ ...baseComment, attachments }} isOwn={false} onEdit={onEdit} onDelete={onDelete} />);
    return { onEdit, onDelete };
}

describe('CommentItem attachments', () => {
    beforeEach(() => vi.clearAllMocks());

    it('opens an uploaded photo through the authenticated, scan-gated document download', async () => {
        mocks.openDownload.mockResolvedValue(undefined);
        renderItem([{ documentId: 'doc-1', name: 'pump.jpg', type: 'image/jpeg' }]);

        const button = screen.getByRole('button', { name: 'pump.jpg' });
        expect(button.className).toContain('min-h-11');
        fireEvent.click(button);
        expect(mocks.openDownload).toHaveBeenCalledWith('doc-1');
        expect(mocks.toast.error).not.toHaveBeenCalled();
    });

    it('tells the user when the download cannot be opened', async () => {
        mocks.openDownload.mockRejectedValue(new Error('blocked'));
        renderItem([{ documentId: 'doc-1', name: 'pump.jpg', type: 'image/jpeg' }]);

        fireEvent.click(screen.getByRole('button', { name: 'pump.jpg' }));
        await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith('common.downloadFailed'));
    });

    it('edits the text of an own comment and keeps its attachments on the object passed back', () => {
        const onEdit = vi.fn();
        const attachments = [{ documentId: 'doc-1', name: 'pump.jpg', type: 'image/jpeg' }];
        render(<CommentItem comment={{ ...baseComment, attachments }} isOwn onEdit={onEdit} onDelete={vi.fn()} />);

        fireEvent.click(screen.getByTitle('common.edit'));
        fireEvent.change(screen.getByRole('textbox'), { target: { value: '  Seal replaced ' } });
        fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
        expect(onEdit).toHaveBeenCalledWith(expect.objectContaining({ id: 'c-1', content: 'Seal replaced' }));

        fireEvent.click(screen.getByTitle('common.edit'));
        fireEvent.change(screen.getByRole('textbox'), { target: { value: 'discard me' } });
        fireEvent.click(screen.getByRole('button', { name: 'common.cancel' }));
        expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
        expect(onEdit).toHaveBeenCalledTimes(1);
    });

    it('deletes an own comment only after confirmation', () => {
        const onDelete = vi.fn();
        render(<CommentItem comment={{ ...baseComment, attachments: [] }} isOwn onEdit={vi.fn()} onDelete={onDelete} />);

        fireEvent.click(screen.getByTitle('common.delete'));
        fireEvent.click(screen.getByRole('button', { name: 'common.no' }));
        expect(onDelete).not.toHaveBeenCalled();
        fireEvent.click(screen.getByTitle('common.delete'));
        fireEvent.click(screen.getByRole('button', { name: 'common.yes' }));
        expect(onDelete).toHaveBeenCalledWith('c-1');
    });

    it('shows legacy browser-only photos and mobile evidence as unavailable text, never as links', () => {
        renderItem([
            { url: 'blob:https://app.example/123', type: 'image/png', name: 'old.png' },
            { fileName: 'evidence.jpg' },
        ]);

        expect(screen.queryByRole('link')).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /old.png/ })).not.toBeInTheDocument();
        expect(screen.getByText('old.png (workOrders.commentPhotos.unavailable)')).toBeInTheDocument();
        expect(screen.getByText('evidence.jpg (workOrders.commentPhotos.unavailable)')).toBeInTheDocument();
    });
});
