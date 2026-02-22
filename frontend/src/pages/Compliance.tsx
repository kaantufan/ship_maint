import { useState, useMemo } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { complianceAPI, facilitiesAPI } from '../services/api';
import { queryKeys } from '../services/queryKeys';
import { useAuthStore, isAdmin } from '../store/authStore';
import {
    Shield, ShieldCheck, ShieldAlert, ShieldX, ChevronDown, ChevronRight,
    AlertTriangle, CheckCircle, XCircle, HelpCircle, MinusCircle,
    Building2, FileText, Filter, ClipboardList, Loader2
} from 'lucide-react';
import { format } from 'date-fns';
import { enUS } from 'date-fns/locale';
import { motion, AnimatePresence } from 'framer-motion';
import toast from 'react-hot-toast';

// ============================================
// Constants
// ============================================

const STATUS_CONFIG: Record<string, { label: string; color: string; bgClass: string; icon: any }> = {
    compliant: {
        label: 'Compliant',
        color: 'text-n-ok',
        bgClass: 'bg-n-ok/10 text-n-ok',
        icon: CheckCircle,
    },
    non_compliant: {
        label: 'Non-Compliant',
        color: 'text-n-crit',
        bgClass: 'bg-n-crit/10 text-n-crit',
        icon: XCircle,
    },
    partially_compliant: {
        label: 'Partially Compliant',
        color: 'text-n-warn',
        bgClass: 'bg-n-warn/10 text-n-warn',
        icon: AlertTriangle,
    },
    not_assessed: {
        label: 'Not Assessed',
        color: 'text-n-muted',
        bgClass: 'bg-n-panel-alt text-n-muted',
        icon: HelpCircle,
    },
    not_applicable: {
        label: 'Not Applicable',
        color: 'text-n-accent-light',
        bgClass: 'bg-n-accent/10 text-n-accent-light',
        icon: MinusCircle,
    },
};

const PRIORITY_CONFIG: Record<string, { label: string; color: string }> = {
    critical: { label: 'Critical', color: 'bg-n-crit/10 text-n-crit' },
    high: { label: 'High', color: 'bg-n-warn/10 text-n-warn' },
    medium: { label: 'Medium', color: 'bg-n-accent/10 text-n-accent-light' },
    low: { label: 'Low', color: 'bg-n-panel-alt text-n-muted' },
};

// ============================================
// Compliance Gauge Component
// ============================================

function ComplianceGauge({ score, size = 160 }: { score: number; size?: number }) {
    const radius = (size - 20) / 2;
    const circumference = 2 * Math.PI * radius;
    const strokeDashoffset = circumference - (score / 100) * circumference;

    const getColor = (s: number) => {
        if (s >= 80) return '#22c55e';
        if (s >= 60) return '#f59e0b';
        if (s >= 40) return '#f97316';
        return '#ef4444';
    };

    return (
        <div className="relative" style={{ width: size, height: size }}>
            <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
                <circle
                    cx={size / 2} cy={size / 2} r={radius}
                    fill="none" stroke="currentColor"
                    className="text-n-border"
                    strokeWidth="10"
                />
                <circle
                    cx={size / 2} cy={size / 2} r={radius}
                    fill="none" stroke={getColor(score)}
                    strokeWidth="10" strokeLinecap="round"
                    strokeDasharray={circumference}
                    strokeDashoffset={strokeDashoffset}
                    transform={`rotate(-90 ${size / 2} ${size / 2})`}
                    className="transition-all duration-200 ease-maritime"
                />
            </svg>
            <div className="absolute inset-0 flex flex-col items-center justify-center">
                <span className="text-3xl font-bold text-n-text">%{score}</span>
                <span className="text-xs text-n-muted">Compliance</span>
            </div>
        </div>
    );
}

// ============================================
// Check Row Component
// ============================================

function CheckRow({ check, onUpdate }: { check: any; onUpdate: (id: string, data: any) => void }) {
    const [expanded, setExpanded] = useState(false);
    const [editMode, setEditMode] = useState(false);
    const [form, setForm] = useState({
        status: check.status,
        evidence: check.evidence || '',
        notes: check.notes || '',
    });

    const statusCfg = STATUS_CONFIG[check.status] || STATUS_CONFIG.not_assessed;
    const priorityCfg = PRIORITY_CONFIG[check.priority] || PRIORITY_CONFIG.medium;
    const StatusIcon = statusCfg.icon;

    const handleSave = () => {
        const cleaned = { ...form, evidence: form.evidence?.trim() || undefined, notes: form.notes?.trim() || undefined };
        onUpdate(check.id, cleaned);
        setEditMode(false);
    };

    return (
        <div className="border-b border-n-border/40 last:border-b-0">
            <div
                className="flex items-center gap-3 px-4 py-3 cursor-pointer hover:bg-n-panel-alt transition-colors duration-200 ease-maritime"
                onClick={() => setExpanded(!expanded)}
            >
                {expanded ? (
                    <ChevronDown className="h-4 w-4 text-n-muted flex-shrink-0" />
                ) : (
                    <ChevronRight className="h-4 w-4 text-n-muted flex-shrink-0" />
                )}

                <StatusIcon className={`h-4 w-4 flex-shrink-0 ${statusCfg.color}`} />

                <span className="flex-1 text-sm text-n-text-sub">
                    {check.requirement}
                </span>

                <span className={`text-xs px-2.5 py-1 rounded-lg font-bold ${priorityCfg.color}`}>
                    {priorityCfg.label}
                </span>

                <span className={`text-xs px-2.5 py-1 rounded-lg font-bold ${statusCfg.bgClass}`}>
                    {statusCfg.label}
                </span>
            </div>

            <AnimatePresence>
                {expanded && (
                    <motion.div
                        initial={{ height: 0, opacity: 0 }}
                        animate={{ height: 'auto', opacity: 1 }}
                        exit={{ height: 0, opacity: 0 }}
                        className="overflow-hidden"
                    >
                        <div className="px-4 pb-4 pl-11 space-y-3">
                            {editMode ? (
                                <div className="space-y-3">
                                    <div>
                                        <label className="block text-xs font-medium text-n-muted mb-1">Status</label>
                                        <select
                                            value={form.status}
                                            onChange={(e) => setForm({ ...form, status: e.target.value })}
                                            className="select w-full sm:w-48"
                                        >
                                            {Object.entries(STATUS_CONFIG).map(([key, cfg]) => (
                                                <option key={key} value={key}>{cfg.label}</option>
                                            ))}
                                        </select>
                                    </div>
                                    <div>
                                        <label className="block text-xs font-medium text-n-muted mb-1">Evidence / Document</label>
                                        <input
                                            type="text"
                                            value={form.evidence}
                                            onChange={(e) => setForm({ ...form, evidence: e.target.value })}
                                            placeholder="Evidence or document reference..."
                                            className="input w-full"
                                        />
                                    </div>
                                    <div>
                                        <label className="block text-xs font-medium text-n-muted mb-1">Notes</label>
                                        <textarea
                                            value={form.notes}
                                            onChange={(e) => setForm({ ...form, notes: e.target.value })}
                                            rows={2}
                                            placeholder="Additional notes..."
                                            className="input w-full"
                                        />
                                    </div>
                                    <div className="flex gap-2">
                                        <button onClick={handleSave} className="btn-primary text-sm px-3 py-1.5">
                                            Save
                                        </button>
                                        <button onClick={() => setEditMode(false)} className="btn-secondary text-sm px-3 py-1.5">
                                            Cancel
                                        </button>
                                    </div>
                                </div>
                            ) : (
                                <div className="space-y-2">
                                    {check.evidence && (
                                        <div className="flex items-start gap-2">
                                            <FileText className="h-3.5 w-3.5 text-n-muted mt-0.5" />
                                            <span className="text-xs text-n-muted">Evidence: {check.evidence}</span>
                                        </div>
                                    )}
                                    {check.notes && (
                                        <p className="text-xs text-n-muted">{check.notes}</p>
                                    )}
                                    {check.assessedDate && (
                                        <p className="text-xs text-n-muted">
                                            Last assessment: {format(new Date(check.assessedDate), 'dd MMM yyyy', { locale: enUS })}
                                        </p>
                                    )}
                                    <button
                                        onClick={(e) => { e.stopPropagation(); setEditMode(true); }}
                                        className="text-xs text-n-accent-light hover:text-n-accent transition-colors duration-200 ease-maritime"
                                    >
                                        Assess
                                    </button>
                                </div>
                            )}
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>
        </div>
    );
}

// ============================================
// Section Accordion Component
// ============================================

function SectionAccordion({ section, onUpdateCheck }: { section: any; onUpdateCheck: (id: string, data: any) => void }) {
    const [open, setOpen] = useState(false);

    const checks = section.checks || [];
    const total = checks.length;
    const compliant = checks.filter((c: any) => c.status === 'compliant').length;
    const nonCompliant = checks.filter((c: any) => c.status === 'non_compliant').length;

    const sectionProgress = total > 0 ? Math.round((compliant / total) * 100) : 0;

    return (
        <div className="bg-n-panel rounded-lg border border-n-border overflow-hidden shadow-panel">
            <div
                className="flex items-center gap-3 px-4 py-3 cursor-pointer hover:bg-n-panel-alt transition-colors duration-200 ease-maritime"
                onClick={() => setOpen(!open)}
            >
                {open ? (
                    <ChevronDown className="h-5 w-5 text-n-muted" />
                ) : (
                    <ChevronRight className="h-5 w-5 text-n-muted" />
                )}

                <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                        <span className="text-sm font-medium text-n-muted">
                            {section.sectionNo}.
                        </span>
                        <h3 className="text-sm font-semibold text-n-text truncate">
                            {section.title}
                        </h3>
                    </div>
                    {section.description && (
                        <p className="text-xs text-n-muted mt-0.5 truncate">{section.description}</p>
                    )}
                </div>

                {/* Mini progress */}
                <div className="flex items-center gap-3 flex-shrink-0">
                    {nonCompliant > 0 && (
                        <span className="text-xs text-n-crit font-medium">
                            {nonCompliant} non-compliant
                        </span>
                    )}
                    <div className="w-20 h-1.5 bg-n-border/50 rounded-full overflow-hidden">
                        <div
                            className="h-full bg-n-ok rounded-full transition-all duration-220 ease-maritime"
                            style={{ width: `${sectionProgress}%` }}
                        />
                    </div>
                    <span className="text-xs text-n-muted w-12 text-right">
                        {compliant}/{total}
                    </span>
                </div>
            </div>

            <AnimatePresence>
                {open && (
                    <motion.div
                        initial={{ height: 0 }}
                        animate={{ height: 'auto' }}
                        exit={{ height: 0 }}
                        className="overflow-hidden border-t border-n-border/40"
                    >
                        {checks.length > 0 ? (
                            checks.map((check: any) => (
                                <CheckRow key={check.id} check={check} onUpdate={onUpdateCheck} />
                            ))
                        ) : (
                            <p className="px-4 py-3 text-sm text-n-muted">No checks in this section.</p>
                        )}
                    </motion.div>
                )}
            </AnimatePresence>
        </div>
    );
}

// ============================================
// Score Summary Cards
// ============================================

function ScoreSummary({ score }: { score: any }) {
    if (!score) return null;

    const items = [
        { label: 'Compliant', value: score.compliant, color: 'text-n-ok', icon: CheckCircle },
        { label: 'Non-Compliant', value: score.nonCompliant, color: 'text-n-crit', icon: XCircle },
        { label: 'Partial', value: score.partiallyCompliant, color: 'text-n-warn', icon: AlertTriangle },
        { label: 'Not Assessed', value: score.notAssessed, color: 'text-n-muted', icon: HelpCircle },
    ];

    return (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {items.map((item) => {
                const Icon = item.icon;
                return (
                    <div key={item.label} className="bg-n-panel rounded-lg border border-n-border p-3 text-center shadow-panel">
                        <Icon className={`h-5 w-5 mx-auto mb-1 ${item.color}`} />
                        <p className="text-xl font-bold text-n-text">{item.value}</p>
                        <p className="text-xs text-n-muted">{item.label}</p>
                    </div>
                );
            })}
        </div>
    );
}

// ============================================
// Main Page
// ============================================

export default function Compliance() {
    const queryClient = useQueryClient();
    const user = useAuthStore((s) => s.user);
    const admin = isAdmin(user);

    const [facilityId, setFacilityId] = useState('');
    const [statusFilter, setStatusFilter] = useState('');
    const [showGapsOnly, setShowGapsOnly] = useState(false);

    // Facilities
    const { data: facilities = [], isLoading: loadingFacilities, isError: facilitiesError } = useQuery({
        queryKey: queryKeys.facilities.all(),
        queryFn: async () => {
            const r = await facilitiesAPI.getAll();
            const list = r?.data ?? r;
            return Array.isArray(list) ? list : [];
        },
    });

    // Auto-select first facility
    const selectedFacilityId = useMemo(
        () => facilityId || (facilities.length > 0 ? facilities[0].id : ''),
        [facilityId, facilities]
    );

    // Frameworks
    const { data: frameworks = [], isLoading: loadingFrameworks, isError: frameworksError } = useQuery({
        queryKey: queryKeys.compliance.frameworks(),
        queryFn: complianceAPI.getFrameworks,
    });

    const [activeFrameworkId, setActiveFrameworkId] = useState('');
    const currentFrameworkId = useMemo(
        () => activeFrameworkId || (frameworks.length > 0 ? frameworks[0].id : ''),
        [activeFrameworkId, frameworks]
    );

    // Framework detail with sections + checks
    const { data: framework, isLoading: loadingFramework, isError: frameworkError } = useQuery({
        queryKey: queryKeys.compliance.framework(currentFrameworkId, selectedFacilityId),
        queryFn: () => complianceAPI.getFramework(currentFrameworkId, selectedFacilityId),
        enabled: !!currentFrameworkId && !!selectedFacilityId,
        retry: 2,
        staleTime: 30_000,
    });

    // Score
    const { data: score, isLoading: loadingScore, isError: scoreError } = useQuery({
        queryKey: queryKeys.compliance.score(selectedFacilityId, currentFrameworkId),
        queryFn: () => complianceAPI.getScore(selectedFacilityId, currentFrameworkId),
        enabled: !!selectedFacilityId && !!currentFrameworkId,
        retry: 2,
        staleTime: 30_000,
    });

    // PSC Readiness
    const { data: pscReadiness } = useQuery({
        queryKey: queryKeys.compliance.pscReadiness(selectedFacilityId),
        queryFn: () => complianceAPI.getPSCReadiness(selectedFacilityId),
        enabled: !!selectedFacilityId,
        retry: 2,
        staleTime: 30_000,
    });

    // Seed ISM mutation
    const seedISM = useMutation({
        mutationFn: (fId: string) => complianceAPI.seedISM(fId),
        onSuccess: () => {
            toast.success('ISM Code framework created successfully');
            queryClient.invalidateQueries({ queryKey: queryKeys.compliance.frameworks() });
            queryClient.invalidateQueries({ queryKey: queryKeys.compliance.framework(currentFrameworkId, selectedFacilityId) });
            queryClient.invalidateQueries({ queryKey: queryKeys.compliance.score(selectedFacilityId, currentFrameworkId) });
        },
        onError: (error: any) => toast.error(error.response?.data?.error || 'Could not create ISM framework'),
    });

    // Update check mutation
    const updateCheck = useMutation({
        mutationFn: ({ id, data }: { id: string; data: any }) => complianceAPI.updateCheck(id, data),
        onSuccess: () => {
            toast.success('Check updated');
            queryClient.invalidateQueries({ queryKey: queryKeys.compliance.framework(currentFrameworkId, selectedFacilityId) });
            queryClient.invalidateQueries({ queryKey: queryKeys.compliance.score(selectedFacilityId, currentFrameworkId) });
            queryClient.invalidateQueries({ queryKey: queryKeys.compliance.pscReadiness(selectedFacilityId) });
        },
        onError: (error: any) => toast.error(error.response?.data?.error || 'Update failed'),
    });

    const handleUpdateCheck = (id: string, data: any) => {
        updateCheck.mutate({ id, data });
    };

    // Filter sections based on gap toggle and status filter
    const filteredSections = useMemo(() => {
        if (!framework?.sections) return [];

        return framework.sections
            .map((section: any) => {
                let checks = section.checks || [];

                if (showGapsOnly) {
                    checks = checks.filter((c: any) =>
                        c.status === 'non_compliant' || c.status === 'partially_compliant' || c.status === 'not_assessed'
                    );
                }

                if (statusFilter) {
                    checks = checks.filter((c: any) => c.status === statusFilter);
                }

                return { ...section, checks };
            })
            .filter((section: any) => section.checks.length > 0 || (!showGapsOnly && !statusFilter));
    }, [framework, showGapsOnly, statusFilter]);

    // Loading state
    if (loadingFacilities || loadingFrameworks) {
        return (
            <div className="flex flex-col items-center justify-center h-64">
                <Loader2 className="h-8 w-8 animate-spin text-n-accent mb-3" />
                <p className="text-sm text-n-muted">Loading compliance data...</p>
            </div>
        );
    }

    // Error state
    if (facilitiesError || frameworksError) {
        return (
            <div className="flex flex-col items-center justify-center h-64 text-n-muted">
                <AlertTriangle className="h-12 w-12 mb-4 text-n-crit" />
                <p className="font-medium text-n-text-sub">Failed to load data</p>
                <p className="text-sm mt-1">Please refresh the page to try again.</p>
            </div>
        );
    }

    // No facilities case
    if (facilities.length === 0) {
        return (
            <div className="flex flex-col items-center justify-center h-64 text-n-muted">
                <Building2 className="h-12 w-12 mb-4 text-n-border" />
                <p>No facility/vessel added yet.</p>
                <p className="text-sm">Add a vessel first for compliance checks.</p>
            </div>
        );
    }

    return (
        <div className="space-y-6">
            {/* Header */}
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                <div>
                    <h1 className="text-2xl font-bold text-n-text flex items-center gap-2">
                        <Shield className="h-7 w-7 text-n-accent" />
                        ISM/SOLAS Compliance
                    </h1>
                    <p className="text-sm text-n-muted mt-1">
                        International safety management compliance status and PSC readiness
                    </p>
                </div>

                <div className="flex items-center gap-3">
                    {/* Facility selector */}
                    <select
                        value={selectedFacilityId}
                        onChange={(e) => setFacilityId(e.target.value)}
                        className="select"
                    >
                        {facilities.map((f: any) => (
                            <option key={f.id} value={f.id}>{f.name}</option>
                        ))}
                    </select>

                    {/* Seed ISM button (admin only, if no frameworks) */}
                    {admin && frameworks.length === 0 && selectedFacilityId && (
                        <button
                            onClick={() => seedISM.mutate(selectedFacilityId)}
                            disabled={seedISM.isPending}
                            className="btn-primary flex items-center gap-2 text-sm"
                        >
                            <ClipboardList className="h-4 w-4" />
                            {seedISM.isPending ? 'Creating...' : 'Load ISM Code'}
                        </button>
                    )}
                </div>
            </div>

            {/* Score + PSC Overview Row */}
            {(scoreError || frameworkError) && (
                <div className="bg-n-crit/10 border border-n-crit/30 rounded-lg p-4 flex items-center gap-3">
                    <AlertTriangle className="h-5 w-5 text-n-crit flex-shrink-0" />
                    <p className="text-sm text-n-crit">Some compliance data failed to load. Scores may be incomplete.</p>
                </div>
            )}
            {loadingScore ? (
                <div className="flex items-center justify-center h-32">
                    <Loader2 className="h-6 w-6 animate-spin text-n-accent" />
                </div>
            ) : score ? (
                <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                    {/* Compliance Gauge */}
                    <div className="bg-n-panel rounded-lg border border-n-border p-6 flex flex-col items-center shadow-panel">
                        <h3 className="text-sm font-semibold text-n-muted mb-4">Compliance Score</h3>
                        <ComplianceGauge score={score.weightedScore} />
                        {score.criticalNonCompliant > 0 && (
                            <div className="mt-3 flex items-center gap-1.5 text-n-crit">
                                <ShieldAlert className="h-4 w-4" />
                                <span className="text-xs font-medium">{score.criticalNonCompliant} critical non-compliance</span>
                            </div>
                        )}
                    </div>

                    {/* Score summary */}
                    <div className="space-y-4">
                        <h3 className="text-sm font-semibold text-n-muted">Status Distribution</h3>
                        <ScoreSummary score={score} />
                        <div className="text-xs text-n-muted">
                            Total: {score.total} checks - Applicable: {score.applicable}
                        </div>
                    </div>

                    {/* PSC Readiness */}
                    {pscReadiness && (
                        <div className="bg-n-panel rounded-lg border border-n-border p-6 shadow-panel">
                            <h3 className="text-sm font-semibold text-n-muted mb-4">PSC Readiness Status</h3>
                            <div className="flex items-center gap-4 mb-4">
                                <div className={`text-3xl font-bold ${
                                    pscReadiness.riskLevel === 'low' ? 'text-n-ok' :
                                    pscReadiness.riskLevel === 'medium' ? 'text-n-warn' :
                                    pscReadiness.riskLevel === 'high' ? 'text-n-warn' : 'text-n-crit'
                                }`}>
                                    %{pscReadiness.totalScore}
                                </div>
                                <span className={`text-xs px-2 py-1 rounded-lg ${
                                    pscReadiness.riskLevel === 'low' ? 'bg-n-ok/10 text-n-ok' :
                                    pscReadiness.riskLevel === 'medium' ? 'bg-n-warn/10 text-n-warn' :
                                    pscReadiness.riskLevel === 'high' ? 'bg-n-warn/10 text-n-warn' :
                                    'bg-n-crit/10 text-n-crit'
                                }`}>
                                    {pscReadiness.riskLevel === 'low' ? 'Low Risk' :
                                     pscReadiness.riskLevel === 'medium' ? 'Medium Risk' :
                                     pscReadiness.riskLevel === 'high' ? 'High Risk' : 'Critical Risk'}
                                </span>
                            </div>

                            <div className="space-y-2">
                                {Object.entries(pscReadiness.breakdown).map(([key, val]: [string, any]) => {
                                    const labels: Record<string, string> = {
                                        certificates: 'Certificates',
                                        surveys: 'Surveys',
                                        compliance: 'Compliance',
                                        maintenance: 'Maintenance',
                                    };
                                    return (
                                        <div key={key} className="flex items-center gap-2">
                                            <span className="text-xs text-n-muted w-24">
                                                {labels[key]} ({Math.round(val.weight * 100)}%)
                                            </span>
                                            <div className="flex-1 h-1.5 bg-n-border/50 rounded-full overflow-hidden">
                                                <div
                                                    className={`h-full rounded-full transition-all duration-220 ease-maritime ${
                                                        val.score >= 80 ? 'bg-n-ok' :
                                                        val.score >= 60 ? 'bg-n-warn' : 'bg-n-crit'
                                                    }`}
                                                    style={{ width: `${val.score}%` }}
                                                />
                                            </div>
                                            <span className="text-xs text-n-text-sub w-8 text-right">
                                                %{val.score}
                                            </span>
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                    )}
                </div>
            ) : null}

            {/* Framework Tabs + Filters */}
            {frameworks.length > 0 && (
                <div className="flex flex-col sm:flex-row sm:items-center gap-3">
                    {/* Framework tabs */}
                    <div className="flex gap-1 bg-n-panel-alt rounded-lg p-1">
                        {frameworks.map((fw: any) => (
                            <button
                                key={fw.id}
                                onClick={() => setActiveFrameworkId(fw.id)}
                                className={`text-sm px-3 py-1.5 rounded-md transition-colors duration-200 ease-maritime ${
                                    currentFrameworkId === fw.id
                                        ? 'bg-n-panel text-n-accent-light font-medium shadow-panel'
                                        : 'text-n-text-sub hover:text-n-text'
                                }`}
                            >
                                {fw.code} {fw.version}
                            </button>
                        ))}
                    </div>

                    <div className="flex-1" />

                    {/* Filters */}
                    <div className="flex items-center gap-2">
                        <button
                            onClick={() => setShowGapsOnly(!showGapsOnly)}
                            className={`flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg border transition-colors duration-200 ease-maritime ${
                                showGapsOnly
                                    ? 'bg-n-crit/10 border-n-crit/30 text-n-crit'
                                    : 'border-n-border text-n-text-sub hover:bg-n-panel-alt'
                            }`}
                        >
                            <Filter className="h-3.5 w-3.5" />
                            Gaps Only
                        </button>

                        <select
                            value={statusFilter}
                            onChange={(e) => setStatusFilter(e.target.value)}
                            className="select text-xs px-2 py-1.5"
                        >
                            <option value="">All Statuses</option>
                            {Object.entries(STATUS_CONFIG).map(([key, cfg]) => (
                                <option key={key} value={key}>{cfg.label}</option>
                            ))}
                        </select>
                    </div>
                </div>
            )}

            {/* No Framework State */}
            {frameworks.length === 0 && !loadingFramework && (
                <div className="bg-n-panel rounded-lg border border-n-border p-12 text-center shadow-panel">
                    <ShieldX className="h-16 w-16 mx-auto text-n-border mb-4" />
                    <h3 className="text-lg font-semibold text-n-text-sub mb-2">
                        Compliance Framework Not Loaded
                    </h3>
                    <p className="text-sm text-n-muted mb-6 max-w-md mx-auto">
                        Load the ISM Code framework to start compliance checks for {facilities.find((f: any) => f.id === selectedFacilityId)?.name || 'your vessel'}.
                    </p>
                    {admin && selectedFacilityId && (
                        <button
                            onClick={() => seedISM.mutate(selectedFacilityId)}
                            disabled={seedISM.isPending}
                            className="btn-primary inline-flex items-center gap-2 px-6 py-3"
                        >
                            <ShieldCheck className="h-5 w-5" />
                            {seedISM.isPending ? 'Loading...' : 'Load ISM Code Framework'}
                        </button>
                    )}
                </div>
            )}

            {/* Sections Accordion */}
            {loadingFramework ? (
                <div className="space-y-3">
                    {[1, 2, 3, 4].map((i) => (
                        <div key={i} className="h-16 bg-n-panel-alt rounded-lg animate-pulse" />
                    ))}
                </div>
            ) : (
                <div className="space-y-3">
                    {filteredSections.map((section: any) => (
                        <SectionAccordion
                            key={section.id}
                            section={section}
                            onUpdateCheck={handleUpdateCheck}
                        />
                    ))}
                </div>
            )}
        </div>
    );
}
