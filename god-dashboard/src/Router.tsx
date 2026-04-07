import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { useAuthStore, selectIsAuthenticated } from '@/stores/authStore';
import { DashboardLayout } from '@/components/layout';
import Login from '@/pages/Login';
import DashboardOverview from '@/pages/DashboardOverview';
import Companies from '@/pages/Companies';
import Facilities from '@/pages/Facilities';
import PersonnelTracking from '@/pages/PersonnelTracking';
import Analytics from '@/pages/Analytics';
import Categories from '@/pages/Categories';
import ErrorMonitor from '@/pages/ErrorMonitor';
import FeedbackCenter from '@/pages/FeedbackCenter';
import AuditSecurity from '@/pages/AuditSecurity';
import ActivityLog from '@/pages/ActivityLog';
import Notifications from '@/pages/Notifications';
import Settings from '@/pages/Settings';

function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const isAuthenticated = useAuthStore(selectIsAuthenticated);
  if (!isAuthenticated) return <Navigate to="/login" replace />;
  return <DashboardLayout>{children}</DashboardLayout>;
}

export default function Router() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route
          path="/"
          element={
            <ProtectedRoute>
              <DashboardOverview />
            </ProtectedRoute>
          }
        />
        <Route
          path="/companies"
          element={
            <ProtectedRoute>
              <Companies />
            </ProtectedRoute>
          }
        />
        <Route
          path="/facilities"
          element={
            <ProtectedRoute>
              <Facilities />
            </ProtectedRoute>
          }
        />
        <Route
          path="/personnel"
          element={
            <ProtectedRoute>
              <PersonnelTracking />
            </ProtectedRoute>
          }
        />
        <Route
          path="/analytics"
          element={
            <ProtectedRoute>
              <Analytics />
            </ProtectedRoute>
          }
        />
        <Route
          path="/categories"
          element={
            <ProtectedRoute>
              <Categories />
            </ProtectedRoute>
          }
        />
        <Route
          path="/errors"
          element={
            <ProtectedRoute>
              <ErrorMonitor />
            </ProtectedRoute>
          }
        />
        <Route
          path="/feedback"
          element={
            <ProtectedRoute>
              <FeedbackCenter />
            </ProtectedRoute>
          }
        />
        <Route
          path="/activity-log"
          element={
            <ProtectedRoute>
              <ActivityLog />
            </ProtectedRoute>
          }
        />
        <Route
          path="/audit"
          element={
            <ProtectedRoute>
              <AuditSecurity />
            </ProtectedRoute>
          }
        />
        <Route
          path="/notifications"
          element={
            <ProtectedRoute>
              <Notifications />
            </ProtectedRoute>
          }
        />
        <Route
          path="/settings"
          element={
            <ProtectedRoute>
              <Settings />
            </ProtectedRoute>
          }
        />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
}
