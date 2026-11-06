export interface AdminUser {
  id: string;
  email: string;
  name: string;
  role: 'SUPER_ADMIN' | 'PLATFORM_ADMIN' | 'PLATFORM_SUPPORT';
  isActive: boolean;
  lastLoginAt: string | null;
  createdAt: string;
}

export interface Company {
  id: string;
  name: string;
  subdomain: string;
  customDomain: string | null;
  isActive: boolean;
  status: 'active' | 'suspended' | 'trial';
  plan: 'basic' | 'pro' | 'enterprise';
  logoUrl: string | null;
  maxUsers: number;
  maxFacilities: number;
  billingEmail: string | null;
  subscriptionStartDate: string | null;
  subscriptionEndDate: string | null;
  trialEndsAt: string | null;
  suspendedAt: string | null;
  suspendedReason: string | null;
  createdAt: string;
  updatedAt: string;
  _count?: {
    users: number;
    facilities: number;
  };
}

export interface User {
  id: string;
  email: string;
  username: string | null;
  name: string;
  role: 'SUPER_ADMIN' | 'ADMIN' | 'MANAGER' | 'TECHNICIAN' | 'VIEWER' | 'REQUESTER';
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  isActive: boolean;
  companyId: string;
  rankId: string | null;
  emailVerified: boolean;
  twoFactorEnabled: boolean;
  onboardingCompleted: boolean;
  lastLoginAt?: string | null;
  createdAt: string;
  updatedAt: string;
  company?: { id: string; name: string };
  rank?: { id: string; name: string; level: number };
}

export interface ErrorLog {
  id: string;
  type: string;
  severity: 'info' | 'warning' | 'error' | 'critical';
  message: string;
  stackTrace: string | null;
  endpoint: string | null;
  method: string | null;
  statusCode: number | null;
  userId: string | null;
  companyId: string | null;
  ipAddress: string | null;
  userAgent: string | null;
  metadata: Record<string, unknown> | null;
  createdAt: string;
  company?: { id: string; name: string };
  user?: { id: string; name: string; email: string };
}

export interface Feedback {
  id: string;
  type: 'BUG' | 'FEATURE_REQUEST' | 'IMPROVEMENT' | 'OTHER';
  title: string;
  description: string;
  status: 'NEW' | 'REVIEWED' | 'IN_PROGRESS' | 'RESOLVED' | 'DISMISSED';
  adminNote: string | null;
  userId: string;
  companyId: string;
  createdAt: string;
  updatedAt: string;
  user?: { id: string; name: string; email: string; role?: string };
  company?: { id: string; name: string };
}

export interface GodAuditLog {
  id: string;
  action: string;
  adminUserId: string;
  targetCompanyId: string | null;
  targetUserId: string | null;
  description: string | null;
  metadata: Record<string, unknown> | null;
  ipAddress: string | null;
  userAgent: string | null;
  sessionId: string | null;
  createdAt: string;
  adminUser?: { id: string; name: string; email: string };
  targetCompany?: { id: string; name: string };
}

export interface AdminAuditLog {
  id: string;
  action: string;
  targetCompanyId: string | null;
  targetUserId: string | null;
  description: string | null;
  metadata: Record<string, unknown> | null;
  ipAddress: string | null;
  adminUserId: string;
  createdAt: string;
  adminUser?: { id: string; name: string; email: string };
}

export interface Session {
  id: string;
  token: string;
  userId: string;
  companyId: string;
  expiresAt: string;
  createdAt: string;
  userAgent: string | null;
  ipAddress: string | null;
  user?: { id: string; name: string; email: string; role: string };
  company?: { id: string; name: string };
}

export interface Notification {
  id: string;
  type: string;
  title: string;
  message: string;
  isRead: boolean;
  metadata: Record<string, unknown> | null;
  userId: string;
  createdAt: string;
}

export interface SystemHealth {
  memory: {
    heapUsed: number;
    heapTotal: number;
    rss: number;
    external: number;
  };
  cpu: { model: string; count: number; usage: number };
  uptime: number;
  dbLatency: number;
  apiStats: {
    totalRequests24h: number;
    totalErrors24h: number;
    errorRate: number;
  };
}

export interface HealthScore {
  score: number;
  grade: 'healthy' | 'attention' | 'risk';
  breakdown: Record<string, number>;
  trend: number;
  alerts: string[];
}

export interface HeatmapCell {
  day: number;
  hour: number;
  count: number;
}

export interface ActivityHours {
  heatmap: HeatmapCell[];
  peakHours: { start: number; end: number };
  averageDailyActive: number;
  totalActions: number;
}

export interface PaginatedResponse<T> {
  data: T[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

export interface OverviewStats {
  // Backend returns these field names from /admin/dashboard
  totalTenants: number;
  activeTenants: number;
  suspendedTenants: number;
  trialTenants: number;
  totalUsers: number;
  activeUsers: number;
  planDistribution: Array<{ plan: string; count: number }>;
  recentTenants: Company[];
  // Aliases for backward compat with UI code
  totalCompanies?: number;
  activeCompanies?: number;
  suspendedCompanies?: number;
  trialCompanies?: number;
  activeUsers24h?: number;
  totalPersonnel?: number;
  openWorkOrders?: number;
}

export interface DashboardStats {
  totalErrors24h: number;
  criticalErrors24h: number;
  errorsByType: Array<{ type: string; _count: number }>;
  errorsByCompany: Array<{ companyId: string; companyName: string; _count: number }>;
  activeSessionCount: number;
  recentGodActivity: GodAuditLog[];
}

export interface Personnel {
  id: string;
  name: string;
  email: string;
  role: string;
  status: string;
  isActive: boolean;
  companyId: string;
  companyName: string;
  rankName: string | null;
  lastLoginAt: string | null;
  actionCount: number;
  createdAt: string;
}
