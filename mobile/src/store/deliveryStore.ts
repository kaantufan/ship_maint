import { create } from 'zustand';

export type DeliveryChannelState = 'disabled' | 'connecting' | 'ready' | 'needsAction';

type DeliveryStore = {
  push: DeliveryChannelState;
  realtime: DeliveryChannelState;
  lastEventAt: string | null;
  errorCode: string | null;
  setPush: (push: DeliveryChannelState, errorCode?: string | null) => void;
  setRealtime: (realtime: DeliveryChannelState, errorCode?: string | null) => void;
  recordEvent: (receivedAt: string) => void;
  reset: () => void;
};

export const useDeliveryStore = create<DeliveryStore>((set) => ({
  push: 'disabled',
  realtime: 'disabled',
  lastEventAt: null,
  errorCode: null,
  setPush: (push, errorCode = null) => set({ push, errorCode }),
  setRealtime: (realtime, errorCode = null) => set({ realtime, errorCode }),
  recordEvent: (lastEventAt) => set({ lastEventAt, errorCode: null }),
  reset: () => set({ push: 'disabled', realtime: 'disabled', lastEventAt: null, errorCode: null }),
}));
