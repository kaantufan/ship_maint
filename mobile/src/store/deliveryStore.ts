import { create } from 'zustand';

export type DeliveryChannelState = 'disabled' | 'connecting' | 'ready' | 'needsAction';
export type DeliveryNoticeCode =
  | 'MOBILE_DEEP_LINK_INVALID'
  | 'MOBILE_DEEP_LINK_OFFLINE'
  | 'MOBILE_DEEP_LINK_DENIED'
  | 'MOBILE_DELIVERY_UNAVAILABLE';

export type DeliveryNoticeState = Readonly<{
  id: number;
  code: DeliveryNoticeCode;
}>;

type DeliveryStore = {
  push: DeliveryChannelState;
  realtime: DeliveryChannelState;
  lastEventAt: string | null;
  errorCode: string | null;
  // Push-only error (errorCode is shared with realtime and gets cleared by it).
  pushErrorCode: string | null;
  // True once the OS permission has been read, so the "notifications are off" banner never flashes at startup.
  pushChecked: boolean;
  notice: DeliveryNoticeState | null;
  setPush: (push: DeliveryChannelState, errorCode?: string | null) => void;
  setRealtime: (realtime: DeliveryChannelState, errorCode?: string | null) => void;
  markPushChecked: () => void;
  recordEvent: (receivedAt: string) => void;
  showNotice: (code: DeliveryNoticeCode) => void;
  dismissNotice: (id: number) => void;
  reset: () => void;
};

let nextNoticeId = 1;

export const useDeliveryStore = create<DeliveryStore>((set) => ({
  push: 'disabled',
  realtime: 'disabled',
  lastEventAt: null,
  errorCode: null,
  pushErrorCode: null,
  pushChecked: false,
  notice: null,
  setPush: (push, errorCode = null) => set({ push, errorCode, pushErrorCode: errorCode }),
  markPushChecked: () => set({ pushChecked: true }),
  setRealtime: (realtime, errorCode = null) => set({ realtime, errorCode }),
  recordEvent: (lastEventAt) => set({ lastEventAt, errorCode: null }),
  showNotice: (code) => set((state) => state.notice?.code === code
    ? state
    : { notice: { id: nextNoticeId++, code } }),
  dismissNotice: (id) => set((state) => state.notice?.id === id ? { notice: null } : state),
  reset: () => set({
    push: 'disabled', realtime: 'disabled', lastEventAt: null, errorCode: null, pushErrorCode: null, pushChecked: false, notice: null,
  }),
}));
