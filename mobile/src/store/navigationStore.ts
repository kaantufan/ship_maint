import { create } from 'zustand';

// Tab-bar badge counts; null hides the badge (unknown or not applicable for the role).
export type TabBadges = Readonly<{ approvals: number | null; notifications: number | null }>;

type NavigationStore = {
  // True while an assigned work item is open full screen; the Work tab hides the tab bar.
  taskMode: boolean;
  setTaskMode: (taskMode: boolean) => void;
  badges: TabBadges;
  setBadges: (badges: TabBadges) => void;
};

export const useNavigationStore = create<NavigationStore>((set) => ({
  taskMode: false,
  setTaskMode: (taskMode) => set((state) => (state.taskMode === taskMode ? state : { taskMode })),
  badges: { approvals: null, notifications: null },
  setBadges: (badges) => set((state) => (
    state.badges.approvals === badges.approvals && state.badges.notifications === badges.notifications
      ? state
      : { badges }
  )),
}));
