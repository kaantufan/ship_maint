import { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Dialog, DialogContent, DialogHeader, DialogTitle, Button, Switch } from '../ui';
import { Input, Select } from '../ui';
import { getWidgetById } from './WidgetRegistry';
import type { GridItem } from './types';
import { FloppyDisk as Save, X } from '@phosphor-icons/react';

interface WidgetConfigDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  widget: GridItem | null;
  onSave: (config: Record<string, any>) => void;
}

// Config field definitions per widget
const WIDGET_CONFIG_FIELDS: Record<string, ConfigField[]> = {
  'workorder-status-pie': [
    { key: 'showLegend', type: 'boolean', label: 'Show Legend', labelTR: 'Lejantı Göster' },
    { key: 'showPercentages', type: 'boolean', label: 'Show Percentages', labelTR: 'Yüzdeleri Göster' },
  ],
  'sla-performance-bar': [
    { key: 'timeRange', type: 'select', label: 'Time Range', labelTR: 'Zaman Aralığı', options: [
      { value: '7d', label: '7 Days', labelTR: '7 Gün' },
      { value: '30d', label: '30 Days', labelTR: '30 Gün' },
      { value: '90d', label: '90 Days', labelTR: '90 Gün' },
    ]},
    { key: 'showTargets', type: 'boolean', label: 'Show Targets', labelTR: 'Hedefleri Göster' },
  ],
  'fleet-health-map': [
    { key: 'groupBy', type: 'select', label: 'Group By', labelTR: 'Grupla', options: [
      { value: 'system', label: 'System', labelTR: 'Sistem' },
      { value: 'location', label: 'Location', labelTR: 'Konum' },
      { value: 'type', label: 'Type', labelTR: 'Tip' },
    ]},
    { key: 'showAlerts', type: 'boolean', label: 'Show Alerts', labelTR: 'Uyarıları Göster' },
  ],
  'daily-tasks-list': [
    { key: 'maxItems', type: 'number', label: 'Max Items', labelTR: 'Maksimum Öğe', min: 5, max: 50 },
    { key: 'showPriority', type: 'boolean', label: 'Show Priority', labelTR: 'Önceliği Göster' },
  ],
  'stock-alerts': [
    { key: 'threshold', type: 'number', label: 'Low Stock Threshold', labelTR: 'Düşük Stok Eşiği', min: 1, max: 100 },
    { key: 'showRecommendations', type: 'boolean', label: 'Show Recommendations', labelTR: 'Önerileri Göster' },
  ],
  'sensor-live-chart': [
    { key: 'sensorType', type: 'select', label: 'Sensor Type', labelTR: 'Sensör Tipi', options: [
      { value: 'TEMPERATURE', label: 'Temperature', labelTR: 'Sıcaklık' },
      { value: 'VIBRATION', label: 'Vibration', labelTR: 'Titreşim' },
      { value: 'PRESSURE', label: 'Pressure', labelTR: 'Basınç' },
      { value: 'HUMIDITY', label: 'Humidity', labelTR: 'Nem' },
    ]},
    { key: 'timeWindow', type: 'select', label: 'Time Window', labelTR: 'Zaman Penceresi', options: [
      { value: '1h', label: '1 Hour', labelTR: '1 Saat' },
      { value: '6h', label: '6 Hours', labelTR: '6 Saat' },
      { value: '24h', label: '24 Hours', labelTR: '24 Saat' },
    ]},
  ],
  'cost-trend': [
    { key: 'period', type: 'select', label: 'Period', labelTR: 'Dönem', options: [
      { value: '7d', label: '7 Days', labelTR: '7 Gün' },
      { value: '30d', label: '30 Days', labelTR: '30 Gün' },
      { value: '90d', label: '90 Days', labelTR: '90 Gün' },
      { value: '365d', label: '1 Year', labelTR: '1 Yıl' },
    ]},
    { key: 'groupBy', type: 'select', label: 'Group By', labelTR: 'Grupla', options: [
      { value: 'category', label: 'Category', labelTR: 'Kategori' },
      { value: 'priority', label: 'Priority', labelTR: 'Öncelik' },
      { value: 'system', label: 'System', labelTR: 'Sistem' },
    ]},
  ],
  'prediction-cards': [
    { key: 'showMTBF', type: 'boolean', label: 'Show MTBF', labelTR: 'MTBF Göster' },
    { key: 'showFailureProbability', type: 'boolean', label: 'Show Failure Probability', labelTR: 'Arıza Olasılığını Göster' },
  ],
};

interface ConfigField {
  key: string;
  type: 'boolean' | 'number' | 'select' | 'text';
  label: string;
  labelTR?: string;
  min?: number;
  max?: number;
  options?: { value: string; label: string; labelTR?: string }[];
}

export default function WidgetConfigDialog({ open, onOpenChange, widget, onSave }: WidgetConfigDialogProps) {
  const { t, i18n } = useTranslation();
  const isTR = i18n.language === 'tr';
  const [localConfig, setLocalConfig] = useState<Record<string, any>>({});

  useEffect(() => {
    if (widget) {
      setLocalConfig({ ...(widget.config || {}) });
    }
  }, [widget]);

  if (!widget) return null;

  const widgetDef = getWidgetById(widget.widgetId);
  if (!widgetDef) return null;

  const fields = WIDGET_CONFIG_FIELDS[widget.widgetId] || [];

  const handleFieldChange = (key: string, value: any) => {
    setLocalConfig(prev => ({ ...prev, [key]: value }));
  };

  const handleSave = () => {
    onSave(localConfig);
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            {isTR ? (widgetDef.nameTR || widgetDef.name) : widgetDef.name} — {t('common.configure')}
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-4 mt-4">
          {fields.length === 0 ? (
            <p className="text-sm text-[rgb(var(--n-muted))]">
              {t('dashboard.widgets.noConfig')}
            </p>
          ) : (
            fields.map((field) => (
              <div key={field.key} className="space-y-1">
                <label className="text-sm font-medium text-[rgb(var(--n-text-0))]">
                  {isTR ? (field.labelTR || field.label) : field.label}
                </label>

                {field.type === 'boolean' && (
                  <Switch
                    checked={!!localConfig[field.key]}
                    onCheckedChange={(checked: boolean) => handleFieldChange(field.key, checked)}
                  />
                )}

                {field.type === 'number' && (
                  <Input
                    type="number"
                    value={localConfig[field.key] ?? ''}
                    min={field.min}
                    max={field.max}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      handleFieldChange(field.key, parseInt(e.target.value) || 0)
                    }
                  />
                )}

                {field.type === 'select' && (
                  <Select
                    value={localConfig[field.key] ?? ''}
                    onChange={(e: React.ChangeEvent<HTMLSelectElement>) =>
                      handleFieldChange(field.key, e.target.value)
                    }
                  >
                    {field.options?.map(opt => (
                      <option key={opt.value} value={opt.value}>
                        {isTR ? (opt.labelTR || opt.label) : opt.label}
                      </option>
                    ))}
                  </Select>
                )}

                {field.type === 'text' && (
                  <Input
                    type="text"
                    value={localConfig[field.key] ?? ''}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      handleFieldChange(field.key, e.target.value)
                    }
                  />
                )}
              </div>
            ))
          )}

          <div className="flex justify-end gap-2 pt-4 border-t border-[rgb(var(--n-border))]/30">
            <Button
              variant="secondary"
              size="sm"
              leftIcon={<X className="w-4 h-4" />}
              onClick={() => onOpenChange(false)}
            >
              {t('common.cancel')}
            </Button>
            <Button
              variant="default"
              size="sm"
              leftIcon={<Save className="w-4 h-4" />}
              onClick={handleSave}
            >
              {t('common.save')}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
