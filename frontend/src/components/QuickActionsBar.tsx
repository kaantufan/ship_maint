import { Link } from "react-router-dom";
import { Plus, Wrench, Buildings, UserPlus } from "@phosphor-icons/react";
import { useTranslation } from "react-i18next";
import { useTerminology } from "../hooks/useTerminology";

/**
 * QuickActionsBar — 4 large primary action buttons at top of dashboard (Audit S3-T26).
 * Replaces buried small buttons in dashboard footer.
 */
export default function QuickActionsBar() {
    const { t } = useTranslation();
    const term = useTerminology();

    const actions = [
        { to: "/work-orders?create=true", icon: Plus, label: t("dashboard.quickActions.newWO", "Yeni İş Emri"), color: "text-n-accent" },
        { to: "/maintenance?create=true", icon: Wrench, label: t("dashboard.quickActions.newMaintenance", "Yeni Bakım"), color: "text-emerald-500" },
        { to: "/facilities?create=true", icon: Buildings, label: t("dashboard.quickActions.newFacility", { defaultValue: "Yeni {{facility}}", facility: term.facility }), color: "text-amber-500" },
        { to: "/personnel?create=true", icon: UserPlus, label: t("dashboard.quickActions.newPersonnel", "Yeni Personel"), color: "text-rose-500" },
    ];

    return (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            {actions.map((a) => (
                <Link
                    key={a.to}
                    to={a.to}
                    className="card p-4 flex items-center gap-3 hover:bg-n-panel-alt transition-colors min-h-[64px] group"
                >
                    <div className={`p-2 rounded-lg bg-n-panel-alt ${a.color} group-hover:scale-110 transition-transform`}>
                        <a.icon className="w-5 h-5" weight="bold" />
                    </div>
                    <span className="text-sm font-medium text-n-text">{a.label}</span>
                </Link>
            ))}
        </div>
    );
}
