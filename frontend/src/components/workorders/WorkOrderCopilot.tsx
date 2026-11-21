import { FormEvent, useState } from 'react';
import { Microphone, PaperPlaneTilt, Stop } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { aiAPI } from '../../services/api';
import { useSpeechInput } from '../../hooks/useSpeechInput';
import { aiFailureKey, apiErrorCode } from '../../lib/apiError';

interface WorkOrderCopilotProps {
  workOrderId: string;
}

interface CopilotSource {
  sourceType?: string;
  sourceDocument?: string;
  version?: string;
  pageStart?: number;
  pageEnd?: number;
}

interface CopilotAnswer {
  content: string;
  sources: CopilotSource[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseSource(value: unknown): CopilotSource | null {
  if (!isRecord(value)) return null;
  const sourceType = typeof value.sourceType === 'string' ? value.sourceType.slice(0, 48) : undefined;
  const sourceDocument = typeof value.sourceDocument === 'string'
    ? value.sourceDocument.trim().slice(0, 120)
    : undefined;
  const version = typeof value.version === 'string' ? value.version.trim().slice(0, 48) : undefined;
  const pageStart = Number.isInteger(value.pageStart) && Number(value.pageStart) > 0
    ? Number(value.pageStart)
    : undefined;
  const pageEnd = Number.isInteger(value.pageEnd) && Number(value.pageEnd) >= (pageStart ?? 1)
    ? Number(value.pageEnd)
    : undefined;

  return sourceType || sourceDocument || version || pageStart
    ? { sourceType, sourceDocument, version, pageStart, pageEnd }
    : null;
}

function parseAnswer(value: unknown): CopilotAnswer | null {
  if (!isRecord(value)) return null;
  const data = isRecord(value.data) ? value.data : value;
  if (typeof data.answer !== 'string' || !data.answer.trim()) return null;
  const sources = Array.isArray(data.sources)
    ? data.sources.slice(0, 10).map(parseSource).filter((source): source is CopilotSource => source !== null)
    : [];
  return { content: data.answer.slice(0, 12_000), sources };
}

export default function WorkOrderCopilot({ workOrderId }: WorkOrderCopilotProps) {
  const { t, i18n } = useTranslation();
  const [message, setMessage] = useState('');
  const [answer, setAnswer] = useState<CopilotAnswer | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [failureKey, setFailureKey] = useState<string | null>(null);
  const speech = useSpeechInput({
    language: i18n.resolvedLanguage || i18n.language,
    onTranscript: (transcript) => setMessage(current => (
      current.trim() ? `${current.trim()} ${transcript}` : transcript
    )),
  });

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const question = message.trim();
    if (!question || isLoading) return;

    setIsLoading(true);
    setFailureKey(null);
    try {
      const response = await aiAPI.workOrderCopilot({ workOrderId, message: question });
      const parsedAnswer = parseAnswer(response);
      if (!parsedAnswer) throw new Error('Invalid work-order copilot response');
      setAnswer(parsedAnswer);
    } catch (caught) {
      setFailureKey(aiFailureKey(apiErrorCode(caught), 'workOrders.copilot.error'));
    } finally {
      setIsLoading(false);
    }
  };

  const speechError = speech.error === 'UNSUPPORTED'
    ? t('workOrders.copilot.voiceUnsupported')
    : speech.error
      ? t('workOrders.copilot.voiceFailed')
      : null;

  return (
    <section className="rounded-lg border border-n-border bg-n-panel p-5 shadow-panel" aria-labelledby="work-order-copilot-title">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 id="work-order-copilot-title" className="text-base font-semibold text-n-text">
            {t('workOrders.copilot.title')}
          </h2>
          <p className="mt-1 text-sm text-n-muted">{t('workOrders.copilot.description')}</p>
        </div>
      </div>
      <p className="mt-3 rounded-md border border-n-warn/30 bg-n-warn/10 px-3 py-2 text-xs text-n-text-sub">
        {t('workOrders.copilot.readOnly')}
      </p>

      <form className="mt-4 flex gap-2" onSubmit={submit}>
        <label className="sr-only" htmlFor={`work-order-copilot-${workOrderId}`}>
          {t('workOrders.copilot.inputLabel')}
        </label>
        <textarea
          id={`work-order-copilot-${workOrderId}`}
          className="textarea min-h-20 flex-1"
          value={message}
          onChange={(event) => setMessage(event.target.value)}
          placeholder={t('workOrders.copilot.placeholder')}
          aria-label={t('workOrders.copilot.inputLabel')}
          readOnly={isLoading}
          maxLength={4000}
        />
        <div className="flex flex-col gap-2">
          {speech.isSupported && (
            <button
              type="button"
              className="btn btn-secondary px-3"
              onClick={speech.isListening ? speech.stop : speech.start}
              aria-label={t(speech.isListening ? 'workOrders.copilot.stopVoice' : 'workOrders.copilot.startVoice')}
              aria-pressed={speech.isListening}
              disabled={isLoading}
            >
              {speech.isListening ? <Stop size={16} aria-hidden="true" /> : <Microphone size={16} aria-hidden="true" />}
            </button>
          )}
          <button
            type="submit"
            className="btn btn-primary px-3"
            disabled={!message.trim() || isLoading}
            aria-label={t('workOrders.copilot.sendAria')}
          >
            <PaperPlaneTilt size={16} aria-hidden="true" />
            <span className="sr-only">{t('workOrders.copilot.send')}</span>
          </button>
        </div>
      </form>

      <div className="mt-3 text-xs" aria-live="polite">
        {speech.isListening && <p className="text-n-accent">{t('workOrders.copilot.listening')}</p>}
        {speechError && <p className="text-n-warn">{speechError}</p>}
        {failureKey && <p className="text-n-crit">{t(failureKey)}</p>}
      </div>

      {answer && (
        <div className="mt-4 rounded-md border border-n-border bg-n-surface p-4">
          <h3 className="text-sm font-semibold text-n-text">{t('workOrders.copilot.answer')}</h3>
          <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-n-text-sub">{answer.content}</p>
          {answer.sources.length > 0 && (
            <ul className="mt-3 space-y-2 border-t border-n-border pt-3" aria-label={t('chat.sources')}>
              {answer.sources.map((source, index) => (
                <li key={`${source.sourceType}-${source.sourceDocument}-${source.version}-${index}`} className="text-xs text-n-muted">
                  <p className="font-medium text-n-text-sub">
                    {source.sourceDocument || (source.sourceType === 'SYSTEM_KB'
                      ? t('workOrders.copilot.systemKnowledgeBase')
                      : t('chat.citationDocument'))}
                  </p>
                  {source.sourceType === 'SYSTEM_KB' && (
                    <p>{t('workOrders.copilot.systemKnowledgeBase')}</p>
                  )}
                  {source.version && <p>{t('workOrders.copilot.sourceVersion', { version: source.version })}</p>}
                  {source.pageStart && (
                    <p>{source.pageEnd && source.pageEnd !== source.pageStart
                      ? t('chat.citationPageRange', { start: source.pageStart, end: source.pageEnd })
                      : t('chat.citationPage', { page: source.pageStart })}</p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
