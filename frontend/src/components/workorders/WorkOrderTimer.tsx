import { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { motion } from 'framer-motion';
import {
    Play,
    Square,
    Clock,
    Trash as Trash2,
    PencilSimple as Edit2,
    Check,
    X,
    CurrencyDollar as DollarSign,
    ClockCounterClockwise as History,
    Timer,
} from '@phosphor-icons/react';
import { Button } from '../ui/button';
import { Input, Textarea } from '../ui/input';
import { Badge } from '../ui/badge';
import { Card, CardHeader, CardContent } from '../ui/card';
import { cn } from '../../lib/utils';
import type { TimeEntry } from '../../types/timeEntry';
import ConfirmDialog from '../ConfirmDialog';

interface WorkOrderTimerProps {
    workOrderId: string;
    timeEntries: TimeEntry[];
    currentTechnicianId: string;
    currentTechnicianName: string;
    hourlyRate: number;
    onStart: () => void;
    onStop: (entryId: string, notes?: string) => void;
    onDelete: (entryId: string) => void;
    onUpdate?: (entryId: string, updates: Partial<TimeEntry>) => void;
    loading?: boolean;
    className?: string;
}

function formatDuration(minutes: number): string {
    const hours = Math.floor(minutes / 60);
    const mins = minutes % 60;
    return `${hours.toString().padStart(2, '0')}:${mins.toString().padStart(2, '0')}`;
}

function formatTime(dateString: string): string {
    return new Date(dateString).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function formatDate(dateString: string): string {
    return new Date(dateString).toLocaleDateString();
}

export function WorkOrderTimer({
    workOrderId: _workOrderId,
    timeEntries,
    currentTechnicianId: _currentTechnicianId,
    hourlyRate,
    onStart,
    onStop,
    onDelete,
    onUpdate,
    loading,
    className,
}: WorkOrderTimerProps) {
    const { t } = useTranslation();
    const [activeEntry, setActiveEntry] = useState<TimeEntry | null>(null);
    const [elapsedTime, setElapsedTime] = useState(0);
    const [stopNotes, setStopNotes] = useState('');
    const [editingEntry, setEditingEntry] = useState<string | null>(null);
    const [editDuration, setEditDuration] = useState('');

    // Find active timer (entry without endTime)
    useEffect(() => {
        const active = timeEntries.find((entry) => !entry.endTime);
        setActiveEntry(active || null);
        if (active) {
            const start = new Date(active.startTime).getTime();
            const now = Date.now();
            setElapsedTime(Math.floor((now - start) / 1000));
        }
    }, [timeEntries]);

    // Update elapsed time every second
    useEffect(() => {
        if (!activeEntry) return;

        const interval = setInterval(() => {
            const start = new Date(activeEntry.startTime).getTime();
            const now = Date.now();
            setElapsedTime(Math.floor((now - start) / 1000));
        }, 1000);

        return () => clearInterval(interval);
    }, [activeEntry]);

    const handleStart = () => {
        onStart();
    };

    const handleStop = () => {
        if (activeEntry) {
            onStop(activeEntry.id, stopNotes);
            setStopNotes('');
        }
    };

    const [deleteEntryId, setDeleteEntryId] = useState<string | null>(null);
    const handleDelete = (entryId: string) => setDeleteEntryId(entryId);

    const handleEdit = (entry: TimeEntry) => {
        setEditingEntry(entry.id);
        setEditDuration(formatDuration(entry.duration));
    };

    const handleSaveEdit = (entryId: string) => {
        const [hours, minutes] = editDuration.split(':').map(Number);
        const totalMinutes = (hours || 0) * 60 + (minutes || 0);
        onUpdate?.(entryId, { duration: totalMinutes });
        setEditingEntry(null);
    };

    const totalCost = timeEntries.reduce((sum, entry) => sum + entry.cost, 0);
    const totalDuration = timeEntries.reduce((sum, entry) => sum + entry.duration, 0);

    return (
        <Card variant="elevated" className={cn('max-w-2xl', className)}>
            <CardHeader
                title={t('workOrders.timeTracking')}
                description={t('workOrders.timeTrackingDesc')}
                icon={<Timer className="w-5 h-5" />}
                action={
                    <Badge variant="secondary">
                        <DollarSign className="w-3 h-3 mr-1" />
                        ${totalCost.toFixed(2)}
                    </Badge>
                }
            />
            <CardContent className="space-y-6">
                {/* Active Timer */}
                <div className={cn(
                    'p-4 rounded-[var(--n-radius-card)] border-2 transition-all',
                    activeEntry
                        ? 'border-[rgb(var(--n-accent))] bg-[rgb(var(--n-accent))]/5'
                        : 'border-[rgb(var(--n-border))]/30 bg-[rgb(var(--n-panel-alt))]/30'
                )}>
                    <div className="flex items-center justify-between mb-4">
                        <div className="flex items-center gap-3">
                            <div className={cn(
                                'w-12 h-12 rounded-full flex items-center justify-center',
                                activeEntry ? 'bg-[rgb(var(--n-accent))] text-[rgb(var(--n-on-accent))] animate-pulse' : 'bg-[rgb(var(--n-panel-alt))] text-[rgb(var(--n-muted))]'
                            )}>
                                <Clock className="w-6 h-6" />
                            </div>
                            <div>
                                <p className="text-sm font-medium text-[rgb(var(--n-text-0))]">
                                    {activeEntry ? t('workOrders.timerRunning') : t('workOrders.timerStopped')}
                                </p>
                                <p className="text-xs text-[rgb(var(--n-muted))]">
                                    {activeEntry ? t('workOrders.clickToStop') : t('workOrders.clickToStart')}
                                </p>
                            </div>
                        </div>
                        <div className="text-right">
                            <p className="text-3xl font-bold font-mono text-[rgb(var(--n-text-0))]">
                                {formatDuration(Math.floor(elapsedTime / 60))}
                            </p>
                            {activeEntry && (
                                <p className="text-xs text-[rgb(var(--n-accent))]">
                                    ${((elapsedTime / 3600) * hourlyRate).toFixed(2)}
                                </p>
                            )}
                        </div>
                    </div>

                    {activeEntry ? (
                        <div className="space-y-3">
                            <Textarea
                                value={stopNotes}
                                onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) => setStopNotes(e.target.value)}
                                placeholder={t('workOrders.stopNotesPlaceholder')}
                                rows={2}
                            />
                            <Button
                                variant="destructive"
                                fullWidth
                                onClick={handleStop}
                                leftIcon={<Square className="w-4 h-4" />}
                            >
                                {t('workOrders.stopTimer')}
                            </Button>
                        </div>
                    ) : (
                        <Button
                            variant="default"
                            fullWidth
                            onClick={handleStart}
                            loading={loading}
                            leftIcon={<Play className="w-4 h-4" />}
                        >
                            {t('workOrders.startTimer')}
                        </Button>
                    )}
                </div>

                {/* Time Entry History */}
                {timeEntries.length > 0 && (
                    <div className="space-y-3">
                        <div className="flex items-center gap-2">
                            <History className="w-4 h-4 text-[rgb(var(--n-muted))]" />
                            <h4 className="text-sm font-semibold text-[rgb(var(--n-text-0))]">
                                {t('workOrders.timeHistory')}
                            </h4>
                        </div>

                        <div className="space-y-2">
                            {timeEntries
                                .filter((entry) => entry.endTime) // Only show completed entries
                                .sort((a, b) => new Date(b.startTime).getTime() - new Date(a.startTime).getTime())
                                .map((entry) => (
                                    <motion.div
                                        key={entry.id}
                                        initial={{ opacity: 0, x: -10 }}
                                        animate={{ opacity: 1, x: 0 }}
                                        className="flex items-center justify-between p-3 rounded-lg bg-[rgb(var(--n-panel-alt))]/50"
                                    >
                                        <div className="flex-1 min-w-0">
                                            <div className="flex items-center gap-2 mb-1">
                                                <span className="text-sm font-medium text-[rgb(var(--n-text-0))]">
                                                    {entry.technicianName}
                                                </span>
                                                <span className="text-xs text-[rgb(var(--n-muted))]">
                                                    {formatDate(entry.startTime)}
                                                </span>
                                            </div>
                                            {editingEntry === entry.id ? (
                                                <div className="flex items-center gap-2">
                                                    <Input
                                                        type="text"
                                                        value={editDuration}
                                                        onChange={(e) => setEditDuration(e.target.value)}
                                                        className="w-24 text-sm"
                                                        aria-label={t('workOrders.actualDuration')}
                                                        placeholder="HH:MM"
                                                    />
                                                    <Button
                                                        variant="ghost"
                                                        size="icon"
                                                        className="h-11 w-11"
                                                        aria-label={t('common.save')}
                                                        onClick={() => handleSaveEdit(entry.id)}
                                                    >
                                                        <Check className="w-4 h-4 text-[rgb(var(--n-ok))]" />
                                                    </Button>
                                                    <Button
                                                        variant="ghost"
                                                        size="icon"
                                                        className="h-11 w-11"
                                                        aria-label={t('common.cancel')}
                                                        onClick={() => setEditingEntry(null)}
                                                    >
                                                        <X className="w-4 h-4 text-[rgb(var(--n-crit))]" />
                                                    </Button>
                                                </div>
                                            ) : (
                                                <div className="flex items-center gap-3">
                                                    <span className="text-xs text-[rgb(var(--n-muted))]">
                                                        {formatTime(entry.startTime)} - {formatTime(entry.endTime!)}
                                                    </span>
                                                    <span className="text-sm font-mono font-medium text-[rgb(var(--n-accent))]">
                                                        {formatDuration(entry.duration)}
                                                    </span>
                                                </div>
                                            )}
                                            {entry.notes && (
                                                <p className="text-xs text-[rgb(var(--n-muted))] mt-1 italic">
                                                    {entry.notes}
                                                </p>
                                            )}
                                        </div>
                                        <div className="flex items-center gap-1">
                                            <span className="text-sm font-medium text-[rgb(var(--n-text-0))] mr-2">
                                                ${entry.cost.toFixed(2)}
                                            </span>
                                            {onUpdate && (
                                                <Button
                                                    variant="ghost"
                                                    size="icon"
                                                    className="h-11 w-11"
                                                    aria-label={t('common.edit')}
                                                    onClick={() => handleEdit(entry)}
                                                >
                                                    <Edit2 className="w-4 h-4 text-[rgb(var(--n-muted))]" />
                                                </Button>
                                            )}
                                            <Button
                                                variant="ghost"
                                                size="icon"
                                                className="h-11 w-11"
                                                aria-label={t('common.delete')}
                                                onClick={() => handleDelete(entry.id)}
                                            >
                                                <Trash2 className="w-4 h-4 text-[rgb(var(--n-crit))]" />
                                            </Button>
                                        </div>
                                    </motion.div>
                                ))}
                        </div>

                        {/* Totals */}
                        <div className="flex items-center justify-between p-3 rounded-lg bg-[rgb(var(--n-accent))]/5 border border-[rgb(var(--n-accent))]/20">
                            <span className="text-sm font-medium text-[rgb(var(--n-text-0))]">
                                {t('workOrders.totalTime')}: {formatDuration(totalDuration)}
                            </span>
                            <span className="text-lg font-bold text-[rgb(var(--n-accent))]">
                                ${totalCost.toFixed(2)}
                            </span>
                        </div>
                    </div>
                )}
            </CardContent>

            <ConfirmDialog
                isOpen={deleteEntryId !== null}
                onClose={() => setDeleteEntryId(null)}
                onConfirm={() => {
                    if (deleteEntryId) onDelete(deleteEntryId);
                    setDeleteEntryId(null);
                }}
                title={t('workOrders.confirmDeleteTimeEntryTitle')}
                message={t('workOrders.confirmDeleteTimeEntry')}
                confirmText={t('common.delete')}
                isDestructive
            />
        </Card>
    );
}
