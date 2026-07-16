import { Link } from "react-router-dom";
import { Plus, Wrench, Buildings, UserPlus } from "@phosphor-icons/react";
import { useTranslation } from "react-i18next";
import { useTerminology } from "../hooks/useTerminology";
import {
    canManagePersonnel,
    canWriteWithPermission,
    isAdmin,
    useAuthStore,
} from "../store/authStore";

/**
 * QuickActionsBar — 4 large primary action buttons at top of dashboard (Audit S3-T26).
 * Replaces buried small buttons in dashboard footer.
 */
export default function QuickActionsBar() {
    const { t } = useTranslation();
    const term = useTerminology();
    const user = useAuthStore((state) => state.user);

    const canCreateWorkOrder = canWriteWithPermission(user, "WORK_ORDER_CREATE");
    const canCreateMaintenance = canWriteWithPermission(user, "MAINTENANCE_CREATE");

    // v7.4 A4: defaultValue must be English (fallbackLng=en) — TR lives in tr.json
    const actions = [
        ...(canCreateWorkOrder ? [{ to: "/work-orders?create=true", icon: Plus, label: t("dashboard.quickActions.newWO", "New Work Order"), color: "text-n-accent" }] : []),
        ...(canCreateMaintenance ? [{ to: "/maintenance?create=true", icon: Wrench, label: t("dashboard.quickActions.newMaintenance", "New Maintenance"), color: "text-n-ok" }] : []),
        ...(isAdmin(user) ? [{ to: "/facilities?create=true", icon: Buildings, label: t("dashboard.quickActions.newFacility", { defaultValue: "New {{facility}}", facility: term.facility }), color: "text-n-warn" }] : []),
        ...(canManagePersonnel(user) ? [{ to: "/personnel?create=true", icon: UserPlus, label: t("dashboard.quickActions.newPersonnel", "New Personnel"), color: "text-n-crit" }] : []),
    ];

    if (actions.length === 0) return null;

    return (
        <div className="grid grid-cols-2 xl:grid-cols-4 gap-3">
            {actions.map((a) => (
                <Link
                    key={a.to}
                    to={a.to}
                    className="card min-w-0 p-4 flex items-center gap-3 hover:bg-n-panel-alt transition-colors min-h-[64px] group"
                >
                    <div className={`shrink-0 p-2 rounded-lg bg-n-panel-alt ${a.color}`}>
                        <a.icon className="w-5 h-5" weight="bold" />
                    </div>
                    <span className="min-w-0 text-sm font-medium leading-tight text-n-text">{a.label}</span>
                </Link>
            ))}
        </div>
    );
}
