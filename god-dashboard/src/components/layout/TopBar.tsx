import React, { useState, useRef, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuthStore } from '@/stores/authStore';
import { useThemeStore } from '@/stores/themeStore';

export const TopBar: React.FC = () => {
  const adminUser = useAuthStore((s) => s.adminUser);
  const logout = useAuthStore((s) => s.logout);
  const navigate = useNavigate();
  const { theme, toggleTheme } = useThemeStore();

  const [search, setSearch] = useState('');
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const handleLogout = () => {
    logout();
    navigate('/login');
  };

  return (
    <header className="sticky top-0 z-50 w-full backdrop-blur-xl flex justify-between items-center h-16 px-6" style={{ background: 'var(--cm-header-bg)', borderBottom: '1px solid var(--cm-header-border)' }}>
      {/* Left: Search */}
      <div className="flex items-center flex-1 max-w-xl">
        <div className="relative w-full">
          <span className="material-symbols-outlined absolute left-3 top-1/2 -translate-y-1/2 text-on-surface-variant text-sm">
            search
          </span>
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search companies, logs, or personnel..."
            className="w-full pl-10 pr-4 py-2 border-none rounded-full text-sm transition-all font-body"
            style={{ backgroundColor: 'var(--cm-surface-container-high)', color: 'var(--cm-on-surface)' }}
          />
        </div>
      </div>

      {/* Right: Actions */}
      <div className="flex items-center gap-2">
        <button className="rounded-full p-2 transition-colors duration-200" style={{ color: 'var(--cm-header-text)' }}
          onClick={toggleTheme} title={theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode'}>
          <span className="material-symbols-outlined">{theme === 'light' ? 'dark_mode' : 'light_mode'}</span>
        </button>
        <button className="rounded-full p-2 transition-colors duration-200" style={{ color: 'var(--cm-header-text)' }}>
          <span className="material-symbols-outlined">notifications</span>
        </button>
        <button className="rounded-full p-2 transition-colors duration-200" style={{ color: 'var(--cm-header-text)' }}>
          <span className="material-symbols-outlined">apps</span>
        </button>
        <div className="h-8 w-[1px] mx-2" style={{ backgroundColor: 'var(--cm-outline-variant)' }} />

        {/* User */}
        <div className="relative" ref={dropdownRef}>
          <button
            onClick={() => setDropdownOpen((v) => !v)}
            className="flex items-center gap-3 pl-2 transition-all duration-200 hover:opacity-80"
            aria-label="User menu"
          >
            <span className="text-sm font-semibold font-headline tracking-tight" style={{ color: 'var(--cm-header-text)' }}>
              Admin Panel
            </span>
            <div className="w-8 h-8 rounded-full flex items-center justify-center text-xs font-bold shadow-inner" style={{ backgroundColor: 'var(--cm-primary)', color: 'var(--cm-on-primary)' }}>
              {adminUser?.name?.charAt(0)?.toUpperCase() ?? 'A'}
            </div>
          </button>

          {dropdownOpen && (
            <div className="absolute right-0 top-full mt-2 w-56 rounded-xl overflow-hidden z-50" style={{ boxShadow: 'var(--cm-shadow-dropdown)', backgroundColor: 'var(--cm-surface-container-lowest)', border: '1px solid var(--cm-glass-border)' }}>
              <div className="py-1 px-1">
                <button
                  onClick={() => {
                    setDropdownOpen(false);
                    navigate('/settings');
                  }}
                  className="px-3 py-2 flex items-center gap-2.5 w-full rounded-lg text-sm text-on-surface-variant hover:bg-surface-container-low hover:text-on-surface transition-colors duration-180"
                >
                  <span className="material-symbols-outlined text-[18px]">person</span>
                  Profile
                </button>
                <button
                  onClick={handleLogout}
                  className="px-3 py-2 flex items-center gap-2.5 w-full rounded-lg text-sm text-on-surface-variant hover:bg-surface-container-low hover:text-on-surface transition-colors duration-180"
                >
                  <span className="material-symbols-outlined text-[18px]">logout</span>
                  Logout
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </header>
  );
};
