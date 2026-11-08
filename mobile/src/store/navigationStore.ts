import { create } from 'zustand';

// Tab-bar badge counts; null hides the badge (unknown or not applicable for the role).
export type TabBadges = Readonly<{ approvals: number | null; notifications: number | null }>;

type NavigationStore = {
  // True while an assigned work item is open full screen; the Work tab hides the tab bar.
  taskMode: boolean;
  setTaskMode: (taskMode: boolean) => void;
  // True while any assigned work item is open (overview, task or receipt): its frame owns the
  // screen height so the primary action stays pinned above the tab bar.
  workOpen: boolean;
  setWorkOpen: (workOpen: boolean) => void;
  badges: TabBadges;
  setBadges: (badges: TabBadges) => void;
};

export const useNavigationStore = create<NavigationStore>((set) => ({
  taskMode: false,
  setTaskMode: (taskMode) => set((state) => (state.taskMode === taskMode ? state : { taskMode })),
  workOpen: false,
  setWorkOpen: (workOpen) => set((state) => (state.workOpen === workOpen ? state : { workOpen })),
  badges: { approvals: null, notifications: null },
  setBadges: (badges) => set((state) => (
    state.badges.approvals === badges.approvals && state.badges.notifications === badges.notifications
      ? state
      : { badges }
  )),
}));
