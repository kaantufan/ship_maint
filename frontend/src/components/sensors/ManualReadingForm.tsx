import { useState, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { useDropzone } from 'react-dropzone';
import {
    Plus,
    X,
    Camera,
    Check,
    Thermometer,
    Gauge,
    Pulse as Activity,
    Lightning as Zap,
    Drop as Droplets,
    Wind,
    Clock,
} from '@phosphor-icons/react';
import { motion, AnimatePresence } from 'framer-motion';
import { Button } from '../ui/button';
import { Input, Label, Textarea } from '../ui/input';
import { Badge } from '../ui/badge';
import { Card, CardHeader, CardContent, CardFooter } from '../ui/card';
import { cn } from '../../lib/utils';
import type { SensorType, CreateSensorReadingInput } from '../../types/sensors';

interface ManualReadingFormProps {
    parts: { id: string; name: string }[];
    onSubmit: (data: CreateSensorReadingInput) => void;
    loading?: boolean;
    className?: string;
}

const SENSOR_TYPES: { type: SensorType; icon: React.ReactNode; label: string; defaultUnit: string }[] = [
    { type: 'TEMPERATURE', icon: <Thermometer className="w-4 h-4" />, label: 'temperature', defaultUnit: '°C' },
    { type: 'PRESSURE', icon: <Gauge className="w-4 h-4" />, label: 'pressure', defaultUnit: 'bar' },
    { type: 'VIBRATION', icon: <Activity className="w-4 h-4" />, label: 'vibration', defaultUnit: 'mm/s' },
    { type: 'VOLTAGE', icon: <Zap className="w-4 h-4" />, label: 'voltage', defaultUnit: 'V' },
    { type: 'CURRENT', icon: <Zap className="w-4 h-4" />, label: 'current', defaultUnit: 'A' },
    { type: 'HUMIDITY', icon: <Droplets className="w-4 h-4" />, label: 'humidity', defaultUnit: '%' },
    { type: 'FLOW_RATE', icon: <Wind className="w-4 h-4" />, label: 'flowRate', defaultUnit: 'L/min' },
    { type: 'RPM', icon: <Clock className="w-4 h-4" />, label: 'rpm', defaultUnit: 'rpm' },
    { type: 'RUNNING_HOURS', icon: <Clock className="w-4 h-4" />, label: 'runningHours', defaultUnit: 'h' },
    { type: 'CUSTOM', icon: <Gauge className="w-4 h-4" />, label: 'custom', defaultUnit: '' },
];

export function ManualReadingForm({ parts, onSubmit, loading, className }: ManualReadingFormProps) {
    const { t } = useTranslation();
    const [formData, setFormData] = useState<CreateSensorReadingInput>({
        partId: '',
        sensorType: 'TEMPERATURE',
        value: 0,
        unit: '°C',
        timestamp: new Date().toISOString().slice(0, 16),
        notes: '',
        photo: null,
    });
    const [photoPreview, setPhotoPreview] = useState<string | null>(null);

    const onDrop = useCallback((acceptedFiles: File[]) => {
        if (acceptedFiles.length > 0) {
            const file = acceptedFiles[0];
            setFormData((prev) => ({ ...prev, photo: file }));
            setPhotoPreview(URL.createObjectURL(file));
        }
    }, []);

    const { getRootProps, getInputProps, isDragActive } = useDropzone({
        onDrop,
        accept: { 'image/*': [] },
        maxFiles: 1,
        maxSize: 10 * 1024 * 1024,
    });

    const handleSensorTypeChange = (type: SensorType) => {
        const sensorType = SENSOR_TYPES.find((s) => s.type === type);
        setFormData((prev) => ({
            ...prev,
            sensorType: type,
            unit: sensorType?.defaultUnit || '',
        }));
    };

    const handleSubmit = (e: React.FormEvent) => {
        e.preventDefault();
        onSubmit(formData);
    };

    const clearPhoto = () => {
        setFormData((prev) => ({ ...prev, photo: null }));
        if (photoPreview) {
            URL.revokeObjectURL(photoPreview);
            setPhotoPreview(null);
        }
    };

    return (
        <Card variant="elevated" className={cn('max-w-lg', className)}>
            <CardHeader
                title={t('sensors.manualReading')}
                description={t('sensors.manualReadingDesc')}
                icon={<Plus className="w-5 h-5" />}
            />
            <form onSubmit={handleSubmit}>
                <CardContent className="space-y-4">
                    {/* Part Selector */}
                    <div className="space-y-1.5">
                        <Label required>{t('sensors.selectPart')}</Label>
                        <select
                            value={formData.partId}
                            onChange={(e) => setFormData((prev) => ({ ...prev, partId: e.target.value }))}
                            required
                            className={cn(
                                'w-full rounded-lg bg-[rgb(var(--n-panel-alt))] border border-[rgb(var(--n-border))]/50',
                                'px-3 py-2 text-sm text-[rgb(var(--n-text-0))]',
                                'focus:outline-none focus:ring-2 focus:ring-[rgb(var(--n-accent))]/20 focus:border-[rgb(var(--n-accent))]/50'
                            )}
                        >
                            <option value="">{t('sensors.selectPartPlaceholder')}</option>
                            {parts.map((part) => (
                                <option key={part.id} value={part.id}>
                                    {part.name}
                                </option>
                            ))}
                        </select>
                    </div>

                    {/* Sensor Type */}
                    <div className="space-y-1.5">
                        <Label required>{t('sensors.sensorType')}</Label>
                        <div className="grid grid-cols-5 gap-2">
                            {SENSOR_TYPES.map((sensor) => (
                                <button
                                    key={sensor.type}
                                    type="button"
                                    onClick={() => handleSensorTypeChange(sensor.type)}
                                    className={cn(
                                        'flex flex-col items-center justify-center p-2 rounded-lg border transition-all',
                                        formData.sensorType === sensor.type
                                            ? 'border-[rgb(var(--n-accent))] bg-[rgb(var(--n-accent))]/10'
                                            : 'border-[rgb(var(--n-border))]/50 hover:border-[rgb(var(--n-accent))]/30'
                                    )}
                                >
                                    <span className={cn(
                                        'mb-1',
                                        formData.sensorType === sensor.type ? 'text-[rgb(var(--n-accent))]' : 'text-[rgb(var(--n-muted))]'
                                    )}>
                                        {sensor.icon}
                                    </span>
                                    <span className="text-[10px] text-[rgb(var(--n-text-1))] text-center leading-tight">
                                        {t(`sensors.types.${sensor.label}`)}
                                    </span>
                                </button>
                            ))}
                        </div>
                    </div>

                    {/* Value and Unit */}
                    <div className="grid grid-cols-2 gap-3">
                        <div className="space-y-1.5">
                            <Label required>{t('sensors.value')}</Label>
                            <Input
                                type="number"
                                step="any"
                                value={formData.value}
                                onChange={(e) => setFormData((prev) => ({ ...prev, value: parseFloat(e.target.value) || 0 }))}
                                required
                                placeholder="0.00"
                            />
                        </div>
                        <div className="space-y-1.5">
                            <Label required>{t('sensors.unit')}</Label>
                            <Input
                                type="text"
                                value={formData.unit}
                                onChange={(e) => setFormData((prev) => ({ ...prev, unit: e.target.value }))}
                                required
                                placeholder="°C"
                            />
                        </div>
                    </div>

                    {/* Timestamp */}
                    <div className="space-y-1.5">
                        <Label required>{t('sensors.timestamp')}</Label>
                        <Input
                            type="datetime-local"
                            value={formData.timestamp}
                            onChange={(e) => setFormData((prev) => ({ ...prev, timestamp: e.target.value }))}
                            required
                        />
                    </div>

                    {/* Notes */}
                    <div className="space-y-1.5">
                        <Label>{t('common.notes')}</Label>
                        <Textarea
                            value={formData.notes || ''}
                            onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) => setFormData((prev: CreateSensorReadingInput) => ({ ...prev, notes: e.target.value }))}
                            placeholder={t('sensors.notesPlaceholder')}
                            rows={3}
                        />
                    </div>

                    {/* Photo Upload */}
                    <div className="space-y-1.5">
                        <Label>{t('photos.title')}</Label>
                        <AnimatePresence mode="wait">
                            {photoPreview ? (
                                <motion.div
                                    initial={{ opacity: 0, scale: 0.95 }}
                                    animate={{ opacity: 1, scale: 1 }}
                                    exit={{ opacity: 0, scale: 0.95 }}
                                    className="relative rounded-lg overflow-hidden"
                                >
                                    <img src={photoPreview} alt="Preview" className="w-full h-40 object-cover" />
                                    <button
                                        type="button"
                                        onClick={clearPhoto}
                                        className="absolute top-2 right-2 p-1.5 bg-[rgb(var(--n-crit))] text-white rounded-lg hover:bg-[rgb(var(--n-crit))]/80 transition-colors"
                                    >
                                        <X className="w-4 h-4" />
                                    </button>
                                    <div className="absolute bottom-2 left-2">
                                        <Badge variant="success" className="flex items-center gap-1">
                                            <Check className="w-3 h-3" />
                                            {t('photos.selected')}
                                        </Badge>
                                    </div>
                                </motion.div>
                            ) : (
                                <motion.div
                                    initial={{ opacity: 0 }}
                                    animate={{ opacity: 1 }}
                                    exit={{ opacity: 0 }}
                                    ref={getRootProps().ref}
                                    onClick={getRootProps().onClick}
                                    onKeyDown={getRootProps().onKeyDown}
                                    onFocus={getRootProps().onFocus}
                                    onBlur={getRootProps().onBlur}
                                    className={cn(
                                        'border-2 border-dashed rounded-lg p-6 cursor-pointer transition-colors',
                                        isDragActive
                                            ? 'border-[rgb(var(--n-accent))] bg-[rgb(var(--n-accent))]/5'
                                            : 'border-[rgb(var(--n-border))]/50 hover:border-[rgb(var(--n-accent))]/30'
                                    )}
                                >
                                    <input {...getInputProps()} />
                                    <div className="flex flex-col items-center text-center">
                                        <div className="p-3 rounded-full bg-[rgb(var(--n-panel-alt))] mb-3">
                                            <Camera className="w-6 h-6 text-[rgb(var(--n-accent))]" />
                                        </div>
                                        <p className="text-sm font-medium text-[rgb(var(--n-text-0))] mb-1">
                                            {isDragActive ? t('photos.dropHere') : t('photos.dragDrop')}
                                        </p>
                                        <p className="text-xs text-[rgb(var(--n-muted))]">
                                            {t('photos.supportedFormats')}
                                        </p>
                                    </div>
                                </motion.div>
                            )}
                        </AnimatePresence>
                    </div>
                </CardContent>
                <CardFooter className="justify-end gap-2">
                    <Button
                        type="submit"
                        variant="default"
                        loading={loading}
                        leftIcon={<Check className="w-4 h-4" />}
                    >
                        {t('common.submit')}
                    </Button>
                </CardFooter>
            </form>
        </Card>
    );
}
