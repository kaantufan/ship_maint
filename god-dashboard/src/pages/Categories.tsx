import React, { useState } from 'react';

/* ── Color Constants — CSS custom properties for theme support ── */
const C = {
  primary: 'var(--cm-primary)',
  secondary: 'var(--cm-secondary)',
  tertiary: 'var(--cm-tertiary)',
  error: 'var(--cm-error)',
  onSurface: 'var(--cm-on-surface)',
  onSurfaceVariant: 'var(--cm-on-surface-variant)',
  surfaceContainerHigh: 'var(--cm-surface-container-high)',
  surfaceContainerLow: 'var(--cm-surface-container-low)',
  outlineVariant: 'var(--cm-outline-variant)',
  glass: 'var(--cm-glass)',
};

interface Category {
  id: string;
  name: string;
  type: string;
  icon: string;
  archetype: string;
  usageCount: number;
  maxUsage: number;
  status: 'ACTIVE' | 'INACTIVE';
}

const Categories: React.FC = () => {
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');
  const [activeTab, setActiveTab] = useState<'all' | 'drafts' | 'archived'>('all');
  const [currentPage, setCurrentPage] = useState(1);
  const [statusToggle, setStatusToggle] = useState<Record<string, boolean>>({
    CAT001: true, CAT002: true, CAT003: false, CAT004: true,
  });

  // Categories will be loaded from API when the backend endpoint is implemented
  const categories: Category[] = [];

  const archetypeData = [
    { name: 'Task Types', count: 0, label: 'Categories Defined', color: C.primary, bgColor: 'rgba(0,67,38,0.1)', icon: 'build' },
    { name: 'Equipment', count: 0, label: 'Categories Defined', color: C.secondary, bgColor: 'rgba(0,106,97,0.1)', icon: 'settings' },
    { name: 'Certifications', count: 0, label: 'Categories Defined', color: C.tertiary, bgColor: 'rgba(117,91,0,0.1)', icon: 'school' },
    { name: 'Unclassified', count: 0, label: 'Pending Review', color: 'var(--cm-outline)', bgColor: 'rgba(112,121,113,0.1)', icon: 'help_outline' },
  ];

  const usagePct = (u: number, m: number) => Math.round((u / m) * 100);

  return (
    <div className="space-y-8">
      {/* Breadcrumb */}
      <div className="text-sm" style={{ color: C.onSurfaceVariant }}>
        <span>Dashboard</span>
        <span className="mx-2">›</span>
        <span style={{ color: C.primary }} className="font-medium">Categories</span>
      </div>

      {/* Header */}
      <div className="flex items-start justify-between">
        <div>
          <h1 className="text-3xl font-extrabold font-headline tracking-tight mb-2" style={{ color: C.primary }}>
            System Taxonomy
          </h1>
          <p style={{ color: C.onSurfaceVariant }} className="max-w-2xl">
            Manage technical classifications for vessel maintenance, equipment lifecycles, and personnel certifications.
          </p>
        </div>
        <button className="px-6 py-3 text-white font-semibold rounded-lg opacity-50 cursor-not-allowed"
          disabled
          title="Category management API coming soon"
          style={{ background: `linear-gradient(to right, ${C.primary}, ${C.secondary})` }}>
          + Create New Category
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-4 gap-8">
        {/* Left Sidebar Stats */}
        <div className="space-y-6">
          <div className="rounded-xl p-6" style={{ background: C.glass, border: `1px solid ${C.outlineVariant}`, backdropFilter: 'blur(12px)' }}>
            <p className="text-sm font-medium mb-1" style={{ color: C.onSurfaceVariant }}>Total Taxonomy</p>
            <p className="text-3xl font-extrabold font-headline" style={{ color: C.onSurface }}>{categories.length}</p>
            <p className="text-xs mt-3" style={{ color: C.onSurfaceVariant }}>
              Categories defined
            </p>
          </div>

          <div className="rounded-xl p-6" style={{ background: C.glass, border: `1px solid ${C.outlineVariant}`, backdropFilter: 'blur(12px)' }}>
            <p className="text-sm font-medium mb-1" style={{ color: C.onSurfaceVariant }}>Root Clusters</p>
            <p className="text-3xl font-extrabold font-headline" style={{ color: C.onSurface }}>{categories.filter(c => c.status === 'ACTIVE').length}</p>
            <p className="text-xs mt-3" style={{ color: C.onSurfaceVariant }}>
              Active categories
            </p>
          </div>

          <div className="rounded-xl p-6" style={{ background: 'rgba(0,106,97,0.05)', border: `1px solid rgba(0,106,97,0.15)`, borderLeft: `4px solid ${C.secondary}` }}>
            <div className="flex gap-3">
              <span className="material-symbols-outlined shrink-0" style={{ color: C.secondary }}>info</span>
              <div>
                <p className="text-sm font-semibold mb-1" style={{ color: C.secondary }}>Maintenance Tip</p>
                <p className="text-xs" style={{ color: C.onSurfaceVariant }}>
                  Categories help in generating precise «Analytics Reports». Ensure all task types are mapped to a root cluster.
                </p>
                <a href="#" className="text-xs font-semibold mt-2 inline-block" style={{ color: C.secondary }}>
                  View Documentation →
                </a>
              </div>
            </div>
          </div>
        </div>

        {/* Main Content */}
        <div className="lg:col-span-3 space-y-6">
          {/* Tab Bar + View Toggle */}
          <div className="flex items-center justify-between">
            <div className="flex gap-6" style={{ borderBottom: `1px solid ${C.outlineVariant}` }}>
              {(['all', 'drafts', 'archived'] as const).map((tab) => (
                <button key={tab} onClick={() => setActiveTab(tab)}
                  className="pb-3 px-1 font-medium text-sm transition-all relative"
                  style={{ color: activeTab === tab ? C.primary : C.onSurfaceVariant }}>
                  {tab === 'all' ? 'All Categories' : tab.charAt(0).toUpperCase() + tab.slice(1)}
                  {activeTab === tab && (
                    <div className="absolute bottom-0 left-0 right-0 h-0.5" style={{ backgroundColor: C.primary }} />
                  )}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-1 rounded-lg p-1" style={{ backgroundColor: C.surfaceContainerLow }}>
              {(['grid', 'list'] as const).map((mode) => (
                <button key={mode} onClick={() => setViewMode(mode)}
                  className="p-2 rounded transition-all"
                  style={viewMode === mode ? { backgroundColor: '#fff', color: C.primary, boxShadow: '0 1px 3px rgba(0,0,0,0.1)' } : { color: C.onSurfaceVariant }}>
                  <span className="material-symbols-outlined text-xl">{mode === 'grid' ? 'grid_view' : 'list'}</span>
                </button>
              ))}
            </div>
          </div>

          {/* Categories Table */}
          <div className="rounded-xl overflow-hidden" style={{ background: C.glass, border: `1px solid ${C.outlineVariant}`, backdropFilter: 'blur(12px)' }}>
            {categories.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-16 text-center">
                <span className="material-symbols-outlined text-4xl mb-4" style={{ color: C.onSurfaceVariant }}>category</span>
                <h3 className="text-base font-semibold font-headline mb-2" style={{ color: C.onSurface }}>No categories yet</h3>
                <p className="text-sm max-w-sm" style={{ color: C.onSurfaceVariant }}>
                  Category management is under development. Categories will be available once the backend API is ready.
                </p>
              </div>
            ) : (
            <table className="w-full">
              <thead>
                <tr style={{ borderBottom: `1px solid ${C.outlineVariant}` }}>
                  <th className="px-6 py-4 text-left text-xs font-bold uppercase tracking-wider" style={{ color: C.onSurfaceVariant }}>Category Name & Type</th>
                  <th className="px-6 py-4 text-left text-xs font-bold uppercase tracking-wider" style={{ color: C.onSurfaceVariant }}>Usage Count</th>
                  <th className="px-6 py-4 text-left text-xs font-bold uppercase tracking-wider" style={{ color: C.onSurfaceVariant }}>Status</th>
                  <th className="px-6 py-4 text-left text-xs font-bold uppercase tracking-wider" style={{ color: C.onSurfaceVariant }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {categories.map((cat, idx) => (
                  <tr key={cat.id} className="transition-colors hover:bg-white/50"
                    style={{ borderBottom: idx < categories.length - 1 ? `1px solid ${C.outlineVariant}` : 'none' }}>
                    <td className="px-6 py-5">
                      <div className="flex items-center gap-3">
                        <div className="w-10 h-10 rounded-lg flex items-center justify-center" style={{ backgroundColor: 'rgba(0,67,38,0.08)' }}>
                          <span className="material-symbols-outlined" style={{ color: C.secondary }}>{cat.icon}</span>
                        </div>
                        <div>
                          <p className="font-semibold" style={{ color: C.onSurface }}>{cat.name}</p>
                          <p className="text-xs mt-0.5" style={{ color: C.onSurfaceVariant }}>
                            ID: {cat.id} • {cat.type}
                          </p>
                        </div>
                      </div>
                    </td>
                    <td className="px-6 py-5">
                      <div className="w-36">
                        <div className="flex items-center gap-2 mb-1.5">
                          <div className="flex-1 h-2 rounded-full overflow-hidden" style={{ backgroundColor: C.surfaceContainerHigh }}>
                            <div className="h-full rounded-full" style={{ width: `${usagePct(cat.usageCount, cat.maxUsage)}%`, backgroundColor: C.secondary }} />
                          </div>
                          <span className="text-xs font-bold" style={{ color: C.onSurface }}>{cat.usageCount.toLocaleString()}</span>
                        </div>
                      </div>
                    </td>
                    <td className="px-6 py-5">
                      <button onClick={() => setStatusToggle(prev => ({ ...prev, [cat.id]: !prev[cat.id] }))}
                        className="relative inline-flex items-center h-7 w-14 rounded-full transition-all duration-300"
                        style={{ backgroundColor: statusToggle[cat.id] ? 'rgba(0,67,38,0.15)' : 'rgba(186,26,26,0.15)', border: `1px solid ${statusToggle[cat.id] ? C.primary : C.error}` }}>
                        <span className="inline-block h-5 w-5 rounded-full bg-white shadow-md transition-transform"
                          style={{ transform: statusToggle[cat.id] ? 'translateX(28px)' : 'translateX(4px)' }} />
                      </button>
                      <span className="ml-2 text-xs font-semibold" style={{ color: statusToggle[cat.id] ? C.primary : C.error }}>
                        {statusToggle[cat.id] ? 'ACTIVE' : 'INACTIVE'}
                      </span>
                    </td>
                    <td className="px-6 py-5">
                      <div className="flex items-center gap-1">
                        <button className="p-2 rounded-lg transition-colors hover:bg-black/5" style={{ color: C.onSurfaceVariant }}>
                          <span className="material-symbols-outlined text-lg">edit</span>
                        </button>
                        <button className="p-2 rounded-lg transition-colors hover:bg-black/5" style={{ color: C.onSurfaceVariant }}>
                          <span className="material-symbols-outlined text-lg">delete</span>
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            )}
          </div>

          {/* Pagination */}
          <div className="flex items-center justify-between">
            <p className="text-sm" style={{ color: C.onSurfaceVariant }}>Showing {categories.length} categories</p>
            <div className="flex items-center gap-2">
              <button disabled={currentPage === 1} onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                className="px-4 py-2 rounded-lg text-sm font-medium disabled:opacity-40 transition-all"
                style={{ border: `1px solid ${C.outlineVariant}`, color: C.onSurfaceVariant }}>
                ‹ Previous
              </button>
              <span className="px-4 py-2 rounded-lg text-sm font-bold" style={{ color: C.onSurface }}>
                Page {currentPage}
              </span>
              <button onClick={() => setCurrentPage(p => p + 1)}
                className="px-4 py-2 rounded-lg text-sm font-medium transition-all"
                style={{ border: `1px solid ${C.outlineVariant}`, color: C.onSurfaceVariant }}>
                Next ›
              </button>
            </div>
          </div>
        </div>

        {/* Stats sidebar moved to left column above */}
      </div>

      {/* Archetype Distribution */}
      <div>
        <h2 className="text-xl font-extrabold font-headline mb-6" style={{ color: C.onSurface }}>
          Archetype Distribution
        </h2>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
          {archetypeData.map((a, i) => (
            <div key={i} className="rounded-xl p-6 transition-all hover:shadow-md"
              style={{ background: C.glass, border: `1px solid ${C.outlineVariant}`, backdropFilter: 'blur(12px)', borderTop: `3px solid ${a.color}` }}>
              <div className="flex items-start justify-between mb-3">
                <div className="w-12 h-12 rounded-xl flex items-center justify-center" style={{ backgroundColor: a.bgColor }}>
                  <span className="material-symbols-outlined" style={{ color: a.color }}>{a.icon}</span>
                </div>
              </div>
              <p className="text-sm font-bold" style={{ color: C.onSurface }}>{a.name}</p>
              <p className="text-xs mt-1" style={{ color: C.onSurfaceVariant }}>{a.count} {a.label}</p>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};

export default Categories;
