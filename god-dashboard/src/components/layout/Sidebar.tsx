import React from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import clsx from 'clsx';
import { useAuthStore } from '@/stores/authStore';

const navItems = [
  { label: 'Dashboard', icon: 'dashboard', path: '/' },
  { label: 'Companies', icon: 'business', path: '/companies' },
  { label: 'Facilities', icon: 'corporate_fare', path: '/facilities' },
  { label: 'Personnel', icon: 'group', path: '/personnel' },
  { label: 'Analytics', icon: 'analytics', path: '/analytics' },
  { label: 'Activity Log', icon: 'history', path: '/activity-log' },
  { label: 'Categories', icon: 'category', path: '/categories' },
  { label: 'Settings', icon: 'settings', path: '/settings' },
] as const;

export const Sidebar: React.FC = () => {
  const adminUser = useAuthStore((s) => s.adminUser);
  const location = useLocation();

  return (
    <aside className="h-screen sticky left-0 top-0 w-64 shadow-xl flex flex-col py-4 z-[60] shrink-0 transition-colors duration-300" style={{ background: `linear-gradient(180deg, var(--cm-sidebar-bg-end) 0%, var(--cm-sidebar-bg) 100%)` }}>
      {/* Logo */}
      <div className="px-6 mb-8 flex items-center gap-3">
        <div className="w-10 h-10 rounded-lg bg-primary-container flex items-center justify-center shadow-lg">
          <span
            className="material-symbols-outlined text-on-primary-container"
            style={{ fontVariationSettings: "'FILL' 1" }}
          >
            anchor
          </span>
        </div>
        <div>
          <h1 className="text-xl font-bold tracking-tighter text-white font-headline">
            Neryth
          </h1>
          <p className="text-[10px] uppercase tracking-widest font-bold" style={{ color: 'var(--cm-sidebar-accent)' }}>
            Maritime Platform
          </p>
        </div>
      </div>

      {/* Navigation */}
      <nav className="flex-1 space-y-1">
        {navItems.map((item) => {
          const isActive =
            item.path === '/'
              ? location.pathname === '/'
              : location.pathname.startsWith(item.path);

          return (
            <NavLink
              key={item.path}
              to={item.path}
              className={clsx(
                'mx-2 my-1 flex items-center gap-3 px-4 py-3 rounded-lg',
                'font-headline tracking-tight text-sm font-semibold',
                'transition-all duration-200',
              )}
              style={{
                backgroundColor: isActive ? 'var(--cm-sidebar-active-bg)' : undefined,
                color: isActive ? 'var(--cm-sidebar-text-active)' : 'var(--cm-sidebar-text)',
                transform: isActive ? 'scale(0.95)' : undefined,
              }}
            >
              <span
                className="material-symbols-outlined"
                style={isActive ? { fontVariationSettings: "'FILL' 1" } : undefined}
              >
                {item.icon}
              </span>
              <span>{item.label}</span>
            </NavLink>
          );
        })}
      </nav>

      {/* User Section */}
      <div className="mt-auto px-4 py-4 mx-2 rounded-xl" style={{ backgroundColor: 'var(--cm-sidebar-user-bg)' }}>
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 rounded-full flex items-center justify-center text-xs font-bold text-white" style={{ backgroundColor: 'var(--cm-sidebar-active-bg)' }}>
            {adminUser?.name?.charAt(0)?.toUpperCase() ?? 'A'}
          </div>
          <div className="flex-1 overflow-hidden">
            <p className="text-xs font-bold text-white truncate">
              {adminUser?.name ?? 'Admin User'}
            </p>
            <p className="text-[10px] truncate" style={{ color: 'var(--cm-sidebar-accent)' }}>
              {adminUser?.role?.replace('PLATFORM_', '') ?? 'Fleet Commander'}
            </p>
          </div>
        </div>
      </div>
    </aside>
  );
};
