import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { useAuthStore } from '../store/authStore';
import { demoAPI, facilitiesAPI, facilityTypesAPI } from '../services/api';
import { queryKeys } from '../services/queryKeys';
import { useQuery } from '@tanstack/react-query';
import {
    Ship, ChevronRight, ChevronLeft, CheckCircle2,
    Loader2, Rocket, Database, Building2, Settings, Users,
    Sparkles,
} from 'lucide-react';
import NerythLogo from '../components/NerythLogo';
import toast from 'react-hot-toast';
import { useForm } from 'react-hook-form';

const STEPS = [
    { id: 'welcome', title: 'Welcome', icon: Sparkles },
    { id: 'facility', title: 'Your First Facility', icon: Ship },
    { id: 'settings', title: 'Preferences', icon: Settings },
    { id: 'team', title: 'Your Team', icon: Users },
    { id: 'done', title: 'Ready!', icon: Rocket },
];

interface FacilityForm {
    name: string;
    identifier: string;
    facilityTypeId: string;
    flag: string;
}

export default function Onboarding() {
    const navigate = useNavigate();
    const user = useAuthStore((s) => s.user);
    const [currentStep, setCurrentStep] = useState(0);
    const [isLoading, setIsLoading] = useState(false);
    const [seedingDemo, setSeedingDemo] = useState(false);
    const [facilityCreated, setFacilityCreated] = useState(false);

    const { register, handleSubmit, formState: { errors } } = useForm<FacilityForm>();

    // Load facility types for step 2
    const { data: facilityTypesData } = useQuery({
        queryKey: queryKeys.facilities.types(),
        queryFn: facilityTypesAPI.getAll,
        enabled: currentStep >= 1,
    });
    const facilityTypes = facilityTypesData?.data || [];

    const next = () => setCurrentStep((s) => Math.min(s + 1, STEPS.length - 1));
    const prev = () => setCurrentStep((s) => Math.max(s - 1, 0));

    // Create first facility
    const onCreateFacility = async (data: FacilityForm) => {
        setIsLoading(true);
        try {
            await facilitiesAPI.create(data);
            setFacilityCreated(true);
            toast.success('Facility created!');
            next();
        } catch (error: any) {
            toast.error(error.response?.data?.error || 'Could not create facility');
        } finally {
            setIsLoading(false);
        }
    };

    // Seed demo data
    const handleSeedDemo = async () => {
        setSeedingDemo(true);
        try {
            const result = await demoAPI.seedDemoData();
            toast.success(`Demo data loaded! ${result.data?.facilities || 2} facilities, ${result.data?.parts || 6} parts created.`);
        } catch (error: any) {
            const msg = error.response?.data?.error || 'Could not load demo data';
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
            toast.success('Setup complete! Redirecting to dashboard...');
            navigate('/');
        } catch {
            // Even if API fails, navigate to dashboard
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
                <div className="max-w-3xl mx-auto px-6 py-4 flex items-center justify-between">
                    <div className="flex items-center gap-3">
                        <div className="w-8 h-8 rounded-xl flex items-center justify-center"
                             style={{ background: 'linear-gradient(135deg, #1560B5, #1C6FD4)', boxShadow: '0 0 10px rgba(28,111,212,0.40)' }}>
                            <NerythLogo size={18} />
                        </div>
                        <span className="font-semibold text-n-text">Neryth</span>
                    </div>
                    <button
                        onClick={() => navigate('/')}
                        className="text-xs text-n-muted hover:text-n-text-sub transition-colors duration-200"
                    >
                        Skip →
                    </button>
                </div>
            </div>

            {/* Steps indicator */}
            <div className="max-w-3xl mx-auto w-full px-6 pt-8 pb-4">
                <div className="flex items-center justify-between">
                    {STEPS.map((step, i) => (
                        <div key={step.id} className="flex items-center">
                            <div className={`
                                flex items-center justify-center w-8 h-8 rounded-full text-sm font-medium transition-all duration-200
                                ${i < currentStep
                                    ? 'bg-n-ok text-white'
                                    : i === currentStep
                                        ? 'bg-n-accent text-white ring-4 ring-n-accent/20'
                                        : 'bg-n-panel-alt text-n-muted'
                                }
                            `}>
                                {i < currentStep ? <CheckCircle2 size={16} /> : i + 1}
                            </div>
                            {i < STEPS.length - 1 && (
                                <div className={`
                                    h-0.5 w-8 sm:w-16 mx-1.5 transition-colors duration-200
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
                <div className="w-full max-w-xl">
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
                                        Welcome, {user?.name}!
                                    </h2>
                                    <p className="text-n-muted text-sm leading-relaxed max-w-md mx-auto mb-8">
                                        Let's set up your system in a few steps. Create your first facility and start maintenance management right away.
                                    </p>
                                    <button onClick={next} className="btn-accent px-8 py-2.5 text-sm font-medium">
                                        Let's Start
                                        <ChevronRight size={16} className="ml-1" />
                                    </button>
                                </div>
                            )}

                            {/* Step 1: First Facility */}
                            {currentStep === 1 && (
                                <div className="bg-n-panel border border-n-border rounded-lg shadow-dropdown p-8">
                                    <div className="flex items-center gap-3 mb-6">
                                        <div className="w-10 h-10 rounded-lg bg-n-panel-alt flex items-center justify-center">
                                            <Ship size={20} className="text-n-accent" />
                                        </div>
                                        <div>
                                            <h2 className="text-lg font-bold text-n-text">Add Your First Facility</h2>
                                            <p className="text-xs text-n-muted">Ship, yacht, or onshore facility</p>
                                        </div>
                                    </div>

                                    {facilityCreated ? (
                                        <div className="text-center py-8">
                                            <CheckCircle2 size={48} className="text-n-ok mx-auto mb-3" />
                                            <p className="text-n-text-sub font-medium">Facility created!</p>
                                            <button onClick={next} className="btn-accent mt-4 px-6 py-2 text-sm">
                                                Continue <ChevronRight size={16} className="ml-1" />
                                            </button>
                                        </div>
                                    ) : (
                                        <form onSubmit={handleSubmit(onCreateFacility)} className="space-y-4">
                                            <div>
                                                <label className="label">Facility Name</label>
                                                <input
                                                    type="text"
                                                    {...register('name', { required: 'Facility name is required' })}
                                                    className="input"
                                                    placeholder="MV Marmara Star"
                                                />
                                                {errors.name && <p className="text-xs text-n-crit mt-1">{errors.name.message}</p>}
                                            </div>
                                            <div className="grid grid-cols-2 gap-4">
                                                <div>
                                                    <label className="label">Identifier (IMO / ID)</label>
                                                    <input
                                                        type="text"
                                                        {...register('identifier')}
                                                        className="input"
                                                        placeholder="IMO-1234567"
                                                    />
                                                </div>
                                                <div>
                                                    <label className="label">Flag</label>
                                                    <input
                                                        type="text"
                                                        {...register('flag')}
                                                        className="input"
                                                        placeholder="Turkey"
                                                    />
                                                </div>
                                            </div>
                                            <div>
                                                <label className="label">Facility Type</label>
                                                <select {...register('facilityTypeId', { required: 'Select a facility type' })} className="input">
                                                    <option value="">Select</option>
                                                    {facilityTypes.map((ft: any) => (
                                                        <option key={ft.id} value={ft.id}>{ft.name}</option>
                                                    ))}
                                                </select>
                                                {errors.facilityTypeId && <p className="text-xs text-n-crit mt-1">{errors.facilityTypeId.message}</p>}
                                            </div>
                                            <div className="flex gap-3 pt-2">
                                                <button type="button" onClick={prev} className="btn-outline px-4 py-2 text-sm flex items-center gap-1">
                                                    <ChevronLeft size={16} /> Back
                                                </button>
                                                <button type="submit" disabled={isLoading} className="btn-accent flex-1 py-2 text-sm">
                                                    {isLoading ? <Loader2 size={16} className="animate-spin mr-2" /> : null}
                                                    Create Facility
                                                </button>
                                                <button type="button" onClick={next} className="text-xs text-n-muted hover:text-n-text-sub py-2 px-3">
                                                    Skip →
                                                </button>
                                            </div>
                                        </form>
                                    )}
                                </div>
                            )}

                            {/* Step 2: Settings / Terminology */}
                            {currentStep === 2 && (
                                <div className="bg-n-panel border border-n-border rounded-lg shadow-dropdown p-8">
                                    <div className="flex items-center gap-3 mb-6">
                                        <div className="w-10 h-10 rounded-lg bg-n-panel-alt flex items-center justify-center">
                                            <Settings size={20} className="text-n-accent" />
                                        </div>
                                        <div>
                                            <h2 className="text-lg font-bold text-n-text">Preferences</h2>
                                            <p className="text-xs text-n-muted">You can change this later from Settings</p>
                                        </div>
                                    </div>

                                    <div className="space-y-4">
                                        <div className="p-4 bg-n-panel-alt rounded-lg">
                                            <p className="text-sm font-medium text-n-text-sub mb-1">Terminology</p>
                                            <p className="text-xs text-n-muted">
                                                You can use custom terms like "Ship" instead of "Facility", "Equipment" instead of "Part". You can configure this later from the Settings menu.
                                            </p>
                                        </div>
                                        <div className="p-4 bg-n-panel-alt rounded-lg">
                                            <p className="text-sm font-medium text-n-text-sub mb-1">Maintenance Types</p>
                                            <p className="text-xs text-n-muted">
                                                Periodic Maintenance, Troubleshooting, Overhaul, Emergency Response, and Inspection types were auto-created. You can change them at any time.
                                            </p>
                                        </div>
                                        <div className="p-4 bg-n-panel-alt rounded-lg">
                                            <p className="text-sm font-medium text-n-text-sub mb-1">Ranks</p>
                                            <p className="text-xs text-n-muted">
                                                Chief Engineer (approval authorized), 2nd Engineer, 3rd Engineer, and ETO ranks are ready. You can add new ranks from the Personnel menu.
                                            </p>
                                        </div>
                                    </div>

                                    <div className="flex gap-3 pt-6">
                                        <button onClick={prev} className="btn-outline px-4 py-2 text-sm flex items-center gap-1">
                                            <ChevronLeft size={16} /> Back
                                        </button>
                                        <button onClick={next} className="btn-accent flex-1 py-2 text-sm">
                                            Continue <ChevronRight size={16} className="ml-1" />
                                        </button>
                                    </div>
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
                                            <h2 className="text-lg font-bold text-n-text">Invite Your Team</h2>
                                            <p className="text-xs text-n-muted">You can skip this step if you wish</p>
                                        </div>
                                    </div>

                                    <div className="p-5 bg-n-panel-alt rounded-lg text-center">
                                        <Users size={32} className="text-n-muted/40 mx-auto mb-3" />
                                        <p className="text-sm text-n-text-sub mb-1">
                                            You can add team members from the Personnel menu.
                                        </p>
                                        <p className="text-xs text-n-muted">
                                            You can assign ranks and facilities to each user, apply role-based authorization.
                                        </p>
                                    </div>

                                    <div className="flex gap-3 pt-6">
                                        <button onClick={prev} className="btn-outline px-4 py-2 text-sm flex items-center gap-1">
                                            <ChevronLeft size={16} /> Back
                                        </button>
                                        <button onClick={next} className="btn-accent flex-1 py-2 text-sm">
                                            Continue <ChevronRight size={16} className="ml-1" />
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
                                        Everything is Ready!
                                    </h2>
                                    <p className="text-n-muted text-sm leading-relaxed max-w-md mx-auto mb-8">
                                        Your system is ready. Go to the dashboard now or load demo data to explore the system.
                                    </p>

                                    {/* Demo data option */}
                                    <div className="bg-n-panel-alt border border-n-border rounded-lg p-5 mb-6">
                                        <div className="flex items-center justify-center gap-2 mb-2">
                                            <Database size={16} className="text-n-accent" />
                                            <span className="text-sm font-medium text-n-text">Load Demo Data</span>
                                        </div>
                                        <p className="text-xs text-n-text-sub mb-3">
                                            Load sample facilities, equipment, maintenance records, and work orders to explore the system.
                                        </p>
                                        <button
                                            onClick={handleSeedDemo}
                                            disabled={seedingDemo}
                                            className="btn-outline text-sm px-5 py-2"
                                        >
                                            {seedingDemo ? (
                                                <>
                                                    <Loader2 size={14} className="animate-spin mr-2" />
                                                    Loading...
                                                </>
                                            ) : (
                                                <>
                                                    <Database size={14} className="mr-2" />
                                                    Load Demo Data
                                                </>
                                            )}
                                        </button>
                                    </div>

                                    <div className="flex gap-3">
                                        <button onClick={prev} className="btn-outline px-4 py-2.5 text-sm flex items-center gap-1">
                                            <ChevronLeft size={16} /> Back
                                        </button>
                                        <button
                                            onClick={handleComplete}
                                            disabled={isLoading}
                                            className="btn-accent flex-1 py-2.5 text-sm font-medium"
                                        >
                                            {isLoading ? (
                                                <Loader2 size={16} className="animate-spin mr-2" />
                                            ) : (
                                                <Building2 size={16} className="mr-2" />
                                            )}
                                            Go to Dashboard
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
