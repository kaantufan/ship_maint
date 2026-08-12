import { beforeEach, describe, expect, it, jest } from '@jest/globals';

import { SOCKET_EVENTS, socketService } from './socket';

const mockEmit = jest.fn<(...args: unknown[]) => void>();

describe('mobile realtime event contract', () => {
  beforeEach(() => {
    mockEmit.mockReset();
    (socketService as unknown as { socket: unknown }).socket = {
      connected: true,
      emit: mockEmit,
    };
  });

  it('matches the scoped server join, leave and typing event names', () => {
    expect(SOCKET_EVENTS).toEqual({
      joinWorkOrder: 'join:workorder',
      leaveWorkOrder: 'leave:workorder',
      sendTyping: 'comment:typing',
      receiveTyping: 'user:typing',
    });
  });

  it('uses the scoped server contract for room membership', () => {
    socketService.joinWorkOrder('11111111-1111-4111-8111-111111111111');
    socketService.leaveWorkOrder('11111111-1111-4111-8111-111111111111');

    expect(mockEmit).toHaveBeenNthCalledWith(
      1,
      'join:workorder',
      '11111111-1111-4111-8111-111111111111',
    );
    expect(mockEmit).toHaveBeenNthCalledWith(
      2,
      'leave:workorder',
      '11111111-1111-4111-8111-111111111111',
    );
  });
});
