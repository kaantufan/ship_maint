import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { CheckCircle, Circle, ArrowRight, CaretDown, X } from "@phosphor-icons/react";
import { useTranslation } from "react-i18next";
import { useTerminology } from "../hooks/useTerminology";
import {
    canManagePersonnel,
    canWriteWithPermission,
    isAdmin,
    isTenantAdmin,
    useAuthStore,
} from "../store/authStore";
import { useFacilityStore } from "../store/facilityStore";
import { CAPABILITY_KEYS, isModuleHidden } from "../config/capabilityRegistry";
import { useFacilityFeatures } from "../hooks/useFacilityFeatures";
import {
    PRINCIPAL_STORAGE_NAMESPACE,
    readPrincipalValue,
    toStoragePrincipal,
    writePrincipalValue,
} from "../lib/principalStorage";

/**
 * SetupChecklist — Onboarding progress widget for new tenants (Audit S3-T27).
 * Shows up to 5 setup tasks with completion status. Auto-hides when all done.
 * v7.4 A10: collapsible + dismissible (persisted), caller passes REAL counts.
 */
interface SetupChecklistProps {
    facilityCount: number;
    personnelCount: number;
    partsCount: number;
    workOrderCount: number;
    slaCount: number;
}

const COLLAPSED_KEY = `${PRINCIPAL_STORAGE_NAMESPACE.setupChecklist}:collapsed`;
const DISMISSED_KEY = `${PRINCIPAL_STORAGE_NAMESPACE.setupChecklist}:dismissed`;

export default function SetupChecklist({ facilityCount, personnelCount, partsCount, workOrderCount, slaCount }: SetupChecklistProps) {
    const { t } = useTranslation();
    const term = useTerminology();
    const user = useAuthStore((state) => state.user);
    const principal = useMemo(
        () => toStoragePrincipal(user),
        [user],
    );
    const principalKey = principal ? `${principal.companyId}:${principal.userId}` : null;
    const currentFacilityId = useFacilityStore((state) => state.currentFacilityId);
    const {
        features,
        capabilities,
        slaEnabled,
        hasAuthoritativeSnapshot,
    } = useFacilityFeatures();
    const [collapsed, setCollapsed] = useState(false);
    const [dismissed, setDismissed] = useState(false);
    const [confirmingDismiss, setConfirmingDismiss] = useState(false);
    const [completedExpanded, setCompletedExpanded] = useState(false);

    useEffect(() => {
        setCollapsed(readPrincipalValue<boolean>(COLLAPSED_KEY, principal) === true);
        setDismissed(readPrincipalValue<boolean>(DISMISSED_KEY, principal) === true);
        setConfirmingDismiss(false);
        setCompletedExpanded(false);
    }, [principalKey, principal]);

    const steps = useMemo(() => {
        const canCreateWorkOrder = canWriteWithPermission(user, "WORK_ORDER_CREATE");

        return [
            ...(isAdmin(user) ? [{ key: "facility", done: facilityCount > 0, label: t("onboarding.setup.firstFacility", { defaultValue: "Add your first {{facility}}", facility: term.facility }), to: "/facilities", duration: t("onboarding.setup.duration1m", "1 min") }] : []),
            ...(canManagePersonnel(user) ? [{ key: "personnel", done: personnelCount > 0, label: t("onboarding.setup.firstPersonnel", "Invite your first team member"), to: isTenantAdmin(user) ? "/access-management?create=true" : "/personnel", duration: t("onboarding.setup.duration30s", "30 sec") }] : []),
            ...(isAdmin(user) ? [{
                key: "parts",
                done: partsCount > 0,
                label: t("onboarding.setup.firstPart", {
                    defaultValue: "Add your first {{part}}",
                    part: t("domain.maintainedComponent"),
                }),
                to: currentFacilityId ? `/facilities/${currentFacilityId}` : "/facilities",
                duration: t("onboarding.setup.duration30s", "30 sec"),
            }] : []),
            ...(canCreateWorkOrder ? [{ key: "wo", done: workOrderCount > 0, label: t("onboarding.setup.firstWO", "Create your first work order"), to: "/work-orders?create=true", duration: t("onboarding.setup.duration1m", "1 min") }] : []),
            // SLA setup is a tenant-ADMIN responsibility. The persisted
            // facility object is display state only; the link is exposed only
            // after the current facility's fresh server snapshot proves the
            // module is enabled and grants the exact configure capability.
            ...(user?.role === 'ADMIN'
                && !isModuleHidden('sla')
                && hasAuthoritativeSnapshot
                && features.SLA
                && slaEnabled
                && capabilities[CAPABILITY_KEYS.SLA_CONFIGURE] === true
                ? [{ key: "sla", done: slaCount > 0, label: t("onboarding.setup.firstSLA", "Configure your first SLA"), to: "/slas", duration: t("onboarding.setup.duration1m", "1 min") }]
                : []),
        ];
    }, [t, term.facility, user, currentFacilityId, features.SLA, capabilities, hasAuthoritativeSnapshot, slaEnabled, facilityCount, personnelCount, partsCount, workOrderCount, slaCount]);

    const completedCount = steps.filter((s) => s.done).length;
    const total = steps.length;
    const progress = total > 0 ? Math.round((completedCount / total) * 100) : 0;
    const nextStep = steps.find((step) => !step.done);
    const completedSteps = steps.filter((step) => step.done);

    if (dismissed || total === 0 || completedCount === total) return null;

    const toggleCollapsed = () => {
        setCollapsed((prev) => {
            writePrincipalValue(COLLAPSED_KEY, principal, !prev);
            return !prev;
        });
    };

    const dismiss = () => {
        writePrincipalValue(DISMISSED_KEY, principal, true);
        setDismissed(true);
    };

    return (
        <div className="card p-5">
            <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                    <h3 className="text-base font-semibold text-n-text">{t("onboarding.setup.title", "Complete your setup")}</h3>
                    <p className="text-xs text-n-muted mt-0.5">{t("onboarding.setup.progress", "{{done}}/{{total}} steps completed", { done: completedCount, total })}</p>
                </div>
                <div className="flex items-center gap-1.5 flex-shrink-0">
                    <span className="text-2xl font-bold text-n-accent tabular-nums mr-1">{progress}%</span>
                    <button
                        onClick={toggleCollapsed}
                        aria-label={collapsed ? t("onboarding.setup.expand", "Expand setup guide") : t("onboarding.setup.collapse", "Collapse setup guide")}
                        aria-expanded={!collapsed}
                        className="min-h-[44px] min-w-[44px] p-2 rounded-lg text-n-muted hover:text-n-text hover:bg-n-panel-alt transition-colors"
                    >
                        <CaretDown className={`w-4 h-4 transition-transform ${collapsed ? "" : "rotate-180"}`} />
                    </button>
                    {confirmingDismiss ? (
                        <span className="flex items-center gap-1.5 text-xs">
                            <button onClick={dismiss} className="min-h-[44px] px-3 py-2 rounded-lg bg-n-crit/10 text-n-crit font-medium hover:bg-n-crit/20 transition-colors">
                                {t("onboarding.setup.dismissConfirm", "Hide")}
                            </button>
                            <button onClick={() => setConfirmingDismiss(false)} className="min-h-[44px] px-3 py-2 rounded-lg text-n-muted hover:bg-n-panel-alt transition-colors">
                                {t("common.cancel", "Cancel")}
                            </button>
                        </span>
                    ) : (
                        <button
                            onClick={() => setConfirmingDismiss(true)}
                            aria-label={t("onboarding.setup.dismiss", "Hide setup guide")}
                            className="min-h-[44px] min-w-[44px] p-2 rounded-lg text-n-muted hover:text-n-text hover:bg-n-panel-alt transition-colors"
                        >
                            <X className="w-4 h-4" />
                        </button>
                    )}
                </div>
            </div>
            <div className="w-full h-1.5 bg-n-panel-alt rounded-full overflow-hidden mt-4">
                <div className="h-full bg-n-accent transition-all duration-300" style={{ width: `${progress}%` }} />
            </div>
            {!collapsed && (
                <div className="mt-4 space-y-3">
                    {nextStep && (
                        <Link
                            to={nextStep.to}
                            className="flex min-h-[52px] items-center gap-3 rounded-lg border border-n-accent/30 bg-n-accent/5 px-3 py-2 transition-colors hover:bg-n-accent/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-n-accent"
                        >
                            <Circle className="w-5 h-5 text-n-accent flex-shrink-0" />
                            <span className="flex-1 text-sm font-medium text-n-text">{nextStep.label}</span>
                            <span className="text-xs text-n-muted">{nextStep.duration}</span>
                            <ArrowRight className="w-4 h-4 text-n-accent flex-shrink-0" />
                        </Link>
                    )}
                    {completedSteps.length > 0 && (
                        <div className="border-t border-n-border pt-2">
                            <button
                                type="button"
                                onClick={() => setCompletedExpanded((current) => !current)}
                                aria-expanded={completedExpanded}
                                className="flex min-h-[44px] min-w-[44px] w-full items-center gap-2 rounded-lg px-2 text-sm text-n-muted transition-colors hover:bg-n-panel-alt hover:text-n-text"
                            >
                                <CaretDown className={`h-4 w-4 transition-transform ${completedExpanded ? "rotate-180" : ""}`} />
                                {completedExpanded
                                    ? t("onboarding.setup.hideCompleted")
                                    : t("onboarding.setup.showCompleted", { count: completedSteps.length })}
                            </button>
                            {completedExpanded && (
                                <ul className="mt-1 space-y-1">
                                    {completedSteps.map((step) => (
                                        <li key={step.key} className="flex min-h-[44px] items-center gap-3 px-3 py-2">
                                            <CheckCircle weight="fill" className="w-5 h-5 text-n-ok flex-shrink-0" />
                                            <span className="flex-1 text-sm text-n-muted">{step.label}</span>
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </div>
                    )}
                </div>
            )}
        </div>
    );
}
