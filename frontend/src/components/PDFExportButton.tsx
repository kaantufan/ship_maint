import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from './ui';
import { FileArrowDown as FileDown, CircleNotch as Loader2 } from '@phosphor-icons/react';
import api from '../services/client';

interface PDFExportButtonProps {
  reportId?: string;
  reportType?: 'work-order' | 'maintenance' | 'inventory' | 'custom';
  endpoint?: string;
  fileName?: string;
  size?: 'sm' | 'default' | 'lg';
  variant?: 'default' | 'secondary' | 'outline' | 'ghost';
  className?: string;
}

export default function PDFExportButton({
  reportId,
  reportType,
  endpoint,
  fileName,
  size = 'sm',
  variant = 'outline',
  className,
}: PDFExportButtonProps) {
  const { t } = useTranslation();
  const [isExporting, setIsExporting] = useState(false);

  const handleExport = async () => {
    setIsExporting(true);
    try {
      const url = endpoint || `/reports/${reportId}/export/pdf`;
      const response = await api.get(url, {
        responseType: 'blob',
        params: reportType ? { type: reportType } : undefined,
      });

      const blob = new Blob([response.data], { type: 'application/pdf' });
      const downloadUrl = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = downloadUrl;
      link.download = fileName || `report-${reportId || reportType || 'export'}.pdf`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(downloadUrl);
    } catch {
      console.error('PDF export failed');
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <Button
      variant={variant}
      size={size}
      onClick={handleExport}
      disabled={isExporting}
      leftIcon={isExporting ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileDown className="w-4 h-4" />}
      className={className}
    >
      {isExporting ? t('common.loading') : t('report.exportPDF')}
    </Button>
  );
}
