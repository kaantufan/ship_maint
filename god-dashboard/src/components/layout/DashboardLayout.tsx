import React from 'react';
import { Sidebar } from './Sidebar';
import { TopBar } from './TopBar';
import { Toast } from '@/components/shared';

interface DashboardLayoutProps {
  children: React.ReactNode;
}

export const DashboardLayout: React.FC<DashboardLayoutProps> = ({ children }) => {
  return (
    <div className="flex h-screen bg-background text-on-background font-body overflow-hidden">
      <Sidebar />
      <main className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden">
        <TopBar />
        <div className="flex-1 min-h-0 p-8 space-y-8 overflow-y-auto overflow-x-hidden">
          {children}
        </div>
      </main>
      <Toast />
    </div>
  );
};
