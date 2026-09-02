import { nativeLogoutIntentFence } from '@/security/logoutIntentFence';

const mockNativeBegin = jest.fn<Promise<unknown>, [unknown?]>();
const mockNativeRead = jest.fn<Promise<unknown>, []>();
const mockNativeClear = jest.fn<Promise<void>, [string]>();

jest.mock('neryth-session-fence', () => ({
  begin: (descriptor?: unknown) => mockNativeBegin(descriptor),
  read: () => mockNativeRead(),
  clear: (nonce: string) => mockNativeClear(nonce),
}));

const receipt = {
  version: 1 as const,
  nonce: '20000000-0000-4000-8000-000000000002',
};

describe('native logout intent fence adapter', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockNativeBegin.mockResolvedValue(receipt);
    mockNativeRead.mockResolvedValue(null);
    mockNativeClear.mockResolvedValue(undefined);
  });

  it('returns a bounded frozen receipt and forwards only its canonical nonce to clear', async () => {
    const committed = await nativeLogoutIntentFence.begin();

    expect(committed).toEqual(receipt);
    expect(Object.isFrozen(committed)).toBe(true);
    await nativeLogoutIntentFence.clear(committed);
    expect(mockNativeClear).toHaveBeenCalledWith(receipt.nonce);
    expect(Object.keys(committed)).toEqual(['version', 'nonce']);
  });

  it('forwards and verifies the exact scope descriptor for a closure intent', async () => {
    const descriptor = {
      purpose: 'LOGOUT_CLOSURE' as const,
      closureId: '90000000-0000-4000-8000-000000000001',
      vaultSlot: '10000000-0000-4000-8000-000000000001',
      companyId: 'company-a',
      principalId: 'principal-a',
    };
    mockNativeBegin.mockResolvedValueOnce({ ...receipt, ...descriptor });

    await expect(nativeLogoutIntentFence.begin(descriptor)).resolves.toMatchObject(descriptor);
    expect(mockNativeBegin).toHaveBeenCalledWith(descriptor);
  });

  it('rejects a native receipt whose closure scope differs from the requested descriptor', async () => {
    const descriptor = {
      purpose: 'LOGOUT_CLOSURE' as const,
      closureId: '90000000-0000-4000-8000-000000000001',
      vaultSlot: '10000000-0000-4000-8000-000000000001',
      companyId: 'company-a',
      principalId: 'principal-a',
    };
    mockNativeBegin.mockResolvedValueOnce({
      ...receipt,
      ...descriptor,
      principalId: 'principal-b',
    });

    await expect(nativeLogoutIntentFence.begin(descriptor))
      .rejects.toThrow('NATIVE_LOGOUT_INTENT_BEGIN_FAILED');
  });

  it.each([
    ['extra fields', { ...receipt, token: 'refresh-private' }],
    ['wrong version', { ...receipt, version: 2 }],
    ['noncanonical nonce', { ...receipt, nonce: 'NOT-A-UUID' }],
  ])('rejects %s from native begin without exposing its payload', async (_label, payload) => {
    mockNativeBegin.mockResolvedValueOnce(payload);

    await expect(nativeLogoutIntentFence.begin()).rejects.toThrow('NATIVE_LOGOUT_INTENT_BEGIN_FAILED');
  });

  it('maps corrupt reads and raw native failures to one safe error', async () => {
    mockNativeRead
      .mockResolvedValueOnce({ ...receipt, rawError: 'PRIVATE_NATIVE_DETAIL' })
      .mockRejectedValueOnce(new Error('PRIVATE_NATIVE_DETAIL'));

    await expect(nativeLogoutIntentFence.read()).rejects.toThrow('NATIVE_LOGOUT_INTENT_READ_FAILED');
    await expect(nativeLogoutIntentFence.read()).rejects.toThrow('NATIVE_LOGOUT_INTENT_READ_FAILED');
  });

  it('does not invoke native clear for a forged receipt', async () => {
    await expect(nativeLogoutIntentFence.clear({ ...receipt, nonce: 'forged' }))
      .rejects.toThrow('NATIVE_LOGOUT_INTENT_INVALID');
    expect(mockNativeClear).not.toHaveBeenCalled();
  });
});
