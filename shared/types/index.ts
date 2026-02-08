// User roles in the system
export enum UserRole {
  COMPANY_ADMIN = 'COMPANY_ADMIN',
  CHIEF_ENGINEER = 'CHIEF_ENGINEER',
  ENGINEER = 'ENGINEER',
  TECHNICAL_SUPERINTENDENT = 'TECHNICAL_SUPERINTENDENT',
  AUDITOR = 'AUDITOR'
}

// Maintenance record status
export enum MaintenanceStatus {
  PENDING = 'PENDING',
  IN_PROGRESS = 'IN_PROGRESS',
  COMPLETED = 'COMPLETED',
  APPROVED = 'APPROVED',
  REJECTED = 'REJECTED'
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
  licenseKey?: string;
  isActive: boolean;
}

// User
export interface User extends BaseEntity {
  email: string;
  name: string;
  role: UserRole;
  companyId: string;
  isActive: boolean;
}

// Vessel (Ship)
export interface Vessel extends BaseEntity {
  name: string;
  imoNumber: string;
  flag: string;
  vesselType: string;
  companyId: string;
}

// Equipment
export interface Equipment extends BaseEntity {
  name: string;
  category: string;
  location: string;
  manufacturer?: string;
  model?: string;
  serialNumber?: string;
  vesselId: string;
}

// Maintenance Schedule
export interface MaintenanceSchedule extends BaseEntity {
  equipmentId: string;
  maintenanceType: string;
  intervalDays?: number;
  intervalHours?: number;
  nextDueDate?: Date;
  nextDueHours?: number;
  lastPerformedDate?: Date;
  lastPerformedHours?: number;
}

// Maintenance Record
export interface MaintenanceRecord extends BaseEntity {
  equipmentId: string;
  scheduleId?: string;
  performedById: string;
  approvedById?: string;
  performedDate: Date;
  runningHours?: number;
  workDescription: string;
  status: MaintenanceStatus;
  syncStatus: SyncStatus;
  localVersion: number;
  syncedAt?: Date;
}

// Document (attached to maintenance record)
export interface Document extends BaseEntity {
  maintenanceRecordId: string;
  fileName: string;
  filePath: string;
  fileType: string;
  fileSize: number;
}

// Vessel access for users
export interface UserVesselAccess {
  userId: string;
  vesselId: string;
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
  totalEquipment: number;
  upcomingMaintenance: number;
  overdueMaintenance: number;
  completedThisMonth: number;
}
