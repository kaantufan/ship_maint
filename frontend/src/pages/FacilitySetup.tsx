import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { motion, AnimatePresence } from 'framer-motion';
import toast from 'react-hot-toast';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  CircleNotch as Loader2,
  Buildings as Building2,
} from '@phosphor-icons/react';
import { facilitiesAPI } from '../services/api';
import { useFacilityStore } from '../store/facilityStore';
import SectorPicker from '../components/SectorPicker';
import SectorPresetPreview from '../components/facilities/SectorPresetPreview';
import { cn } from '../lib/utils';

interface FacilityDetailsForm {
  name: string;
  identifier: string;
  flag: string;
}

// Step keys — resolved to translated labels inside component
const STEP_KEYS = ['sector', 'details', 'review'] as const;

function formatSectorName(key: unknown): string {
  if (typeof key !== 'string') return String(key || '');
  return key
    .replace(/_/g, ' ')
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

const slideVariants = {
  enter: (direction: number) => ({
    x: direction > 0 ? 80 : -80,
    opacity: 0,
  }),
  center: { x: 0, opacity: 1 },
  exit: (direction: number) => ({
    x: direction > 0 ? -80 : 80,
    opacity: 0,
  }),
};

export default function FacilitySetup() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const setCurrentFacility = useFacilityStore((s) => s.setCurrentFacility);
  const STEPS = STEP_KEYS.map(k => t(`facilitySetup.steps.${k}`));

  const [step, setStep] = useState(0);
  const [direction, setDirection] = useState(1);
  const [selectedSector, setSelectedSector] = useState<string | null>(null);

  const {
    register,
    handleSubmit,
    getValues,
    watch,
    formState: { errors },
  } = useForm<FacilityDetailsForm>({
    defaultValues: { name: '', identifier: '', flag: '' },
    mode: 'onChange',
  });

  // Subscribe to name changes so the "Next" button reactively enables/disables
  // as the user types. getValues() alone does not trigger re-render.
  const watchedName = watch('name');

  const createMutation = useMutation({
    mutationFn: (payload: {
      name: string;
      identifier?: string;
      flag?: string;
      sector: string;
    }) => facilitiesAPI.create(payload),
    onSuccess: (data) => {
      const facility = data?.data ?? data;
      toast.success(t('facilitySetup.createdSuccess'));
      setCurrentFacility({
        id: facility.id,
        name: facility.name,
        sector: facility.sector ?? selectedSector ?? 'DEFAULT',
      });
      navigate('/');
    },
    onError: (error: any) => {
      toast.error(
        error.response?.data?.error?.message ??
          error.response?.data?.error ??
          t('facilitySetup.createError')
      );
    },
  });

  const goNext = () => {
    setDirection(1);
    setStep((s) => Math.min(s + 1, STEPS.length - 1));
  };

  const goBack = () => {
    setDirection(-1);
    setStep((s) => Math.max(s - 1, 0));
  };

  const handleDetailsNext = handleSubmit(() => goNext());

  const handleCreate = () => {
    const values = getValues();
    createMutation.mutate({
      name: values.name,
      identifier: values.identifier?.trim() || undefined,
      flag: values.flag?.trim() || undefined,
      sector: selectedSector ?? 'DEFAULT',
    });
  };

  const canProceedFromStep = (s: number) => {
    if (s === 0) return !!selectedSector;
    if (s === 1) return !!watchedName?.trim();
    return true;
  };

  return (
    <div className="max-w-2xl mx-auto space-y-8">
      <div>
        <h1 className="page-title">{t('facilitySetup.title')}</h1>
        <p className="page-subtitle">{t('facilitySetup.subtitle')}</p>
      </div>

      {/* Step Indicator */}
      <div className="flex items-center gap-2">
        {STEPS.map((label, i) => (
          <div key={label} className="flex items-center gap-2 flex-1">
            <div
              className={cn(
                'w-8 h-8 rounded-full flex items-center justify-center text-xs font-bold flex-shrink-0 transition-colors',
                i < step
                  ? 'bg-n-ok text-white'
                  : i === step
                    ? 'bg-[rgb(var(--n-accent))] text-white'
                    : 'bg-n-panel-alt text-n-muted border border-n-border'
              )}
            >
              {i < step ? <Check size={14} /> : i + 1}
            </div>
            <span
              className={cn(
                'text-sm font-medium hidden sm:block',
                i === step ? 'text-n-text' : 'text-n-muted'
              )}
            >
              {label}
            </span>
            {i < STEPS.length - 1 && (
              <div
                className={cn(
                  'flex-1 h-px',
                  i < step ? 'bg-n-ok' : 'bg-n-border'
                )}
              />
            )}
          </div>
        ))}
      </div>

      {/* Step Content */}
      <div className="bg-n-panel border border-n-border rounded-xl p-6 min-h-[360px] relative overflow-hidden">
        <AnimatePresence mode="wait" custom={direction}>
          {step === 0 && (
            <motion.div
              key="step-0"
              custom={direction}
              variants={slideVariants}
              initial="enter"
              animate="center"
              exit="exit"
              transition={{ duration: 0.25, ease: 'easeInOut' }}
              className="space-y-5"
            >
              <div>
                <h2 className="text-lg font-semibold text-n-text mb-1">
                  {t('facilitySetup.chooseSector')}
                </h2>
                <p className="text-sm text-n-muted mb-5">
                  {t('facilitySetup.chooseSectorDesc')}
                </p>
                <div data-tour-step="sector">
                  <SectorPicker
                    selectedSector={selectedSector}
                    onSelect={setSelectedSector}
                  />
                </div>
              </div>

              {/* Sector Preset Preview */}
              <AnimatePresence mode="wait">
                {selectedSector && (
                  <motion.div
                    initial={{ opacity: 0, y: 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -10 }}
                    transition={{ duration: 0.2 }}
                  >
                    <SectorPresetPreview sector={selectedSector} />
                  </motion.div>
                )}
              </AnimatePresence>
            </motion.div>
          )}

          {step === 1 && (
            <motion.div
              key="step-1"
              custom={direction}
              variants={slideVariants}
              initial="enter"
              animate="center"
              exit="exit"
              transition={{ duration: 0.25, ease: 'easeInOut' }}
            >
              <h2 className="text-lg font-semibold text-n-text mb-1">
                {t('facilitySetup.facilityDetails')}
              </h2>
              <p className="text-sm text-n-muted mb-5">
                {t('facilitySetup.facilityDetailsDesc')}
              </p>
              <div className="space-y-4">
                <div>
                  <label className="label">{t('facilitySetup.facilityName')} *</label>
                  <input
                    {...register('name', {
                      required: t('facilitySetup.facilityNameRequired'),
                    })}
                    className="input"
                    placeholder={t('facilitySetup.facilityNamePlaceholder')}
                  />
                  {errors.name && (
                    <p className="text-sm text-n-crit mt-1">
                      {errors.name.message}
                    </p>
                  )}
                </div>
                <div>
                  <label className="label">{t('facilitySetup.identifier')}</label>
                  <input
                    {...register('identifier')}
                    className="input"
                    placeholder={t('facilitySetup.identifierPlaceholder')}
                  />
                </div>
                <div>
                  <label className="label">{t('facilitySetup.flagLocation')}</label>
                  <input
                    {...register('flag')}
                    className="input"
                    placeholder={t('facilitySetup.flagLocationPlaceholder')}
                  />
                </div>
              </div>
            </motion.div>
          )}

          {step === 2 && (
            <motion.div
              key="step-2"
              custom={direction}
              variants={slideVariants}
              initial="enter"
              animate="center"
              exit="exit"
              transition={{ duration: 0.25, ease: 'easeInOut' }}
              className="space-y-5"
            >
              <div>
                <h2 className="text-lg font-semibold text-n-text mb-1">
                  {t('facilitySetup.reviewConfirm')}
                </h2>
                <p className="text-sm text-n-muted mb-5">
                  {t('facilitySetup.reviewConfirmDesc')}
                </p>
              </div>

              <div className="space-y-4">
                {/* Main Review Card */}
                <div className="bg-n-panel-alt rounded-lg p-4 space-y-3 border border-n-border">
                  <div className="flex items-center gap-3">
                    <div
                      className="w-12 h-12 rounded-xl flex items-center justify-center"
                      style={{
                        background: 'rgba(6, 182, 212, 0.12)',
                        border: '1px solid rgba(6, 182, 212, 0.18)',
                      }}
                    >
                      <Building2 size={22} className="text-n-accent" />
                    </div>
                    <div>
                      <p className="text-base font-semibold text-n-text">
                        {getValues('name') || t('common.untitled')}
                      </p>
                      <span className="inline-block text-xs font-medium px-2 py-0.5 rounded-full bg-[rgb(var(--n-accent))]/10 text-[rgb(var(--n-accent))] mt-0.5">
                        {formatSectorName(selectedSector ?? 'DEFAULT')}
                      </span>
                    </div>
                  </div>

                  <div
                    className="border-t border-n-border pt-3 grid grid-cols-2 gap-4 text-sm"
                  >
                    <div>
                      <p className="text-n-muted text-xs uppercase tracking-wider font-semibold">
                        {t('facilitySetup.identifier')}
                      </p>
                      <p className="text-n-text mt-0.5">
                        {getValues('identifier')?.trim() || '—'}
                      </p>
                    </div>
                    <div>
                      <p className="text-n-muted text-xs uppercase tracking-wider font-semibold">
                        {t('facilitySetup.flagLocation')}
                      </p>
                      <p className="text-n-text mt-0.5">
                        {getValues('flag')?.trim() || '—'}
                      </p>
                    </div>
                  </div>
                </div>

                {/* Sector Preset Summary */}
                <SectorPresetPreview sector={selectedSector} variant="compact" />
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* Navigation Buttons */}
      <div className="flex items-center justify-between">
        <button
          type="button"
          onClick={step === 0 ? () => navigate(-1) : goBack}
          className="btn-outline inline-flex items-center gap-2"
        >
          <ArrowLeft size={16} />
          {step === 0 ? t('facilitySetup.cancel') : t('facilitySetup.back')}
        </button>

        {step < STEPS.length - 1 ? (
          <button
            type="button"
            onClick={step === 1 ? handleDetailsNext : goNext}
            disabled={!canProceedFromStep(step)}
            className={cn(
              'btn-accent inline-flex items-center gap-2',
              !canProceedFromStep(step) && 'opacity-50 cursor-not-allowed'
            )}
          >
            {t('facilitySetup.next')}
            <ArrowRight size={16} />
          </button>
        ) : (
          <button
            type="button"
            onClick={handleCreate}
            disabled={createMutation.isPending}
            className="btn-accent inline-flex items-center gap-2"
          >
            {createMutation.isPending ? (
              <Loader2 size={16} className="animate-spin" />
            ) : (
              <Check size={16} />
            )}
            {t('facilitySetup.createFacility')}
          </button>
        )}
      </div>
    </div>
  );
}