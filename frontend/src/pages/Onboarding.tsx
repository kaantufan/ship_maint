import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { useAuthStore } from '../store/authStore';
import { useFacilityStore } from '../store/facilityStore';
import { useTerminology } from '../hooks/useTerminology';
import { demoAPI, facilitiesAPI } from '../services/api';
import SectorPicker from '../components/SectorPicker';
import {
    CaretRight as ChevronRight, CaretLeft as ChevronLeft, CheckCircle as CheckCircle2,
    CircleNotch as Loader2, Rocket, Database, Buildings as Building2, GearSix as Settings, Users,
    Sparkle as Sparkles,
} from '@phosphor-icons/react';
import NerythLogo from '../components/NerythLogo';
import toast from 'react-hot-toast';
import { useForm } from 'react-hook-form';

const STEP_ICONS = [Sparkles, Building2, Building2, Users, Rocket];
const STEP_IDS = ['welcome', 'sector', 'facility', 'team', 'done'];

interface FacilityForm {
    name: string;
    identifier: string;
    flag: string;
}

export default function Onboarding() {
    const navigate = useNavigate();
    const { t: i18t } = useTranslation();
    const t = useTerminology();
    const user = useAuthStore((s) => s.user);
    const setCurrentFacility = useFacilityStore((s) => s.setCurrentFacility);
    const STEPS = i18t('onboarding.steps.welcome|sector|firstFacility|team|done')
        .split('|')
        .map((title: string, i: number) => ({ id: STEP_IDS[i], title: title.trim(), icon: STEP_ICONS[i] }));
    const [currentStep, setCurrentStep] = useState(0);
    const [isLoading, setIsLoading] = useState(false);
    const [seedingDemo, setSeedingDemo] = useState(false);
    const [facilityCreated, setFacilityCreated] = useState(false);
    const [selectedSector, setSelectedSector] = useState<string | null>(null);

    const { register, handleSubmit, formState: { errors } } = useForm<FacilityForm>();

    const next = () => setCurrentStep((s) => Math.min(s + 1, STEPS.length - 1));
    const prev = () => setCurrentStep((s) => Math.max(s - 1, 0));

    // Create first facility with selected sector
    const onCreateFacility = async (data: FacilityForm) => {
        setIsLoading(true);
        try {
            const result = await facilitiesAPI.create({
                ...data,
                sector: selectedSector || 'DEFAULT',
            });
            const facility = result.data;
            setCurrentFacility({
                id: facility.id,
                name: facility.name,
                sector: facility.sector || 'DEFAULT',
                slaEnabled: false,
                isActive: true,
                isDeleted: false,
            });
            setFacilityCreated(true);
            toast.success(i18t('onboarding.facilityCreated'));
            next();
        } catch (error: any) {
            toast.error(error.response?.data?.error || i18t('onboarding.createFacilityFailed'));
        } finally {
            setIsLoading(false);
        }
    };

    // Seed demo data
    const handleSeedDemo = async () => {
        setSeedingDemo(true);
        try {
            const result = await demoAPI.seedDemoData();
            toast.success(i18t('onboarding.demoLoaded', {
                facilities: result.data?.facilities || 2,
                parts: result.data?.parts || 6,
            }));
        } catch (error: any) {
            const msg = error.response?.data?.error || i18t('onboarding.demoLoadFailed');
            toast.error(msg);
        } finally {
            setSeedingDemo(false);
        }
    };

    // Complete onboarding
    const handleComplete = async () => {
        setIsLoading(true);
        try {
            await demoAPI.completeOnboarding();
            toast.success(i18t('onboarding.setupComplete'));
            navigate('/');
        } catch {
            navigate('/');
        } finally {
            setIsLoading(false);
        }
    };

    const slideVariants = {
        enter: (direction: number) => ({ x: direction > 0 ? 100 : -100, opacity: 0 }),
        center: { x: 0, opacity: 1 },
        exit: (direction: number) => ({ x: direction > 0 ? -100 : 100, opacity: 0 }),
    };

    return (
        <div className="min-h-screen bg-n-panel-alt flex flex-col">
            {/* Header */}
            <div className="border-b border-n-border bg-n-panel">
                <div className="max-w-4xl mx-auto px-6 py-4 flex items-center justify-between">
                    <div className="flex items-center gap-3">
                        <div className="w-8 h-8 rounded-card flex items-center justify-center bg-n-accent text-[rgb(var(--n-on-accent))]"
                             style={{ boxShadow: 'none' }}>
                            <NerythLogo size={18} />
                        </div>
                        <span className="font-semibold text-n-text">Neryth</span>
                    </div>
                    <button
                        onClick={() => navigate('/')}
                        className="text-xs text-n-muted hover:text-n-text-sub transition-colors duration-200"
                    >
                        {i18t('onboarding.skip')}
                    </button>
                </div>
            </div>

            {/* Steps indicator */}
            <div className="max-w-4xl mx-auto w-full px-6 pt-8 pb-4">
                <div className="flex items-center justify-between">
                    {STEPS.map((step, i) => (
                        <div key={step.id} className="flex items-center">
                            <div className={`
                                flex items-center justify-center w-8 h-8 rounded-full text-sm font-medium transition-all duration-200
                                ${i < currentStep
                                    ? 'bg-[rgb(var(--n-ok-strong))] text-[rgb(var(--n-on-ok))]'
                                    : i === currentStep
                                        ? 'bg-n-accent text-[rgb(var(--n-on-accent))] ring-4 ring-n-accent/20'
                                        : 'bg-n-panel-alt text-n-muted'
                                }
                            `}>
                                {i < currentStep ? <CheckCircle2 size={16} /> : i + 1}
                            </div>
                            {i < STEPS.length - 1 && (
                                <div className={`
                                    h-0.5 w-6 sm:w-12 mx-1 transition-colors duration-200
                                    ${i < currentStep ? 'bg-n-ok' : 'bg-n-panel-alt'}
                                `} />
                            )}
                        </div>
                    ))}
                </div>
                <div className="flex items-center justify-between mt-2">
                    {STEPS.map((step, i) => (
                        <span key={step.id} className={`text-[10px] sm:text-xs whitespace-nowrap ${
                            i === currentStep ? 'text-n-accent font-medium' : 'text-n-muted'
                        }`}>
                            {step.title}
                        </span>
                    ))}
                </div>
            </div>

            {/* Step Content */}
            <div className="flex-1 flex items-start justify-center px-6 pb-12">
                <div className="w-full max-w-2xl">
                    <AnimatePresence mode="wait" custom={1}>
                        <motion.div
                            key={currentStep}
                            custom={1}
                            variants={slideVariants}
                            initial="enter"
                            animate="center"
                            exit="exit"
                            transition={{ duration: 0.2, ease: [0.4, 0, 0.2, 1] }}
                        >
                            {/* Step 0: Welcome */}
                            {currentStep === 0 && (
                                <div className="bg-n-panel border border-n-border rounded-lg shadow-dropdown p-8 text-center">
                                    <div className="w-16 h-16 rounded-lg bg-n-panel-alt flex items-center justify-center mx-auto mb-6">
                                        <Sparkles size={28} className="text-n-accent" />
                                    </div>
                                    <h2 className="text-2xl font-bold text-n-text mb-3">
                                        {i18t('onboarding.welcomeUser', { name: user?.name })}
                                    </h2>
                                    <p className="text-n-muted text-sm leading-relaxed max-w-md mx-auto mb-8">
                                        {i18t('onboarding.welcomeSubtitle')}
                                    </p>
                                    <button onClick={next} className="btn-accent px-8 py-2.5 text-sm font-medium">
                                        {i18t('onboarding.letsStart')}
                                        <ChevronRight size={16} className="ml-1" />
                                    </button>
                                </div>
                            )}

                            {/* Step 1: Sector Selection */}
                            {currentStep === 1 && (
                                <div className="bg-n-panel border border-n-border rounded-lg shadow-dropdown p-8">
                                    <div className="flex items-center gap-3 mb-6">
                                        <div className="w-10 h-10 rounded-lg bg-n-panel-alt flex items-center justify-center">
                                            <Building2 size={20} className="text-n-accent" />
                                        </div>
                                        <div>
                                            <h2 className="text-lg font-bold text-n-text">{i18t('onboarding.chooseSector')}</h2>
                                            <p className="text-xs text-n-muted">{i18t('onboarding.chooseSectorDesc')}</p>
                                        </div>
                                    </div>

                                    <SectorPicker
                                        selectedSector={selectedSector}
                                        onSelect={setSelectedSector}
                                    />

                                    <div className="flex gap-3 pt-6">
                                        <button onClick={prev} className="btn-outline px-4 py-2 text-sm flex items-center gap-1">
                                            <ChevronLeft size={16} /> {i18t('common.back')}
                                        </button>
                                        <button
                                            onClick={next}
                                            disabled={!selectedSector}
                                            className="btn-accent flex-1 py-2 text-sm disabled:opacity-50"
                                        >
                                            {i18t('onboarding.continue')} <ChevronRight size={16} className="ml-1" />
                                        </button>
                                    </div>
                                </div>
                            )}

                            {/* Step 2: Facility Details */}
                            {currentStep === 2 && (
                                <div className="bg-n-panel border border-n-border rounded-lg shadow-dropdown p-8">
                                    <div className="flex items-center gap-3 mb-6">
                                        <div className="w-10 h-10 rounded-lg bg-n-panel-alt flex items-center justify-center">
                                            <Building2 size={20} className="text-n-accent" />
                                        </div>
                                        <div>
                                            <h2 className="text-lg font-bold text-n-text">{i18t('onboarding.createFirstFacility')}</h2>
                                            <p className="text-xs text-n-muted">
                                                {i18t('onboarding.sectorLabel')} <span className="text-n-accent font-medium">{selectedSector?.replace(/_/g, ' ')}</span>
                                            </p>
                                        </div>
                                    </div>

                                    {facilityCreated ? (
                                        <div className="text-center py-8">
                                            <CheckCircle2 size={48} className="text-n-ok mx-auto mb-3" />
                                            <p className="text-n-text-sub font-medium">{i18t('onboarding.facilityCreated')}</p>
                                            <button onClick={next} className="btn-accent mt-4 px-6 py-2 text-sm">
                                                {i18t('onboarding.continue')} <ChevronRight size={16} className="ml-1" />
                                            </button>
                                        </div>
                                    ) : (
                                        <form onSubmit={handleSubmit(onCreateFacility)} className="space-y-4">
                                            <div>
                                                <label className="label">{i18t('facilitySetup.facilityName')}</label>
                                                <input
                                                    type="text"
                                                    {...register('name', { required: i18t('facilities.nameRequired', { facility: t.facility }) })}
                                                    className="input"
                                                    placeholder={i18t('onboarding.facilityNamePlaceholder')}
                                                />
                                                {errors.name && <p className="text-xs text-n-crit mt-1">{errors.name.message}</p>}
                                            </div>
                                            <div className="grid grid-cols-2 gap-4">
                                                <div>
                                                    <label className="label">{i18t('onboarding.identifierOptional')}</label>
                                                    <input
                                                        type="text"
                                                        {...register('identifier')}
                                                        className="input"
                                                        placeholder="IMO-1234567"
                                                    />
                                                </div>
                                                <div>
                                                    <label className="label">{i18t('common.flagLocation')}</label>
                                                    <input
                                                        type="text"
                                                        {...register('flag')}
                                                        className="input"
                                                        placeholder={i18t('onboarding.flagPlaceholder')}
                                                    />
                                                </div>
                                            </div>
                                            <div className="flex gap-3 pt-2">
                                                <button type="button" onClick={prev} className="btn-outline px-4 py-2 text-sm flex items-center gap-1">
                                                    <ChevronLeft size={16} /> {i18t('common.back')}
                                                </button>
                                                <button type="submit" disabled={isLoading} className="btn-accent flex-1 py-2 text-sm">
                                                    {isLoading ? <Loader2 size={16} className="animate-spin mr-2" /> : null}
                                                    {i18t('facilities.create')}
                                                </button>
                                            </div>
                                        </form>
                                    )}
                                </div>
                            )}

                            {/* Step 3: Team */}
                            {currentStep === 3 && (
                                <div className="bg-n-panel border border-n-border rounded-lg shadow-dropdown p-8">
                                    <div className="flex items-center gap-3 mb-6">
                                        <div className="w-10 h-10 rounded-lg bg-n-warn/10 flex items-center justify-center">
                                            <Users size={20} className="text-n-warn" />
                                        </div>
                                        <div>
                                            <h2 className="text-lg font-bold text-n-text">{i18t('onboarding.inviteTeam')}</h2>
                                            <p className="text-xs text-n-muted">{i18t('onboarding.canSkipStep')}</p>
                                        </div>
                                    </div>

                                    <div className="space-y-3">
                                        <div className="p-4 bg-n-panel-alt rounded-lg">
                                            <p className="text-sm font-medium text-n-text-sub mb-1">{i18t('onboarding.sectorDefaultsLoaded')}</p>
                                            <p className="text-xs text-n-muted">
                                                {i18t('onboarding.sectorDefaultsDesc')}
                                            </p>
                                        </div>
                                        <div className="p-4 bg-n-panel-alt rounded-lg">
                                            <p className="text-sm font-medium text-n-text-sub mb-1">{i18t('onboarding.addTeamMembers')}</p>
                                            <p className="text-xs text-n-muted">
                                                {i18t('onboarding.addTeamMembersDesc')}
                                            </p>
                                        </div>
                                    </div>

                                    <div className="flex gap-3 pt-6">
                                        <button onClick={prev} className="btn-outline px-4 py-2 text-sm flex items-center gap-1">
                                            <ChevronLeft size={16} /> {i18t('common.back')}
                                        </button>
                                        <button onClick={next} className="btn-accent flex-1 py-2 text-sm">
                                            {i18t('onboarding.continue')} <ChevronRight size={16} className="ml-1" />
                                        </button>
                                    </div>
                                </div>
                            )}

                            {/* Step 4: Done */}
                            {currentStep === 4 && (
                                <div className="bg-n-panel border border-n-border rounded-lg shadow-dropdown p-8 text-center">
                                    <div className="w-16 h-16 rounded-lg bg-n-ok/10 flex items-center justify-center mx-auto mb-6">
                                        <Rocket size={28} className="text-n-ok" />
                                    </div>
                                    <h2 className="text-2xl font-bold text-n-text mb-3">
                                        {i18t('onboarding.everythingReady')}
                                    </h2>
                                    <p className="text-n-muted text-sm leading-relaxed max-w-md mx-auto mb-8">
                                        {i18t('onboarding.readyDesc')}
                                    </p>

                                    <div className="bg-n-panel-alt border border-n-border rounded-lg p-5 mb-6">
                                        <div className="flex items-center justify-center gap-2 mb-2">
                                            <Database size={16} className="text-n-accent" />
                                            <span className="text-sm font-medium text-n-text">{i18t('settings.demo.load')}</span>
                                        </div>
                                        <p className="text-xs text-n-text-sub mb-3">
                                            {i18t('onboarding.loadDemoDesc')}
                                        </p>
                                        <button
                                            onClick={handleSeedDemo}
                                            disabled={seedingDemo}
                                            className="btn-outline text-sm px-5 py-2"
                                        >
                                            {seedingDemo ? (
                                                <>
                                                    <Loader2 size={14} className="animate-spin mr-2" />
                                                    {i18t('common.loading')}
                                                </>
                                            ) : (
                                                <>
                                                    <Database size={14} className="mr-2" />
                                                    {i18t('settings.demo.load')}
                                                </>
                                            )}
                                        </button>
                                    </div>

                                    <div className="flex gap-3">
                                        <button onClick={prev} className="btn-outline px-4 py-2.5 text-sm flex items-center gap-1">
                                            <ChevronLeft size={16} /> {i18t('common.back')}
                                        </button>
                                        <button
                                            onClick={handleComplete}
                                            disabled={isLoading}
                                            className="btn-accent flex-1 py-2.5 text-sm font-medium"
                                        >
                                            {isLoading ? (
                                                <Loader2 size={16} className="animate-spin mr-2" />
                                            ) : (
                                                <Settings size={16} className="mr-2" />
                                            )}
                                            {i18t('welcome.goToDashboard')}
                                        </button>
                                    </div>
                                </div>
                            )}
                        </motion.div>
                    </AnimatePresence>
                </div>
            </div>
        </div>
    );
}
