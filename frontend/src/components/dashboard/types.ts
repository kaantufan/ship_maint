import React from 'react';

export interface WidgetProps {
  facilityId?: string;
  config?: Record<string, any>;
  onRemove?: () => void;
  onConfigure?: () => void;
  className?: string;
}

export interface WidgetDefinition {
  id: string;
  name: string;
  nameTR?: string;
  description: string;
  descriptionTR?: string;
  icon: string;
  category: 'operations' | 'maintenance' | 'analytics' | 'inventory' | 'compliance';
  component: React.ComponentType<WidgetProps>;
  defaultSize: { w: number; h: number };
  minSize: { w: number; h: number };
  maxSize?: { w: number; h: number };
  dataRequirements: DataRequirement[];
  defaultConfig?: Record<string, any>;
  requiresRole?: string[];
}

export interface DataRequirement {
  type: 'api' | 'websocket' | 'sensor';
  endpoint?: string;
  interval?: number;
  realTime?: boolean;
}

export interface GridItem {
  i: string;
  x: number;
  y: number;
  w: number;
  h: number;
  minW?: number;
  minH?: number;
  maxW?: number;
  maxH?: number;
  widgetId: string;
  config?: Record<string, any>;
}

export interface DashboardLayout {
  id: string;
  userId: string;
  facilityId: string;
  name: string;
  isDefault: boolean;
  widgets: GridItem[];
  createdAt: string;
  updatedAt: string;
}