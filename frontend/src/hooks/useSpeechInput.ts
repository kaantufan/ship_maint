import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

type SpeechInputError = 'UNSUPPORTED' | 'NOT_ALLOWED' | 'RECOGNITION_FAILED';

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  [index: number]: { transcript?: unknown };
}

interface SpeechRecognitionEventLike {
  resultIndex?: number;
  results?: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionInstance {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

type SpeechRecognitionConstructor = new () => SpeechRecognitionInstance;

interface SpeechRecognitionWindow {
  SpeechRecognition?: SpeechRecognitionConstructor;
  webkitSpeechRecognition?: SpeechRecognitionConstructor;
}

export interface UseSpeechInputOptions {
  language?: string;
  onTranscript: (transcript: string) => void;
}

function getSpeechRecognitionConstructor(): SpeechRecognitionConstructor | undefined {
  if (typeof window === 'undefined') return undefined;
  const speechWindow = window as unknown as SpeechRecognitionWindow;
  return speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition;
}

/**
 * Browser speech input. Neryth never records, uploads, or stores audio: only
 * final transcript text is handed back to the caller, which still requires an
 * explicit send. Browser recognition-provider privacy remains browser-specific.
 */
export function useSpeechInput({ language, onTranscript }: UseSpeechInputOptions) {
  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);
  const onTranscriptRef = useRef(onTranscript);
  const mountedRef = useRef(true);
  const [isListening, setIsListening] = useState(false);
  const [error, setError] = useState<SpeechInputError | null>(null);

  const recognitionConstructor = useMemo(getSpeechRecognitionConstructor, []);
  const isSupported = Boolean(recognitionConstructor);

  useEffect(() => {
    onTranscriptRef.current = onTranscript;
  }, [onTranscript]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      recognitionRef.current?.abort();
      recognitionRef.current = null;
    };
  }, []);

  const start = useCallback((): boolean => {
    if (!recognitionConstructor) {
      setError('UNSUPPORTED');
      return false;
    }

    const previousRecognition = recognitionRef.current;
    if (previousRecognition) {
      previousRecognition.onresult = null;
      previousRecognition.onerror = null;
      previousRecognition.onend = null;
      previousRecognition.abort();
    }
    const recognition = new recognitionConstructor();
    recognitionRef.current = recognition;
    recognition.continuous = false;
    recognition.interimResults = false;
    recognition.lang = language || 'en-US';
    recognition.onresult = (event) => {
      const transcripts: string[] = [];
      const startIndex = Number.isInteger(event.resultIndex) ? event.resultIndex! : 0;
      const results = event.results;

      if (results) {
        for (let index = startIndex; index < results.length; index += 1) {
          const result = results[index];
          if (!result?.isFinal) continue;
          const transcript = result[0]?.transcript;
          if (typeof transcript === 'string' && transcript.trim()) {
            transcripts.push(transcript.trim());
          }
        }
      }

      const finalTranscript = transcripts.join(' ').replace(/\s+/g, ' ').trim();
      if (finalTranscript) onTranscriptRef.current(finalTranscript);
      if (mountedRef.current) setIsListening(false);
    };
    recognition.onerror = (event) => {
      if (!mountedRef.current) return;
      setError(event.error === 'not-allowed' || event.error === 'service-not-allowed'
        ? 'NOT_ALLOWED'
        : 'RECOGNITION_FAILED');
      setIsListening(false);
    };
    recognition.onend = () => {
      if (mountedRef.current) setIsListening(false);
    };

    try {
      setError(null);
      recognition.start();
      setIsListening(true);
      return true;
    } catch {
      if (mountedRef.current) {
        setError('RECOGNITION_FAILED');
        setIsListening(false);
      }
      return false;
    }
  }, [language, recognitionConstructor]);

  const stop = useCallback(() => {
    recognitionRef.current?.stop();
    if (mountedRef.current) setIsListening(false);
  }, []);

  return { isSupported, isListening, error, start, stop };
}
