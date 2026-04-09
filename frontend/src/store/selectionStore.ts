import { create } from 'zustand';

interface SelectionState {
    selectedIds: string[];
    isSelectionMode: boolean;

    // Actions
    toggleSelection: (id: string) => void;
    selectAll: (ids: string[]) => void;
    clearSelection: () => void;
    setSelectionMode: (active: boolean) => void;
    isSelected: (id: string) => boolean;
    hasSelection: () => boolean;
}

export const useSelectionStore = create<SelectionState>((set, get) => ({
    selectedIds: [],
    isSelectionMode: false,

    toggleSelection: (id: string) => {
        const { selectedIds } = get();
        if (selectedIds.includes(id)) {
            set({ selectedIds: selectedIds.filter(i => i !== id) });
        } else {
            set({ selectedIds: [...selectedIds, id] });
        }
    },

    selectAll: (ids: string[]) => set({ selectedIds: ids }),

    clearSelection: () => set({ selectedIds: [] }),

    setSelectionMode: (active: boolean) => {
        set({ isSelectionMode: active, selectedIds: [] });
    },

    isSelected: (id: string) => get().selectedIds.includes(id),

    hasSelection: () => get().selectedIds.length > 0,
}));
