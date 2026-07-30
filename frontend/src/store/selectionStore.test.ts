import { beforeEach, describe, expect, it } from 'vitest';
import { useSelectionStore } from './selectionStore';

describe('selectionStore', () => {
    beforeEach(() => {
        useSelectionStore.setState({
            selectedIds: [],
            isSelectionMode: false,
        });
    });

    it('toggles IDs without duplicates and reports selection state', () => {
        const store = useSelectionStore.getState();
        expect(store.hasSelection()).toBe(false);
        expect(store.isSelected('item-1')).toBe(false);

        store.toggleSelection('item-1');
        expect(useSelectionStore.getState().selectedIds).toEqual(['item-1']);
        expect(useSelectionStore.getState().isSelected('item-1')).toBe(true);
        expect(useSelectionStore.getState().hasSelection()).toBe(true);

        useSelectionStore.getState().toggleSelection('item-2');
        expect(useSelectionStore.getState().selectedIds).toEqual(['item-1', 'item-2']);
        useSelectionStore.getState().toggleSelection('item-1');
        expect(useSelectionStore.getState().selectedIds).toEqual(['item-2']);
    });

    it('selects and clears complete result sets', () => {
        useSelectionStore.getState().selectAll(['item-1', 'item-2']);
        expect(useSelectionStore.getState().selectedIds).toEqual(['item-1', 'item-2']);

        useSelectionStore.getState().clearSelection();
        expect(useSelectionStore.getState().selectedIds).toEqual([]);
    });

    it('clears stale IDs whenever selection mode changes', () => {
        useSelectionStore.getState().selectAll(['stale-item']);
        useSelectionStore.getState().setSelectionMode(true);
        expect(useSelectionStore.getState()).toMatchObject({
            isSelectionMode: true,
            selectedIds: [],
        });

        useSelectionStore.getState().selectAll(['another-item']);
        useSelectionStore.getState().setSelectionMode(false);
        expect(useSelectionStore.getState()).toMatchObject({
            isSelectionMode: false,
            selectedIds: [],
        });
    });
});
