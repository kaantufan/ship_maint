import { useState, useMemo, useCallback, Suspense } from 'react';
import { useTranslation } from 'react-i18next';
import GridLayout from 'react-grid-layout';

// react-grid-layout exports Responsive & WidthProvider at runtime
const RGL = GridLayout as unknown as {
  WidthProvider: (component: any) => any;
  Responsive: any;
};

interface RGLLayout {
  i: string;
  x: number;
  y: number;
  w: number;
  h: number;
  minW?: number;
  minH?: number;
  maxW?: number;
  maxH?: number;
}
import { WidgetProps, GridItem, DashboardLayout } from './types';
import { WIDGET_REGISTRY, getWidgetById } from './WidgetRegistry';
import { Card, Button, Dialog, DialogContent, DialogHeader, DialogTitle } from '../ui';
import WidgetConfigDialog from './WidgetConfigDialog';
import { useDashboardLayout } from '../../hooks/useDashboardLayout';
import { useFacilityStore } from '../../store/facilityStore';
import { Plus, X, SquaresFour as LayoutGrid, GearSix as Settings, DotsSixVertical as GripVertical } from '@phosphor-icons/react';
import 'react-grid-layout/css/styles.css';

const ResponsiveGridLayout = RGL.WidthProvider(RGL.Responsive);

interface WidgetGridProps {
  className?: string;
  readOnly?: boolean;
}

export default function WidgetGrid({ className, readOnly = false }: WidgetGridProps) {
  const { t } = useTranslation();
  const currentFacility = useFacilityStore((s) => s.currentFacility);
  const { currentLayout, saveLayout, isLoading } = useDashboardLayout(currentFacility?.id);

  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [isConfigOpen, setIsConfigOpen] = useState(false);
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [editingWidget, setEditingWidget] = useState<GridItem | null>(null);
  const [mounted, setMounted] = useState(false);

  if (!mounted) {
    setTimeout(() => setMounted(true), 0);
  }

  const widgets = useMemo(() => {
    return currentLayout?.widgets || [];
  }, [currentLayout]);

  // Convert GridItem[] to react-grid-layout RGLLayout[]
  const gridLayouts = useMemo(() => {
    const lg: RGLLayout[] = widgets.map((item: GridItem) => ({
      i: item.i,
      x: item.x,
      y: item.y,
      w: item.w,
      h: item.h,
      minW: item.minW,
      minH: item.minH,
      maxW: item.maxW,
      maxH: item.maxH,
    }));
    return { lg, md: lg, sm: lg.map(l => ({ ...l, w: Math.min(l.w, 6), x: 0 })) };
  }, [widgets]);

  const handleLayoutChange = useCallback((layout: RGLLayout[]) => {
    if (!currentLayout || readOnly || !mounted) return;

    // Merge position changes from react-grid-layout back into widget items
    const updatedWidgets = widgets.map((widget: GridItem) => {
      const layoutItem = layout.find(l => l.i === widget.i);
      if (!layoutItem) return widget;
      return {
        ...widget,
        x: layoutItem.x,
        y: layoutItem.y,
        w: layoutItem.w,
        h: layoutItem.h,
      };
    });

    // Only save if positions actually changed
    const hasChanged = updatedWidgets.some((w: GridItem, idx: number) => {
      const orig = widgets[idx];
      return w.x !== orig.x || w.y !== orig.y || w.w !== orig.w || w.h !== orig.h;
    });

    if (hasChanged) {
      const layoutToSave: DashboardLayout = {
        ...currentLayout,
        widgets: updatedWidgets,
      };
      saveLayout(layoutToSave);
    }
  }, [currentLayout, readOnly, mounted, widgets, saveLayout]);

  const handleAddWidget = (widgetId: string) => {
    const widget = getWidgetById(widgetId);
    if (!widget || !currentLayout) return;

    const newItem: GridItem = {
      i: `${widgetId}-${Date.now()}`,
      x: 0,
      y: Infinity,
      w: widget.defaultSize.w,
      h: widget.defaultSize.h,
      minW: widget.minSize?.w,
      minH: widget.minSize?.h,
      widgetId,
      config: widget.defaultConfig
    };

    const layoutToSave: DashboardLayout = {
      ...currentLayout,
      widgets: [...widgets, newItem]
    };
    saveLayout(layoutToSave);
    setIsAddModalOpen(false);
  };

  const handleRemoveWidget = (itemId: string) => {
    if (!currentLayout || readOnly) return;

    const layoutToSave: DashboardLayout = {
      ...currentLayout,
      widgets: widgets.filter((w: GridItem) => w.i !== itemId)
    };
    saveLayout(layoutToSave);
  };

  const handleConfigureWidget = (item: GridItem) => {
    setEditingWidget(item);
    setIsConfigOpen(true);
  };

  const handleSaveConfig = (newConfig: Record<string, any>) => {
    if (!currentLayout || !editingWidget || readOnly) return;

    const layoutToSave: DashboardLayout = {
      ...currentLayout,
      widgets: widgets.map((w: GridItem) =>
        w.i === editingWidget.i ? { ...w, config: { ...w.config, ...newConfig } } : w
      )
    };
    saveLayout(layoutToSave);
    setIsConfigOpen(false);
    setEditingWidget(null);
  };

  const filteredWidgets = useMemo(() => {
    if (selectedCategory === 'all') return WIDGET_REGISTRY;
    return WIDGET_REGISTRY.filter(w => w.category === selectedCategory);
  }, [selectedCategory]);

  const categories = useMemo(() => {
    return ['all', ...new Set(WIDGET_REGISTRY.map(w => w.category))];
  }, []);

  const renderWidget = (item: GridItem) => {
    const widgetDef = getWidgetById(item.widgetId);
    if (!widgetDef) return null;

    const WidgetComponent = widgetDef.component;
    const props: WidgetProps = {
      facilityId: currentFacility?.id,
      config: item.config,
      onRemove: readOnly ? undefined : () => handleRemoveWidget(item.i),
      onConfigure: readOnly ? undefined : () => handleConfigureWidget(item)
    };

    return (
      <Suspense fallback={
        <Card variant="elevated" className="h-full flex items-center justify-center">
          <div className="w-6 h-6 border-2 border-[rgb(var(--n-accent))] border-t-transparent rounded-full animate-spin" />
        </Card>
      }>
        <WidgetComponent {...props} />
      </Suspense>
    );
  };

  if (isLoading || !mounted) {
    return (
      <div className={`grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 ${className}`}>
        {[1, 2, 3, 4].map(i => (
          <Card key={i} variant="elevated" className="h-64 animate-pulse" />
        ))}
      </div>
    );
  }

  return (
    <div className={`space-y-4 ${className}`}>
      {!readOnly && (
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <LayoutGrid className="w-5 h-5 text-[rgb(var(--n-accent))]" />
            <h2 className="text-lg font-semibold text-[rgb(var(--n-text-0))]">
              {currentLayout?.name || t('dashboard.widgets.title')}
            </h2>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-xs text-[rgb(var(--n-muted))]">
              {widgets.length} {t('dashboard.widgets.count')}
            </span>
            <Button
              variant="secondary"
              size="sm"
              leftIcon={<Plus className="w-4 h-4" />}
              onClick={() => setIsAddModalOpen(true)}
            >
              {t('dashboard.widgets.addWidget')}
            </Button>
          </div>
        </div>
      )}

      {widgets.length === 0 ? (
        <Card variant="elevated" className="h-64 flex flex-col items-center justify-center">
          <LayoutGrid className="w-12 h-12 text-[rgb(var(--n-muted))] mb-4" />
          <p className="text-sm font-medium text-[rgb(var(--n-text-0))]">
            {t('dashboard.widgets.emptyTitle')}
          </p>
          <p className="text-xs text-[rgb(var(--n-muted))] mt-1">
            {t('dashboard.widgets.emptyDescription')}
          </p>
          {!readOnly && (
            <Button
              variant="secondary"
              size="sm"
              className="mt-4"
              leftIcon={<Plus className="w-4 h-4" />}
              onClick={() => setIsAddModalOpen(true)}
            >
              {t('dashboard.widgets.addFirst')}
            </Button>
          )}
        </Card>
      ) : (
        <ResponsiveGridLayout
          className="widget-grid-layout"
          layouts={gridLayouts}
          breakpoints={{ lg: 1200, md: 768, sm: 0 }}
          cols={{ lg: 12, md: 8, sm: 4 }}
          rowHeight={60}
          isDraggable={!readOnly}
          isResizable={!readOnly}
          draggableHandle=".widget-drag-handle"
          onLayoutChange={handleLayoutChange}
          compactType="vertical"
          margin={[16, 16]}
        >
          {widgets.map((item: GridItem) => (
            <div key={item.i} className="relative group">
              {!readOnly && (
                <div className="absolute top-2 right-2 z-20 opacity-0 group-hover:opacity-100 transition-opacity flex gap-1">
                  <button
                    className="widget-drag-handle p-1.5 rounded bg-[rgb(var(--n-panel))] shadow-md hover:bg-[rgb(var(--n-accent))]/10 cursor-grab active:cursor-grabbing"
                    title={t('common.drag')}
                  >
                    <GripVertical className="w-4 h-4 text-[rgb(var(--n-muted))] hover:text-[rgb(var(--n-accent))]" />
                  </button>
                  <button
                    className="p-1.5 rounded bg-[rgb(var(--n-panel))] shadow-md hover:bg-[rgb(var(--n-accent))]/10"
                    title={t('common.configure')}
                    onClick={() => handleConfigureWidget(item)}
                  >
                    <Settings className="w-4 h-4 text-[rgb(var(--n-muted))] hover:text-[rgb(var(--n-accent))]" />
                  </button>
                  <button
                    className="p-1.5 rounded bg-[rgb(var(--n-panel))] shadow-md hover:bg-[rgb(var(--n-crit))]/10"
                    title={t('common.remove')}
                    onClick={() => handleRemoveWidget(item.i)}
                  >
                    <X className="w-4 h-4 text-[rgb(var(--n-muted))] hover:text-[rgb(var(--n-crit))]" />
                  </button>
                </div>
              )}
              {renderWidget(item)}
            </div>
          ))}
        </ResponsiveGridLayout>
      )}

      {/* Add Widget Modal */}
      <Dialog open={isAddModalOpen} onOpenChange={setIsAddModalOpen}>
        <DialogContent className="max-w-lg max-h-[80vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{t('dashboard.widgets.addWidget')}</DialogTitle>
          </DialogHeader>

          <div className="flex gap-2 flex-wrap mb-4">
            {categories.map(cat => (
              <button
                key={cat}
                className={`px-3 py-1 text-xs rounded-full border transition-colors ${
                  selectedCategory === cat
                    ? 'bg-[rgb(var(--n-accent))] text-white border-[rgb(var(--n-accent))]'
                    : 'bg-[rgb(var(--n-panel))] text-[rgb(var(--n-text-1))] border-[rgb(var(--n-border))]/30 hover:border-[rgb(var(--n-accent))]/50'
                }`}
                onClick={() => setSelectedCategory(cat)}
              >
                {cat === 'all' ? t('common.all') : cat}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {filteredWidgets.map(widget => (
              <Card
                key={widget.id}
                variant="elevated"
                className="p-3 cursor-pointer hover:border-[rgb(var(--n-accent))]/50 transition-colors"
                onClick={() => handleAddWidget(widget.id)}
              >
                <div className="flex items-start gap-3">
                  <div className="p-2 rounded-lg bg-[rgb(var(--n-accent))]/10">
                    {widget.icon}
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium text-[rgb(var(--n-text-0))] truncate">
                      {widget.name}
                    </p>
                    <p className="text-xs text-[rgb(var(--n-muted))] mt-0.5 line-clamp-2">
                      {widget.description}
                    </p>
                  </div>
                </div>
              </Card>
            ))}
          </div>
        </DialogContent>
      </Dialog>

      {/* Widget Config Dialog */}
      <WidgetConfigDialog
        open={isConfigOpen}
        onOpenChange={(open) => {
          setIsConfigOpen(open);
          if (!open) setEditingWidget(null);
        }}
        widget={editingWidget}
        onSave={handleSaveConfig}
      />
    </div>
  );
}
        