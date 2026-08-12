import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSpeechInput } from './useSpeechInput';

class FakeSpeechRecognition {
  static instances: FakeSpeechRecognition[] = [];

  continuous = false;
  interimResults = false;
  lang = '';
  onresult: ((event: unknown) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onend: (() => void) | null = null;
  start = vi.fn();
  stop = vi.fn();
  abort = vi.fn();

  constructor() {
    FakeSpeechRecognition.instances.push(this);
  }
}

describe('useSpeechInput', () => {
  beforeEach(() => {
    FakeSpeechRecognition.instances = [];
    vi.stubGlobal('SpeechRecognition', FakeSpeechRecognition);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('uses browser recognition only to return final text to the caller', () => {
    const onTranscript = vi.fn();
    const { result } = renderHook(() => useSpeechInput({ language: 'tr-TR', onTranscript }));

    expect(result.current.isSupported).toBe(true);
    act(() => result.current.start());

    const recognition = FakeSpeechRecognition.instances[0];
    expect(recognition.lang).toBe('tr-TR');
    expect(recognition.continuous).toBe(false);
    expect(recognition.interimResults).toBe(false);
    expect(recognition.start).toHaveBeenCalledOnce();

    act(() => recognition.onresult?.({
      resultIndex: 0,
      results: [{ isFinal: true, 0: { transcript: ' inspect   the pump ' } }],
    }));

    expect(onTranscript).toHaveBeenCalledWith('inspect the pump');
    expect(result.current.isListening).toBe(false);
  });

  it('fails closed when browser speech recognition is unavailable', () => {
    vi.unstubAllGlobals();
    const onTranscript = vi.fn();
    const { result } = renderHook(() => useSpeechInput({ onTranscript }));

    expect(result.current.isSupported).toBe(false);
    act(() => expect(result.current.start()).toBe(false));
    expect(result.current.error).toBe('UNSUPPORTED');
    expect(onTranscript).not.toHaveBeenCalled();
  });

  it('never returns interim text and reports recognition failures without uploading audio', () => {
    const onTranscript = vi.fn();
    const { result } = renderHook(() => useSpeechInput({ onTranscript }));
    act(() => result.current.start());
    const recognition = FakeSpeechRecognition.instances[0];

    act(() => recognition.onresult?.({
      resultIndex: 0,
      results: [{ isFinal: false, 0: { transcript: 'partial phrase' } }],
    }));
    expect(onTranscript).not.toHaveBeenCalled();

    act(() => recognition.onerror?.({ error: 'not-allowed' }));
    expect(result.current.error).toBe('NOT_ALLOWED');
    expect(result.current.isListening).toBe(false);
    expect(onTranscript).not.toHaveBeenCalled();
  });
});
