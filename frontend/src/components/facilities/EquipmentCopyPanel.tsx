import { useId, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { CircleNotch } from '@phosphor-icons/react';
import { facilitiesAPI } from '../../services/api';
import { queryKeys } from '../../services/queryKeys';
import {
    equipmentImportAPI,
    type EquipmentDuplicateMode,
    type EquipmentPlanSummary,
    type EquipmentWriteResult,
} from '../../services/api/equipmentImport';
import { apiErrorCode } from '../../lib/apiError';
import PlanLimitLink from '../PlanLimitLink';
import { DuplicateChoice, PlanSummary, WriteResult, useEquipmentErrorText } from './EquipmentImportPanel';

interface EquipmentCopyPanelProps {
    facilityId: string;
    /** Called after a successful copy so the page can refresh its systems and parts. */
    onCopied: () => void;
}

/** Copy the systems and parts (no history) of another facility of the tenant into this one. */
export default function EquipmentCopyPanel({ facilityId, onCopied }: EquipmentCopyPanelProps) {
    const { t } = useTranslation();
    const errorText = useEquipmentErrorText();
    const selectId = useId();
    const { data: facilities, isLoading } = useQuery({
        queryKey: queryKeys.facilities.all(),
        queryFn: () => facilitiesAPI.getAll(),
    });
    const sources = ((facilities?.data ?? []) as Array<{ id: string; name: string }>).filter((facility) => facility.id !== facilityId);
    const [sourceId, setSourceId] = useState('');
    const [summary, setSummary] = useState<EquipmentPlanSummary | null>(null);
    const [duplicates, setDuplicates] = useState<EquipmentDuplicateMode>('skip');
    const [operationId, setOperationId] = useState('');
    const [busy, setBusy] = useState(false);
    // The failure itself, so a package-limit refusal can offer the way to the packages.
    const [error, setError] = useState<unknown>(null);
    const [result, setResult] = useState<EquipmentWriteResult | null>(null);

    const choose = async (id: string) => {
        setSourceId(id);
        setSummary(null);
        setError(null);
        if (!id) return;
        setBusy(true);
        try {
            setSummary((await equipmentImportAPI.copyPreview(facilityId, id)).summary);
            setDuplicates('skip');
            setOperationId(crypto.randomUUID());
        } catch (failure) {
            setError(failure);
        } finally {
            setBusy(false);
        }
    };

    const runCopy = async () => {
        setError(null);
        setBusy(true);
        try {
            setResult(await equipmentImportAPI.copy(facilityId, { sourceFacilityId: sourceId, duplicates, operationId }));
            onCopied();
        } catch (failure) {
            setError(failure);
            // This operation id was used for another choice (that copy may have run): choose the source again.
            if (apiErrorCode(failure) === 'OPERATION_REUSED') {
                setSourceId('');
                setSummary(null);
            }
        } finally {
            setBusy(false);
        }
    };

    const target = summary ? (duplicates === 'skip' ? summary.ifSkip : summary.ifImport) : null;
    const parts = target?.parts ?? 0;

    return (
        <div className="space-y-4">
            <p className="text-sm text-n-text-sub">{t('equipmentImport.copyIntro')}</p>
            {result ? (
                <WriteResult result={result} />
            ) : (
                <>
                    {!isLoading && sources.length === 0 ? (
                        <p className="text-sm text-n-muted">{t('equipmentImport.copyNoSources')}</p>
                    ) : (
                        <div>
                            <label htmlFor={selectId} className="label">{t('equipmentImport.copySource')}</label>
                            <select id={selectId} className="input" value={sourceId} disabled={busy} onChange={(event) => void choose(event.target.value)}>
                                <option value="">{t('equipmentImport.copySelectPlaceholder')}</option>
                                {sources.map((facility) => <option key={facility.id} value={facility.id}>{facility.name}</option>)}
                            </select>
                        </div>
                    )}
                    {error !== null && (
                        <div role="alert" className="rounded-[var(--n-radius-card)] border border-n-crit/30 bg-n-crit/5 p-3 text-sm text-n-crit">
                            <p>{errorText(error)}</p>
                            <PlanLimitLink error={error} />
                        </div>
                    )}
                    {summary && (
                        <div className="space-y-4">
                            <PlanSummary summary={summary} duplicates={duplicates} />
                            {!!target?.trackingOff && (
                                <p className="text-sm text-n-warn">{t('equipmentImport.copyTrackingOffPreview', { machines: target.trackingOff })}</p>
                            )}
                            {summary.duplicates > 0 && <DuplicateChoice value={duplicates} onChange={setDuplicates} />}
                            {parts === 0 ? (
                                <p className="text-sm text-n-muted">{t('equipmentImport.nothingToImport')}</p>
                            ) : (
                                <button type="button" onClick={() => void runCopy()} disabled={busy} className="btn-primary !min-h-11">
                                    {busy && <CircleNotch className="mr-1 h-4 w-4 animate-spin" />}
                                    {busy ? t('equipmentImport.copying') : t('equipmentImport.confirmCopy', { parts })}
                                </button>
                            )}
                        </div>
                    )}
                </>
            )}
        </div>
    );
}
