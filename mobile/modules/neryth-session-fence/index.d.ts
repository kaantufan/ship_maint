export type NativeLogoutIntent = {
  version: 1;
  nonce: string;
};

export function begin(): Promise<NativeLogoutIntent>;
export function read(): Promise<NativeLogoutIntent | null>;
export function clear(nonce: string): Promise<void>;
