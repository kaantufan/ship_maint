import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { usePageClamp } from './usePageClamp';

describe('usePageClamp', () => {
  it('moves to the last existing page when the total shrinks', () => {
    const setPage = vi.fn();
    renderHook(() => usePageClamp(5, setPage, 45, 20));
    expect(setPage).toHaveBeenCalledWith(3);
  });

  it('falls back to page 1 for an empty result', () => {
    const setPage = vi.fn();
    renderHook(() => usePageClamp(2, setPage, 0, 20));
    expect(setPage).toHaveBeenCalledWith(1);
  });

  it('leaves valid pages and in-flight (undefined total) pages alone', () => {
    const setPage = vi.fn();
    renderHook(() => usePageClamp(3, setPage, 45, 20));
    renderHook(() => usePageClamp(2, setPage, undefined, 20));
    renderHook(() => usePageClamp(1, setPage, 0, 20));
    expect(setPage).not.toHaveBeenCalled();
  });
});
