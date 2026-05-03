import { Link, useLocation } from "react-router-dom";
import { House, Wrench, Package, ListChecks, DotsThreeOutline } from "@phosphor-icons/react";
import { useTranslation } from "react-i18next";

/**
 * BottomTabBar — Mobile-only fixed bottom navigation (Audit S5-T44).
 * 5 primary destinations. Use lg:hidden in caller (Layout) to hide on desktop.
 * Touch targets 44px+ (h-14 = 56px).
 */
const TAB_ITEMS = [
    { to: "/", icon: House, key: "dashboard" },
    { to: "/work-orders", icon: ListChecks, key: "workOrders" },
    { to: "/maintenance", icon: Wrench, key: "maintenance" },
    { to: "/inventory", icon: Package, key: "inventory" },
    { to: "/account", icon: DotsThreeOutline, key: "more" },
];

export default function BottomTabBar() {
    const { t } = useTranslation();
    const location = useLocation();

    const isActive = (path: string) => path === "/" ? location.pathname === "/" : location.pathname.startsWith(path);

    return (
        <nav
            role="navigation"
            aria-label="Mobile bottom navigation"
            className="lg:hidden fixed bottom-0 left-0 right-0 z-30 bg-n-panel border-t border-n-border h-14 flex items-stretch"
            style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
        >
            {TAB_ITEMS.map((item) => {
                const active = isActive(item.to);
                return (
                    <Link
                        key={item.key}
                        to={item.to}
                        className={`flex-1 flex flex-col items-center justify-center gap-0.5 transition-colors min-w-[44px] ${active ? "text-n-accent" : "text-n-muted hover:text-n-text"}`}
                        aria-current={active ? "page" : undefined}
                    >
                        <item.icon className={`w-5 h-5 ${active ? "scale-110" : ""} transition-transform`} weight={active ? "fill" : "regular"} />
                        <span className="text-[10px] font-medium leading-tight">{t(`nav.${item.key}`, item.key)}</span>
                    </Link>
                );
            })}
        </nav>
    );
}
