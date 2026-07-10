import { useForm } from 'react-hook-form';
import { useMutation } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import toast from 'react-hot-toast';
import { measurementsAPI, type MeasurementSensorType } from '../../services/api/measurements';

// RUNNING_HOURS intentionally excluded — that reading path belongs to the
// RunningHours module (parts.ts runningHoursAPI / FacilityDetail "Update Counter").
const SENSOR_TYPES: MeasurementSensorType[] = [
    'TEMPERATURE',
    'VIBRATION',
    'PRESSURE',
    'HUMIDITY',
    'CURRENT',
    'RPM',
    'CUSTOM',
];

interface ManualMeasurementFormValues {
    sensorType: MeasurementSensorType;
    value: string;
    unit: string;
    recordedAt: string;
    note?: string;
}

interface ManualMeasurementFormProps {
    partId: string;
    onSuccess?: () => void;
    onCancel?: () => void;
}

// Format a Date as the value expected by <input type="datetime-local">
function toDatetimeLocal(date: Date): string {
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export default function ManualMeasurementForm({ partId, onSuccess, onCancel }: ManualMeasurementFormProps) {
    const { t } = useTranslation();

    const { register, handleSubmit, reset, formState: { errors } } = useForm<ManualMeasurementFormValues>({
        defaultValues: {
            sensorType: 'TEMPERATURE',
            value: '',
            unit: '',
            recordedAt: toDatetimeLocal(new Date()),
            note: '',
        },
    });

    const createMutation = useMutation({
        mutationFn: (values: ManualMeasurementFormValues) =>
            measurementsAPI.create({
                partId,
                sensorType: values.sensorType,
                value: Number(values.value),
                unit: values.unit.trim(),
                recordedAt: values.recordedAt ? new Date(values.recordedAt).toISOString() : undefined,
                metadata: values.note?.trim() ? { note: values.note.trim() } : undefined,
            }),
        onSuccess: () => {
            toast.success(t('measurements.success', 'Measurement recorded'));
            reset({
                sensorType: 'TEMPERATURE',
                value: '',
                unit: '',
                recordedAt: toDatetimeLocal(new Date()),
                note: '',
            });
            onSuccess?.();
        },
        onError: (error: any) => {
            toast.error(error.response?.data?.error || t('measurements.error', 'Could not record measurement'));
        },
    });

    const onSubmit = (values: ManualMeasurementFormValues) => {
        createMutation.mutate(values);
    };

    return (
        <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
            <div>
                <label htmlFor="measurement-sensorType" className="label">{t('measurements.type', 'Measurement Type')} *</label>
                <select id="measurement-sensorType" {...register('sensorType', { required: true })} className="input">
                    {SENSOR_TYPES.map((type) => (
                        <option key={type} value={type}>
                            {t(`measurements.types.${type.toLowerCase()}`, type)}
                        </option>
                    ))}
                </select>
            </div>

            <div className="grid grid-cols-2 gap-4">
                <div>
                    <label htmlFor="measurement-value" className="label">{t('measurements.value', 'Value')} *</label>
                    <input
                        id="measurement-value"
                        type="number"
                        step="any"
                        {...register('value', { required: true, validate: (v) => (v !== '' && !isNaN(Number(v))) || false })}
                        className="input"
                        placeholder="0"
                    />
                    {errors.value && (
                        <p className="text-xs text-n-crit mt-1">{t('measurements.errorValue', 'Enter a valid numeric value')}</p>
                    )}
                </div>
                <div>
                    <label htmlFor="measurement-unit" className="label">{t('measurements.unit', 'Unit')} *</label>
                    <input
                        id="measurement-unit"
                        {...register('unit', { required: true })}
                        className="input"
                        placeholder="°C, bar, mm/s..."
                    />
                    {errors.unit && (
                        <p className="text-xs text-n-crit mt-1">{t('measurements.errorUnit', 'Unit is required')}</p>
                    )}
                </div>
            </div>

            <div>
                <label htmlFor="measurement-recordedAt" className="label">{t('measurements.date', 'Date & Time')}</label>
                <input
                    id="measurement-recordedAt"
                    type="datetime-local"
                    {...register('recordedAt')}
                    className="input"
                />
            </div>

            <div>
                <label htmlFor="measurement-note" className="label">{t('measurements.note', 'Note (optional)')}</label>
                <input
                    id="measurement-note"
                    {...register('note')}
                    className="input"
                    placeholder={t('measurements.notePlaceholder', 'Observations, conditions, etc.') as string}
                />
            </div>

            <div className="flex justify-end gap-3 pt-2">
                {onCancel && (
                    <button type="button" onClick={onCancel} className="btn-secondary">
                        {t('common.cancel', 'Cancel')}
                    </button>
                )}
                <button type="submit" disabled={createMutation.isPending} className="btn-primary">
                    {createMutation.isPending ? t('common.saving', 'Saving...') : t('measurements.submit', 'Save Measurement')}
                </button>
            </div>
        </form>
    );
}
