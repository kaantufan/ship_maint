import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { useFacilityStore } from '../store/facilityStore';
import { purchaseOrdersAPI, suppliersAPI, facilitiesAPI, partsAPI } from '../services/api';
import {
  Card,
  CardHeader,
  CardContent,
  Button,
  Input,
  Textarea,
  Select
} from '../components/ui';
import {
  Plus,
  Trash as Trash2,
  ArrowLeft,
  CircleNotch as Loader2,
  MagnifyingGlass as Search,
  Package
} from '@phosphor-icons/react';

interface POItem {
  id: string;
  partId?: string;
  description: string;
  quantity: number;
  unitPrice: number;
}

export default function PurchaseOrderCreate() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const currentFacility = useFacilityStore((s) => s.currentFacility);

  const [facilityId, setFacilityId] = useState(currentFacility?.id || '');
  const [supplierId, setSupplierId] = useState('');
  const [notes, setNotes] = useState('');
  const [items, setItems] = useState<POItem[]>([
    { id: crypto.randomUUID(), description: '', quantity: 1, unitPrice: 0 }
  ]);
  const [searchPartQuery, setSearchPartQuery] = useState('');
  const [selectedItemIndex, setSelectedItemIndex] = useState<number | null>(null);

  const { data: suppliersData } = useQuery({
    queryKey: ['suppliers'],
    queryFn: () => suppliersAPI.getAll()
  });

  const { data: facilitiesData } = useQuery({
    queryKey: ['facilities'],
    queryFn: () => facilitiesAPI.getAll()
  });

  const { data: partsData } = useQuery({
    queryKey: ['parts', 'search', searchPartQuery],
    queryFn: () => partsAPI.getAll({ search: searchPartQuery, facilityId }),
    enabled: searchPartQuery.length > 2 && selectedItemIndex !== null
  });

  const createMutation = useMutation({
    mutationFn: purchaseOrdersAPI.create,
    onSuccess: (data) => {
      navigate(`/purchase-orders/${data.data.id}`);
    }
  });

  const suppliers = suppliersData?.data || [];
  const facilities = facilitiesData?.data || [];
  const parts = partsData?.data || [];

  const addItem = () => {
    setItems(prev => [...prev, {
      id: crypto.randomUUID(),
      description: '',
      quantity: 1,
      unitPrice: 0
    }]);
  };

  const removeItem = (index: number) => {
    setItems(prev => prev.filter((_, i) => i !== index));
  };

  const updateItem = (index: number, updates: Partial<POItem>) => {
    setItems(prev => prev.map((item, i) => 
      i === index ? { ...item, ...updates } : item
    ));
  };

  const selectPart = (index: number, part: any) => {
    updateItem(index, {
      partId: part.id,
      description: part.name,
      unitPrice: part.lastPurchasePrice || 0
    });
    setSearchPartQuery('');
    setSelectedItemIndex(null);
  };

  const calculateTotals = () => {
    return items.reduce((sum, item) => sum + (item.quantity * item.unitPrice), 0);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    
    if (!facilityId || !supplierId || items.length === 0) return;
    
    await createMutation.mutateAsync({
      facilityId,
      supplierId,
      notes,
      items: items.map(item => ({
        partId: item.partId,
        description: item.description,
        quantity: item.quantity,
        unitPrice: item.unitPrice
      }))
    });
  };

  const isValid = facilityId && supplierId && items.every(item => 
    item.description && item.quantity > 0 && item.unitPrice >= 0
  );

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      {/* Header */}
      <div className="flex items-center gap-4">
        <Button variant="ghost" size="sm" onClick={() => navigate('/purchase-orders')}>
          <ArrowLeft className="w-4 h-4" />
        </Button>
        <h1 className="text-2xl font-bold text-[rgb(var(--n-text-0))]">
          {t('purchaseOrders.create.title')}
        </h1>
      </div>

      <form onSubmit={handleSubmit} className="space-y-6">
        {/* Basic Info */}
        <Card variant="elevated">
          <CardHeader title={t('purchaseOrders.create.basicInfo')} />
          <CardContent className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-medium text-[rgb(var(--n-text-0))] mb-1">
                  {t('purchaseOrders.facility')} *
                </label>
                <Select
                  value={facilityId}
                  onChange={(e) => setFacilityId(e.target.value)}
                  required
                >
                  <option value="">{t('purchaseOrders.selectFacility')}</option>
                  {facilities.map((facility: any) => (
                    <option key={facility.id} value={facility.id}>
                      {facility.name}
                    </option>
                  ))}
                </Select>
              </div>
              <div>
                <label className="block text-sm font-medium text-[rgb(var(--n-text-0))] mb-1">
                  {t('purchaseOrders.supplier')} *
                </label>
                <Select
                  value={supplierId}
                  onChange={(e) => setSupplierId(e.target.value)}
                  required
                >
                  <option value="">{t('purchaseOrders.selectSupplier')}</option>
                  {suppliers.map((supplier: any) => (
                    <option key={supplier.id} value={supplier.id}>
                      {supplier.name}
                    </option>
                  ))}
                </Select>
              </div>
            </div>
            <div>
              <label className="block text-sm font-medium text-[rgb(var(--n-text-0))] mb-1">
                {t('purchaseOrders.notes')}
              </label>
              <Textarea
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder={t('purchaseOrders.notesPlaceholder')}
                rows={3}
              />
            </div>
          </CardContent>
        </Card>

        {/* Items */}
        <Card variant="elevated">
          <CardHeader 
            title={t('purchaseOrders.items')}
            action={
              <Button
                type="button"
                variant="secondary"
                size="sm"
                leftIcon={<Plus className="w-4 h-4" />}
                onClick={addItem}
              >
                {t('purchaseOrders.addItem')}
              </Button>
            }
          />
          <CardContent className="space-y-4">
            {items.map((item, index) => (
              <div key={item.id} className="p-4 bg-[rgb(var(--n-panel-alt))]/30 rounded-lg space-y-4">
                <div className="flex items-start justify-between gap-4">
                  <div className="flex-1 space-y-4">
                    {/* Part Search */}
                    <div className="relative">
                      <label className="block text-xs font-medium text-[rgb(var(--n-muted))] mb-1">
                        {t('purchaseOrders.searchPart')}
                      </label>
                      <div className="relative">
                        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[rgb(var(--n-muted))]" />
                        <input
                          type="text"
                          value={selectedItemIndex === index ? searchPartQuery : ''}
                          onChange={(e) => {
                            setSearchPartQuery(e.target.value);
                            setSelectedItemIndex(index);
                          }}
                          onFocus={() => setSelectedItemIndex(index)}
                          placeholder={t('purchaseOrders.searchPartPlaceholder')}
                          className="w-full pl-10 pr-4 py-2 rounded-lg border border-[rgb(var(--n-border))] bg-[rgb(var(--n-panel))] text-[rgb(var(--n-text-0))] text-sm"
                        />
                      </div>
                      
                      {/* Part Search Results */}
                      {selectedItemIndex === index && searchPartQuery.length > 2 && parts.length > 0 && (
                        <div className="absolute z-10 w-full mt-1 bg-[rgb(var(--n-panel))] border border-[rgb(var(--n-border))] rounded-lg shadow-lg max-h-48 overflow-y-auto">
                          {parts.map((part: any) => (
                            <button
                              key={part.id}
                              type="button"
                              onClick={() => selectPart(index, part)}
                              className="w-full px-4 py-2 text-left hover:bg-[rgb(var(--n-accent))]/10 flex items-center gap-2"
                            >
                              <Package className="w-4 h-4 text-[rgb(var(--n-muted))]" />
                              <div>
                                <p className="text-sm text-[rgb(var(--n-text-0))]">{part.name}</p>
                                <p className="text-xs text-[rgb(var(--n-muted))]">{part.partNumber}</p>
                              </div>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* Description */}
                    <div>
                      <label className="block text-xs font-medium text-[rgb(var(--n-muted))] mb-1">
                        {t('purchaseOrders.item.description')} *
                      </label>
                      <Input
                        value={item.description}
                        onChange={(e) => updateItem(index, { description: e.target.value })}
                        placeholder={t('purchaseOrders.item.descriptionPlaceholder')}
                        required
                      />
                    </div>

                    {/* Quantity & Price */}
                    <div className="grid grid-cols-3 gap-4">
                      <div>
                        <label className="block text-xs font-medium text-[rgb(var(--n-muted))] mb-1">
                          {t('purchaseOrders.item.quantity')} *
                        </label>
                        <Input
                          type="number"
                          min="1"
                          value={item.quantity}
                          onChange={(e) => updateItem(index, { quantity: parseInt(e.target.value) || 1 })}
                          required
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-[rgb(var(--n-muted))] mb-1">
                          {t('purchaseOrders.item.unitPrice')} *
                        </label>
                        <Input
                          type="number"
                          min="0"
                          step="0.01"
                          value={item.unitPrice}
                          onChange={(e) => updateItem(index, { unitPrice: parseFloat(e.target.value) || 0 })}
                          required
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-[rgb(var(--n-muted))] mb-1">
                          {t('purchaseOrders.item.total')}
                        </label>
                        <div className="h-10 flex items-center px-3 bg-[rgb(var(--n-panel-alt))] rounded-lg text-[rgb(var(--n-text-0))] font-medium">
                          ${(item.quantity * item.unitPrice).toLocaleString()}
                        </div>
                      </div>
                    </div>
                  </div>

                  {items.length > 1 && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="text-[rgb(var(--n-crit))]"
                      onClick={() => removeItem(index)}
                    >
                      <Trash2 className="w-4 h-4" />
                    </Button>
                  )}
                </div>
              </div>
            ))}

            {/* Total */}
            <div className="flex items-center justify-between pt-4 border-t border-[rgb(var(--n-border))]">
              <p className="text-sm text-[rgb(var(--n-muted))]">
                {items.length} {t('purchaseOrders.itemsCount')}
              </p>
              <div className="text-right">
                <p className="text-sm text-[rgb(var(--n-muted))]">{t('purchaseOrders.total')}</p>
                <p className="text-2xl font-bold text-[rgb(var(--n-accent))]">
                  ${calculateTotals().toLocaleString()}
                </p>
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Actions */}
        <div className="flex items-center justify-end gap-4">
          <Button
            type="button"
            variant="secondary"
            onClick={() => navigate('/purchase-orders')}
          >
            {t('common.cancel')}
          </Button>
          <Button
            type="submit"
            variant="premium"
            disabled={!isValid || createMutation.isPending}
          >
            {createMutation.isPending ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <>
                <Plus className="w-4 h-4 mr-2" />
                {t('purchaseOrders.create.submit')}
              </>
            )}
          </Button>
        </div>
      </form>
    </div>
  );
}
