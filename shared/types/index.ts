// User roles in the system (matches Prisma schema)
export enum UserRole {
  SYSTEM_ADMIN = 'SYSTEM_ADMIN',
  PERSONNEL = 'PERSONNEL'
}

// Maintenance record status (matches Prisma schema)
export enum MaintenanceStatus {
  PENDING = 'PENDING',
  APPROVED = 'APPROVED',
  REJECTED = 'REJECTED'
}

// Criticality levels
export enum CriticalLevel {
  LOW = 'LOW',
  MEDIUM = 'MEDIUM',
  HIGH = 'HIGH',
  CRITICAL = 'CRITICAL'
}

// Notification types
export enum NotificationType {
  MAINTENANCE_DUE = 'MAINTENANCE_DUE',
  MAINTENANCE_OVERDUE = 'MAINTENANCE_OVERDUE',
  MAINTENANCE_APPROVED = 'MAINTENANCE_APPROVED',
  MAINTENANCE_REJECTED = 'MAINTENANCE_REJECTED',
  LOW_STOCK = 'LOW_STOCK',
  SYSTEM_ALERT = 'SYSTEM_ALERT',
  WORK_ORDER_ASSIGNED = 'WORK_ORDER_ASSIGNED',
  WORK_ORDER_COMPLETED = 'WORK_ORDER_COMPLETED',
  WORK_ORDER_OVERDUE = 'WORK_ORDER_OVERDUE'
}

// Stock movement types
export enum StockMovementType {
  IN = 'IN',
  OUT = 'OUT',
  TRANSFER = 'TRANSFER',
  ADJUSTMENT = 'ADJUSTMENT'
}

// Document categories
export enum DocumentCategory {
  MAINTENANCE_RECORD = 'MAINTENANCE_RECORD',
  TECHNICAL_MANUAL = 'TECHNICAL_MANUAL',
  USER_GUIDE = 'USER_GUIDE',
  GENERAL = 'GENERAL'
}

// Department types
export enum Department {
  TECHNICAL = 'TECHNICAL',
  PURCHASING = 'PURCHASING',
  FINANCE = 'FINANCE',
  MANAGEMENT = 'MANAGEMENT',
  GENERAL = 'GENERAL'
}

// Work Order types
export enum WorkOrderType {
  PLANNED = 'PLANNED',
  CORRECTIVE = 'CORRECTIVE',
  EMERGENCY = 'EMERGENCY'
}

export enum WorkOrderPriority {
  LOW = 'LOW',
  MEDIUM = 'MEDIUM',
  HIGH = 'HIGH',
  CRITICAL = 'CRITICAL'
}

export enum WorkOrderStatus {
  DRAFT = 'DRAFT',
  OPEN = 'OPEN',
  IN_PROGRESS = 'IN_PROGRESS',
  COMPLETED = 'COMPLETED',
  CANCELLED = 'CANCELLED'
}

// Sync status for offline records
export enum SyncStatus {
  SYNCED = 'SYNCED',
  PENDING = 'PENDING',
  CONFLICT = 'CONFLICT'
}

// Base entity with common fields
export interface BaseEntity {
  id: string;
  createdAt: Date;
  updatedAt: Date;
}

// Company
export interface Company extends BaseEntity {
  name: string;
  isActive: boolean;
}

// Rank (dinamik rütbe)
export interface Rank extends BaseEntity {
  name: string;
  level: number;
  canApprove: boolean;
  department: Department;
  permissions: string[];
  companyId: string;
}

// User
export interface User extends BaseEntity {
  email: string;
  name: string;
  role: UserRole;
  rankId?: string;
  rank?: Rank | null;
  companyId: string;
  isActive: boolean;
}

// Facility Type (Gemi, Workshop, Tesis vb.)
export interface FacilityType extends BaseEntity {
  name: string;
  description?: string;
  companyId: string;
}

// Facility (eski Vessel)
export interface Facility extends BaseEntity {
  name: string;
  identifier?: string; // IMO veya tesis kodu
  flag?: string;
  companyId: string;
  facilityTypeId?: string;
  facilityType?: FacilityType;
  isActive: boolean;
}

// System (sub-system of a facility)
export interface System extends BaseEntity {
  name: string;
  description?: string;
  facilityId: string;
}

// Part (direkt sisteme bağlı, makine kaldırıldı)
export interface Part extends BaseEntity {
  name: string;
  partNumber?: string;
  description?: string;
  criticality: CriticalLevel;
  maintenanceIntervalDays: number;
  warningDaysBefore: number;
  lastMaintenanceDate?: Date;
  nextMaintenanceDate?: Date;
  systemId: string;
}

// Maintenance Type (dinamik bakım tipi)
export interface MaintenanceType extends BaseEntity {
  name: string;
  description?: string;
  color?: string;
  companyId: string;
}

// Maintenance Record
export interface MaintenanceRecord extends BaseEntity {
  partId: string;
  performedById: string;
  approvedById?: string;
  performedDate: Date;
  performedTime?: string;
  workDescription: string;
  notes?: string;
  status: MaintenanceStatus;
  reviewComment?: string;
  approvedAt?: Date;
  maintenanceTypeId?: string;
  maintenanceType?: MaintenanceType;
}

// Inventory Item (envanter)
export interface InventoryItem extends BaseEntity {
  name: string;
  partNumber?: string;
  description?: string;
  unit: string;
  currentStock: number;
  minimumStock: number;
  location?: string;
  companyId: string;
  supplierId?: string;
  supplier?: Supplier;
}

// Stock Movement (stok hareketi)
export interface StockMovement {
  id: string;
  type: StockMovementType;
  quantity: number;
  previousStock: number;
  newStock: number;
  reason?: string;
  inventoryItemId: string;
  maintenanceRecordId?: string;
  performedById: string;
  createdAt: Date;
}

// Supplier (tedarikçi)
export interface Supplier extends BaseEntity {
  name: string;
  contactInfo?: string;
  email?: string;
  phone?: string;
  address?: string;
  companyId: string;
}

// Notification
export interface Notification extends BaseEntity {
  type: NotificationType;
  title: string;
  message: string;
  isRead: boolean;
  userId: string;
  metadata?: Record<string, any>;
}

// Document (döküman)
export interface Document {
  id: string;
  title?: string;
  description?: string;
  fileName: string;
  filePath: string;
  fileType: string;
  fileSize: number;
  category: DocumentCategory;
  maintenanceRecordId?: string;
  facilityId?: string;
  systemId?: string;
  partId?: string;
  uploadedById?: string;
  companyId?: string;
  createdAt: Date;
}

// Facility assignment for users (eski VesselAssignment)
export interface FacilityAssignment {
  id: string;
  userId: string;
  facilityId: string;
}

// Part assignment for users
export interface PartAssignment {
  id: string;
  userId: string;
  partId: string;
}

// API Response wrapper
export interface ApiResponse<T> {
  success: boolean;
  data?: T;
  error?: string;
  message?: string;
}

// Pagination
export interface PaginatedResponse<T> extends ApiResponse<T[]> {
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

// Login request/response
export interface LoginRequest {
  email: string;
  password: string;
}

export interface LoginResponse {
  token: string;
  user: User;
}

// Dashboard statistics
export interface DashboardStats {
  facilities: number;
  parts: number;
  upcomingMaintenance: number;
  overdueMaintenance: number;
  pendingApprovals: number;
  lowStockItems: number;
  openWorkOrders: number;
}

// Work Order
export interface WorkOrder extends BaseEntity {
  workOrderNumber: string;
  type: WorkOrderType;
  priority: WorkOrderPriority;
  status: WorkOrderStatus;
  title: string;
  description?: string;
  scheduledDate?: Date;
  dueDate?: Date;
  completedDate?: Date;
  estimatedHours?: number;
  actualHours?: number;
  notes?: string;
  facilityId?: string;
  systemId?: string;
  partId?: string;
  assignedToId?: string;
  createdById: string;
  completedById?: string;
  maintenanceRecordId?: string;
  companyId: string;
}

// Work Order Checklist
export interface WorkOrderChecklist {
  id: string;
  description: string;
  isCompleted: boolean;
  sortOrder: number;
  completedAt?: Date;
  workOrderId: string;
  completedById?: string;
}

// Permission constants
export const PERMISSIONS = {
  MAINTENANCE_VIEW: 'MAINTENANCE_VIEW',
  MAINTENANCE_CREATE: 'MAINTENANCE_CREATE',
  MAINTENANCE_APPROVE: 'MAINTENANCE_APPROVE',
  WORK_ORDER_VIEW: 'WORK_ORDER_VIEW',
  WORK_ORDER_CREATE: 'WORK_ORDER_CREATE',
  WORK_ORDER_MANAGE: 'WORK_ORDER_MANAGE',
  INVENTORY_VIEW: 'INVENTORY_VIEW',
  INVENTORY_MANAGE: 'INVENTORY_MANAGE',
  PURCHASE_REQUEST: 'PURCHASE_REQUEST',
  PURCHASE_APPROVE: 'PURCHASE_APPROVE',
  SUPPLIER_MANAGE: 'SUPPLIER_MANAGE',
  FINANCE_VIEW: 'FINANCE_VIEW',
  FINANCE_MANAGE: 'FINANCE_MANAGE',
  DOCUMENT_MANAGE: 'DOCUMENT_MANAGE',
  PERSONNEL_MANAGE: 'PERSONNEL_MANAGE',
} as const;

export type Permission = typeof PERMISSIONS[keyof typeof PERMISSIONS];
