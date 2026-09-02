export type NativeLogoutIntent = {
  version: 1;
  nonce: string;
  purpose?: 'LOGOUT_CLOSURE';
  closureId?: string;
  vaultSlot?: string;
  companyId?: string;
  principalId?: string;
};

export type NativeLogoutIntentDescriptor = {
  purpose: 'LOGOUT_CLOSURE';
  closureId: string;
  vaultSlot: string;
  companyId: string;
  principalId: string;
};

export function begin(descriptor?: NativeLogoutIntentDescriptor): Promise<NativeLogoutIntent>;
export function read(): Promise<NativeLogoutIntent | null>;
export function clear(nonce: string): Promise<void>;
