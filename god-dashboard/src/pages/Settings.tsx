import React, { useState } from 'react';
import { Button } from '@/components/ui/Button';
import { useAuthStore } from '@/stores/authStore';
import { useSystemHealth } from '@/hooks';
import { formatUptime } from '@/utils/formatters';

/* ---------- skeleton ---------- */

const Skeleton: React.FC<{ className?: string }> = ({ className = '' }) => (
  <div className={`animate-pulse rounded-xl bg-n-panel-alt ${className}`} />
);

/* ---------- toggle component ---------- */

const Toggle: React.FC<{
  label: string;
  description?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}> = ({ label, description, checked, onChange }) => (
  <div className="flex items-center justify-between py-3 border-b border-ghost-border last:border-b-0">
    <div>
      <p className="text-sm font-semibold font-headline text-primary">{label}</p>
      {description && (
        <p className="text-xs text-text-on-surface-variant mt-1">{description}</p>
      )}
    </div>
    <label className="relative inline-flex items-center cursor-pointer">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="sr-only peer"
      />
      <div className="w-11 h-6 rounded-full bg-surface-container-low peer-checked:bg-emerald-500/40 transition-colors after:content-[''] after:absolute after:top-1 after:left-1 after:w-4 after:h-4 after:rounded-full after:bg-surface-container-high after:transition-transform peer-checked:after:translate-x-5 peer-checked:after:bg-white" />
    </label>
  </div>
);

/* ---------- component ---------- */

const Settings: React.FC = () => {
  const adminUser = useAuthStore((s) => s.adminUser);
  const health = useSystemHealth();

  // Profile form (controlled)
  const [profileName, setProfileName] = useState(adminUser?.name ?? '');
  const [profileEmail, setProfileEmail] = useState(adminUser?.email ?? '');

  // Notification prefs (local state)
  const [notifCritical, setNotifCritical] = useState(true);
  const [notifNewCompany, setNotifNewCompany] = useState(true);
  const [notifFeedback, setNotifFeedback] = useState(false);

  // Signal preferences (controlled)
  const [signalMaintenance, setSignalMaintenance] = useState(true);
  const [signalSafety, setSignalSafety] = useState(true);
  const [signalWeekly, setSignalWeekly] = useState(true);
  const [signalPersonnel, setSignalPersonnel] = useState(true);

  // Platform config (local state)
  const [defaultPlan, setDefaultPlan] = useState('basic');
  const [maintenanceMode, setMaintenanceMode] = useState(false);

  if (health.isLoading) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-8 w-40 mb-2" />
        <Skeleton className="h-48" />
        <Skeleton className="h-48" />
        <Skeleton className="h-48" />
        <Skeleton className="h-32" />
      </div>
    );
  }

  const healthData = health.data;

  return (
    <div className="space-y-8">
      {/* Breadcrumb */}
      <div className="text-sm text-text-on-surface-variant font-body">
        Dashboard &gt; Settings
      </div>

      {/* Title */}
      <div>
        <h1 className="text-4xl font-extrabold font-headline tracking-tighter text-primary mb-2">
          Account Architecture
        </h1>
      </div>

      {/* Profile + Signal Preferences Grid */}
      <div className="grid grid-cols-3 gap-6">
        {/* Profile Section (2 cols) */}
        <div className="col-span-2">
          <div className="glass-card ghost-border rounded-2xl p-6 space-y-5">
            <div className="flex items-start gap-6">
              {/* Avatar with Camera Overlay */}
              <div className="relative w-20 h-20 shrink-0">
                <div className="w-full h-full rounded-xl bg-gradient-to-br from-emerald-400 to-blue-500 flex items-center justify-center">
                  <span className="material-symbols-outlined text-white text-3xl">person</span>
                </div>
                <button className="absolute bottom-0 right-0 bg-primary border-2 border-surface-container-high rounded-lg p-1.5 hover:bg-primary/90 transition-colors">
                  <span className="material-symbols-outlined text-white text-sm">photo_camera</span>
                </button>
              </div>

              {/* Profile Info */}
              <div className="flex-1 space-y-3">
                <div>
                  <label className="block text-xs font-medium text-text-on-surface-variant uppercase tracking-wide mb-2">
                    Full Name
                  </label>
                  <input
                    type="text"
                    value={profileName}
                    onChange={(e) => setProfileName(e.target.value)}
                    className="w-full rounded-lg bg-surface-container-low px-3 py-2 text-sm font-body text-primary outline-none border border-ghost-border focus:border-primary/40"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-text-on-surface-variant uppercase tracking-wide mb-2">
                    Role
                  </label>
                  <div className="flex items-center gap-2">
                    <span className="px-3 py-1.5 rounded-lg bg-emerald-500/20 text-emerald-700 text-xs font-semibold font-headline border border-emerald-500/30">
                      {adminUser?.role ?? 'N/A'}
                    </span>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-text-on-surface-variant uppercase tracking-wide mb-2">
                    Email
                  </label>
                  <input
                    type="email"
                    value={profileEmail}
                    onChange={(e) => setProfileEmail(e.target.value)}
                    className="w-full rounded-lg bg-surface-container-low px-3 py-2 text-sm font-body text-primary outline-none border border-ghost-border focus:border-primary/40"
                  />
                </div>

                <Button className="w-full bg-gradient-to-r from-emerald-500 to-blue-500 text-white border-0 hover:from-emerald-600 hover:to-blue-600 font-headline font-semibold mt-4">
                  <span className="material-symbols-outlined text-sm">check</span>
                  Update Profile
                </Button>
              </div>
            </div>
          </div>
        </div>

        {/* Signal Preferences (1 col) */}
        <div className="col-span-1">
          <div className="glass-card ghost-border rounded-2xl p-5 h-full">
            <h3 className="text-sm font-bold font-headline text-primary uppercase tracking-wide mb-4 flex items-center gap-2">
              <span className="material-symbols-outlined">notifications_active</span>
              Signal Prefs
            </h3>
            <div className="space-y-3">
              <label className="flex items-center gap-3 cursor-pointer group">
                <input type="checkbox" checked={signalMaintenance} onChange={(e) => setSignalMaintenance(e.target.checked)} className="w-4 h-4" />
                <span className="text-xs font-body text-primary group-hover:text-primary/80">
                  Maintenance Deadlines
                </span>
              </label>
              <label className="flex items-center gap-3 cursor-pointer group">
                <input type="checkbox" checked={signalSafety} onChange={(e) => setSignalSafety(e.target.checked)} className="w-4 h-4" />
                <span className="text-xs font-body text-primary group-hover:text-primary/80">
                  Safety Violations
                </span>
              </label>
              <label className="flex items-center gap-3 cursor-pointer group">
                <input type="checkbox" checked={signalWeekly} onChange={(e) => setSignalWeekly(e.target.checked)} className="w-4 h-4" />
                <span className="text-xs font-body text-primary group-hover:text-primary/80">
                  Weekly Platform Summary
                </span>
              </label>
              <label className="flex items-center gap-3 cursor-pointer group">
                <input type="checkbox" checked={signalPersonnel} onChange={(e) => setSignalPersonnel(e.target.checked)} className="w-4 h-4" />
                <span className="text-xs font-body text-primary group-hover:text-primary/80">
                  Personnel Shift Changes
                </span>
              </label>
            </div>
          </div>
        </div>
      </div>

      {/* Security + Regional Grid */}
      <div className="grid grid-cols-2 gap-6">
        {/* Security Section */}
        <div className="glass-card ghost-border rounded-2xl p-6 space-y-4">
          <h3 className="text-sm font-bold font-headline text-primary uppercase tracking-wide flex items-center gap-2">
            <span className="material-symbols-outlined">security</span>
            Security Layer
          </h3>

          <div className="space-y-3 border-b border-ghost-border pb-4">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm font-semibold font-headline text-primary">
                  Two-Factor Authentication
                </p>
                <p className="text-xs text-text-on-surface-variant mt-0.5">
                  Secure your account with 2FA
                </p>
              </div>
              <label className="relative inline-flex items-center cursor-pointer">
                <input type="checkbox" className="sr-only peer" />
                <div className="w-10 h-6 rounded-full bg-surface-container-low peer-checked:bg-emerald-500/40 transition-colors after:content-[''] after:absolute after:top-1 after:left-1 after:w-4 after:h-4 after:rounded-full after:bg-surface-container-high after:transition-transform peer-checked:after:translate-x-4 peer-checked:after:bg-white" />
              </label>
            </div>
          </div>

          <Button className="w-full border border-ghost-border bg-transparent text-primary hover:bg-surface-container-low font-body">
            <span className="material-symbols-outlined text-sm">password</span>
            Rotate Password
          </Button>
        </div>

        {/* Regional Calibration */}
        <div className="glass-card ghost-border rounded-2xl p-6 space-y-4">
          <h3 className="text-sm font-bold font-headline text-primary uppercase tracking-wide flex items-center gap-2">
            <span className="material-symbols-outlined">language</span>
            Regional Calibration
          </h3>

          <div>
            <label className="block text-xs font-medium text-text-on-surface-variant uppercase tracking-wide mb-2">
              Timezone
            </label>
            <select className="w-full rounded-lg bg-surface-container-low px-3 py-2 text-sm font-body text-primary outline-none border border-ghost-border">
              <option>UTC (Coordinated Universal Time)</option>
              <option>EST (Eastern Standard Time)</option>
              <option>PST (Pacific Standard Time)</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-text-on-surface-variant uppercase tracking-wide mb-2">
              Language
            </label>
            <select className="w-full rounded-lg bg-surface-container-low px-3 py-2 text-sm font-body text-primary outline-none border border-ghost-border">
              <option>English</option>
              <option>Turkish</option>
              <option>Spanish</option>
              <option>French</option>
            </select>
          </div>
        </div>
      </div>

      {/* Active Sessions + Critical Controls */}
      <div className="grid grid-cols-2 gap-6">
        {/* Active Sessions */}
        <div className="glass-card ghost-border rounded-2xl p-6">
          <h3 className="text-sm font-bold font-headline text-primary uppercase tracking-wide flex items-center gap-2 mb-4">
            <span className="material-symbols-outlined">devices</span>
            Active Sessions
          </h3>

          <div className="space-y-3">
            <div className="flex items-center justify-between p-3 rounded-lg bg-surface-container-low border border-ghost-border">
              <div className="flex items-center gap-3">
                <span className="material-symbols-outlined text-primary">desktop</span>
                <div>
                  <p className="text-sm font-semibold font-headline text-primary">
                    Current Session
                  </p>
                  <p className="text-xs text-text-on-surface-variant">
                    Chrome on macOS
                  </p>
                </div>
              </div>
              <Button variant="ghost" size="sm" disabled className="opacity-50">
                Active
              </Button>
            </div>

            <div className="flex items-center justify-between p-3 rounded-lg bg-surface-container-low border border-ghost-border">
              <div className="flex items-center gap-3">
                <span className="material-symbols-outlined text-primary">smartphone</span>
                <div>
                  <p className="text-sm font-semibold font-headline text-primary">
                    Mobile
                  </p>
                  <p className="text-xs text-text-on-surface-variant">
                    Safari on iPhone
                  </p>
                </div>
              </div>
              <Button variant="ghost" size="sm" className="text-red-500 hover:text-red-600">
                <span className="material-symbols-outlined text-sm">close</span>
                Revoke
              </Button>
            </div>
          </div>
        </div>

        {/* Critical Controls */}
        <div className="glass-card ghost-border rounded-2xl p-6 border-red-500/40 bg-red-500/5">
          <h3 className="text-sm font-bold font-headline text-red-600 uppercase tracking-wide flex items-center gap-2 mb-4">
            <span className="material-symbols-outlined">warning</span>
            Critical Controls
          </h3>

          <p className="text-xs text-text-on-surface-variant mb-4">
            Permanent actions that cannot be undone. Proceed with caution.
          </p>

          <Button className="w-full bg-red-500/20 text-red-600 border border-red-500/30 hover:bg-red-500/30 font-headline font-semibold">
            <span className="material-symbols-outlined text-sm">delete</span>
            Purge Profile Data
          </Button>
        </div>
      </div>

      {/* System Audit Log */}
      <div className="glass-card ghost-border rounded-2xl p-6">
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-sm font-bold font-headline text-primary uppercase tracking-wide flex items-center gap-2">
            <span className="material-symbols-outlined">history</span>
            System Audit Log
          </h3>
          <Button variant="ghost" size="sm" className="border border-ghost-border">
            <span className="material-symbols-outlined text-sm">download</span>
            Export CSV
          </Button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-sm font-body">
            <thead>
              <tr className="border-b border-ghost-border">
                <th className="text-left py-3 px-2 text-xs font-bold font-headline text-text-on-surface-variant uppercase tracking-wide">
                  Timestamp
                </th>
                <th className="text-left py-3 px-2 text-xs font-bold font-headline text-text-on-surface-variant uppercase tracking-wide">
                  Action
                </th>
                <th className="text-left py-3 px-2 text-xs font-bold font-headline text-text-on-surface-variant uppercase tracking-wide">
                  Target
                </th>
                <th className="text-left py-3 px-2 text-xs font-bold font-headline text-text-on-surface-variant uppercase tracking-wide">
                  Status
                </th>
              </tr>
            </thead>
            <tbody>
              <tr className="border-b border-ghost-border hover:bg-surface-container-low/30">
                <td className="py-3 px-2 text-primary">2024-04-07 14:32</td>
                <td className="py-3 px-2 text-primary">Password Changed</td>
                <td className="py-3 px-2 text-text-on-surface-variant">Account</td>
                <td className="py-3 px-2">
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-emerald-500/15 text-emerald-700 text-xs font-bold font-headline">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                    SUCCESS
                  </span>
                </td>
              </tr>
              <tr className="border-b border-ghost-border hover:bg-surface-container-low/30">
                <td className="py-3 px-2 text-primary">2024-04-06 09:15</td>
                <td className="py-3 px-2 text-primary">Login Attempt</td>
                <td className="py-3 px-2 text-text-on-surface-variant">Authentication</td>
                <td className="py-3 px-2">
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-emerald-500/15 text-emerald-700 text-xs font-bold font-headline">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                    SUCCESS
                  </span>
                </td>
              </tr>
              <tr className="border-b border-ghost-border hover:bg-surface-container-low/30">
                <td className="py-3 px-2 text-primary">2024-04-05 16:42</td>
                <td className="py-3 px-2 text-primary">2FA Enabled</td>
                <td className="py-3 px-2 text-text-on-surface-variant">Security</td>
                <td className="py-3 px-2">
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-amber-500/15 text-amber-700 text-xs font-bold font-headline">
                    <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />
                    WARNING
                  </span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};

export default Settings;
