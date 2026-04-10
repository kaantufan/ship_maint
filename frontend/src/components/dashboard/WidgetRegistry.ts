import { lazy } from 'react';
import type { WidgetDefinition } from './types';

const WorkOrderStatusPie = lazy(() => import('./widgets/WorkOrderStatusPie'));
const SLAPerformanceBar = lazy(() => import('./widgets/SLAPerformanceBar'));
const FleetHealthMap = lazy(() => import('./widgets/FleetHealthMap'));
const DailyTasksList = lazy(() => import('./widgets/DailyTasksList'));
const StockAlerts = lazy(() => import('./widgets/StockAlerts'));
const SensorLiveChart = lazy(() => import('./widgets/SensorLiveChart'));
const CostTrend = lazy(() => import('./widgets/CostTrend'));
const PredictionCards = lazy(() => import('./widgets/PredictionCards'));

export const WIDGET_REGISTRY: WidgetDefinition[] = [
  {
    id: 'workorder-status-pie',
    name: 'Work Order Status',
    nameTR: 'İş Emri Durumu',
    description: 'Visual breakdown of work orders by status',
    descriptionTR: 'İş emirlerinin durum bazlı dağılımı',
    icon: 'pie-chart',
    category: 'operations',
    component: WorkOrderStatusPie,
    defaultSize: { w: 4, h: 4 },
    minSize: { w: 3, h: 3 },
    dataRequirements: [
      { type: 'api', endpoint: '/api/work-orders/stats', interval: 60000 }
    ],
    defaultConfig: { showLegend: true, showPercentages: true }
  },
  {
    id: 'sla-performance-bar',
    name: 'SLA Performance',
    nameTR: 'SLA Performansı',
    description: 'SLA compliance metrics with visual indicators',
    descriptionTR: 'Görsel göstergelerle SLA uyum metrikleri',
    icon: 'bar-chart',
    category: 'compliance',
    component: SLAPerformanceBar,
    defaultSize: { w: 6, h: 3 },
    minSize: { w: 4, h: 2 },
    dataRequirements: [
      { type: 'api', endpoint: '/api/sla/performance', interval: 300000 }
    ],
    defaultConfig: { timeRange: '7d', showTargets: true }
  },
  {
    id: 'fleet-health-map',
    name: 'Fleet Health Map',
    nameTR: 'Filo Sağlık Haritası',
    description: 'Health status overview of all fleet assets',
    descriptionTR: 'Tüm filo varlıklarının sağlık durumu özeti',
    icon: 'map',
    category: 'maintenance',
    component: FleetHealthMap,
    defaultSize: { w: 6, h: 5 },
    minSize: { w: 4, h: 4 },
    dataRequirements: [
      { type: 'api', endpoint: '/api/parts/health', interval: 60000 },
      { type: 'api', endpoint: '/api/sensor-readings/latest', interval: 30000 }
    ],
    defaultConfig: { groupBy: 'system', showAlerts: true }
  },
  {
    id: 'daily-tasks-list',
    name: "Today's Tasks",
    nameTR: "Günlük Görevler",
    description: 'List of work orders scheduled for today',
    descriptionTR: 'Bugün planlanan iş emirleri listesi',
    icon: 'list-checks',
    category: 'operations',
    component: DailyTasksList,
    defaultSize: { w: 4, h: 6 },
    minSize: { w: 3, h: 4 },
    dataRequirements: [
      { type: 'api', endpoint: '/api/work-orders/today', interval: 60000 }
    ],
    defaultConfig: { maxItems: 10, showPriority: true }
  },
  {
    id: 'stock-alerts',
    name: 'Stock Alerts',
    nameTR: 'Stok Uyarıları',
    description: 'Low inventory alerts and reorder recommendations',
    descriptionTR: 'Düşük envanter uyarıları ve yeniden sipariş önerileri',
    icon: 'package-alert',
    category: 'inventory',
    component: StockAlerts,
    defaultSize: { w: 4, h: 4 },
    minSize: { w: 3, h: 3 },
    dataRequirements: [
      { type: 'api', endpoint: '/api/parts/low-stock', interval: 300000 }
    ],
    defaultConfig: { threshold: 10, showRecommendations: true }
  },
  {
    id: 'sensor-live-chart',
    name: 'Live Sensor Data',
    nameTR: 'Canlı Sensör Verisi',
    description: 'Real-time sensor readings with trend visualization',
    descriptionTR: 'Trend görselleştirmeli gerçek zamanlı sensör okumaları',
    icon: 'activity',
    category: 'analytics',
    component: SensorLiveChart,
    defaultSize: { w: 6, h: 4 },
    minSize: { w: 4, h: 3 },
    dataRequirements: [
      { type: 'websocket', endpoint: '/ws/sensors', realTime: true },
      { type: 'api', endpoint: '/api/sensor-readings/history', interval: 60000 }
    ],
    defaultConfig: { sensorType: 'TEMPERATURE', timeWindow: '1h' }
  },
  {
    id: 'cost-trend',
    name: 'Cost Trend',
    nameTR: 'Maliyet Trendi',
    description: 'Maintenance cost analysis over time',
    descriptionTR: 'Zaman içinde bakım maliyeti analizi',
    icon: 'trending-up',
    category: 'analytics',
    component: CostTrend,
    defaultSize: { w: 6, h: 4 },
    minSize: { w: 4, h: 3 },
    dataRequirements: [
      { type: 'api', endpoint: '/api/work-orders/costs', interval: 300000 }
    ],
    defaultConfig: { period: '30d', groupBy: 'category' }
  },
  {
    id: 'prediction-cards',
    name: 'AI Predictions',
    nameTR: 'AI Tahminleri',
    description: 'Predictive maintenance insights and failure forecasts',
    descriptionTR: 'Kestirimci bakım içgörüleri ve arıza tahminleri',
    icon: 'brain',
    category: 'analytics',
    component: PredictionCards,
    defaultSize: { w: 4, h: 5 },
    minSize: { w: 3, h: 4 },
    dataRequirements: [
      { type: 'api', endpoint: '/api/predictions', interval: 600000 }
    ],
    defaultConfig: { showMTBF: true, showFailureProbability: true },
    requiresRole: ['ADMIN', 'MANAGER']
  }
];

export function getWidgetById(id: string): WidgetDefinition | undefined {
  return WIDGET_REGISTRY.find(w => w.id === id);
}

export function getWidgetsByCategory(category: string): WidgetDefinition[] {
  return WIDGET_REGISTRY.filter(w => w.category === category);
}

export function getAllCategories(): string[] {
  return [...new Set(WIDGET_REGISTRY.map(w => w.category))];
}
