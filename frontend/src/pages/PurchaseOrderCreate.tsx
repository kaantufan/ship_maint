import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { useFacilityStore } from '../store/facilityStore';
import { purchaseOrdersAPI, suppliersAPI, facilitiesAPI, partsAPI } from '../services/api';
import { queryKeys } from '../services/queryKeys';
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
import ConfirmDialog from '../components/ConfirmDialog';
import FormErrorSummary from '../components/FormErrorSummary';
import { useUnsavedChangesGuard } from '../hooks/useUnsavedChangesGuard';
import { offlineMutationMessage } from '../db/offlinePolicy';
import Decimal from 'decimal.js';
import { parseMoneyDecimalString, parseQuantityDecimalString, type DecimalString } from '../lib/decimalString';

type CommercialInput = DecimalString | number | string;

interface POItem {
  id: string;
  partId?: string;
  description: string;
  // Keep the initial integer defaults compatible with the old form tests and
  // callers; edited values are canonical decimal strings and the API wrapper
  // normalizes both forms before sending them over HTTP.
  quantity: CommercialInput;
  unitPrice: CommercialInput;
}

interface EditablePurchaseOrder {
  id: string;
  facilityId: string;
  version: number;
  poNumber?: unknown;
  vendorName?: unknown;
  notes?: unknown;
  items?: Array<{
    id: string;
    partId?: string | null;
    description?: string;
    quantity?: unknown;
    quantityDecimal?: unknown;
    unitPrice?: unknown;
    unitPriceDecimal?: unknown;
  }>;
}

/** Without `purchaseOrder` this is the create page; with it, the edit form of that DRAFT order (shown by its detail page). */
export default function PurchaseOrderCreate({ purchaseOrder, onClose }: { purchaseOrder?: EditablePurchaseOrder; onClose?: () => void } = {}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const currentFacility = useFacilityStore((s) => s.currentFacility);

  const initialFacilityId = purchaseOrder?.facilityId ?? currentFacility?.id ?? '';
  const initialNotes = typeof purchaseOrder?.notes === 'string' ? purchaseOrder.notes : '';
  const [initialItems] = useState<POItem[]>(() => (purchaseOrder?.items
    ? purchaseOrder.items.map((item) => ({
      id: item.id,
      partId: item.partId ?? undefined,
      description: item.description ?? '',
      quantity: String(item.quantityDecimal ?? item.quantity),
      unitPrice: String(item.unitPriceDecimal ?? item.unitPrice),
    }))
    : [{ id: crypto.randomUUID(), description: '', quantity: 1, unitPrice: 0 }]));
  const [facilityId, setFacilityId] = useState(initialFacilityId);
  // Edit mode: null until the user picks a supplier, so an unchanged vendor is never re-sent.
  const [pickedSupplierId, setSupplierId] = useState<string | null>(purchaseOrder ? null : '');
  const [notes, setNotes] = useState(initialNotes);
  const [items, setItems] = useState<POItem[]>(initialItems);
  const [searchPartQuery, setSearchPartQuery] = useState('');
  const [selectedItemIndex, setSelectedItemIndex] = useState<number | null>(null);
  const [submitErrors, setSubmitErrors] = useState<string[]>([]);

  const itemsChanged = JSON.stringify(items) !== JSON.stringify(initialItems);
  const isDirty = facilityId !== initialFacilityId
    || Boolean(pickedSupplierId)
    || notes.trim() !== initialNotes.trim()
    || itemsChanged;
  const unsavedGuard = useUnsavedChangesGuard(isDirty);

  const { data: suppliersData } = useQuery({
    queryKey: ['suppliers'],
    queryFn: () => suppliersAPI.getAll()
  });

  const { data: facilitiesData } = useQuery({
    queryKey: ['facilities'],
    queryFn: () => facilitiesAPI.getAll()
  });

  const { data: partsData } = useQuery({
    // Parts are per facility: the key must change with it, or a facility switch shows cached parts of the previous one.
    queryKey: ['parts', 'search', facilityId, searchPartQuery],
    queryFn: () => partsAPI.getAll({ search: searchPartQuery, facilityId }),
    enabled: Boolean(facilityId) && searchPartQuery.length > 2 && selectedItemIndex !== null
  });

  const createMutation = useMutation({
    mutationFn: (payload: Parameters<typeof purchaseOrdersAPI.create>[0]) => purchaseOrdersAPI.create(payload),
    onSuccess: (data) => {
      unsavedGuard.markSaved();
      navigate(`/purchase-orders/${data.data.id}`);
    }
  });

  const updateMutation = useMutation({
    mutationFn: (payload: Parameters<typeof purchaseOrdersAPI.update>[1]) =>
      purchaseOrdersAPI.update(purchaseOrder!.id, payload, { expectedVersion: purchaseOrder!.version }),
    onSuccess: async () => {
      unsavedGuard.markSaved();
      // The prefix covers the detail and every list.
      await queryClient.invalidateQueries({ queryKey: queryKeys.purchaseOrders.all });
      onClose?.();
    }
  });
  const isSaving = createMutation.isPending || updateMutation.isPending;

  const suppliers = suppliersData?.data || [];
  const facilities = facilitiesData?.data || [];
  const parts = partsData?.data || [];
  const supplierId = pickedSupplierId
    ?? suppliers.find((candidate: { id: string; name: string }) => candidate.name === purchaseOrder?.vendorName)?.id
    ?? '';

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
    return items.reduce((sum, item) => {
      try {
        return sum.plus(new Decimal(String(item.quantity)).mul(new Decimal(String(item.unitPrice))));
      } catch {
        return sum;
      }
    }, new Decimal(0));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitErrors([]);

    const validationErrors: string[] = [];
    if (!facilityId) validationErrors.push(t('purchaseOrders.selectFacility'));
    if (!supplierId && !purchaseOrder) validationErrors.push(t('purchaseOrders.selectSupplier'));
    if (items.length === 0 || items.some((item) => !item.description.trim())) {
      validationErrors.push(t('purchaseOrders.item.description'));
    }
    if (items.some((item) => {
      try { parseQuantityDecimalString(String(item.quantity)); return false; } catch { return true; }
    })) validationErrors.push(t('purchaseOrders.item.quantity'));
    if (items.some((item) => {
      try { parseMoneyDecimalString(String(item.unitPrice)); return false; } catch { return true; }
    })) validationErrors.push(t('purchaseOrders.item.unitPrice'));
    if (validationErrors.length > 0) {
      setSubmitErrors(validationErrors);
      return;
    }

    const supplier = suppliers.find((candidate: any) => candidate.id === supplierId);
    if (!supplier && !purchaseOrder) {
      setSubmitErrors([t('purchaseOrders.selectSupplier')]);
      return;
    }
    const payloadItems = items.map(item => ({
      partId: item.partId,
      description: item.description,
      quantity: typeof item.quantity === 'number' ? item.quantity : parseQuantityDecimalString(item.quantity),
      unitPrice: typeof item.unitPrice === 'number' ? item.unitPrice : parseMoneyDecimalString(item.unitPrice)
    }));

    try {
      if (purchaseOrder) {
        // Lines are replaced only when they changed: a replacement drops their stock mapping.
        await updateMutation.mutateAsync({
          ...(pickedSupplierId && supplier ? {
            vendorName: supplier.name,
            vendorEmail: supplier.email || null,
            vendorPhone: supplier.phone || null,
          } : {}),
          notes,
          ...(itemsChanged ? { items: payloadItems } : {}),
        });
        return;
      }
      await createMutation.mutateAsync({
        facilityId,
        vendorName: supplier.name,
        vendorEmail: supplier.email || undefined,
        vendorPhone: supplier.phone || undefined,
        notes,
        items: payloadItems,
      });
    } catch (error: any) {
      const offlineMessage = offlineMutationMessage(error, (key, defaultValue) => t(key, defaultValue));
      setSubmitErrors([
        offlineMessage
          || error.response?.data?.error?.message
          || error.response?.data?.error
          || t('common.operationFailed'),
      ]);
    }
  };

  const leaveForm = () => unsavedGuard.requestNavigation(() => (onClose ? onClose() : navigate('/purchase-orders')));

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      {/* Header */}
      <div className="flex items-center gap-4">
        <Button
          variant="ghost"
          size="icon"
          aria-label={t('common.back')}
          onClick={leaveForm}
        >
          <ArrowLeft className="w-4 h-4" />
        </Button>
        <h1 className="text-2xl font-bold text-n-text">
          {purchaseOrder ? `${t('purchaseOrders.actions.edit')}: ${String(purchaseOrder.poNumber ?? '')}` : t('purchaseOrders.create.title')}
        </h1>
      </div>

      <form onSubmit={handleSubmit} noValidate className="space-y-6">
        <FormErrorSummary title={t('common.validationErrorSummary')} errors={submitErrors} />
        {/* Basic Info */}
        <Card variant="elevated">
          <CardHeader title={t('purchaseOrders.create.basicInfo')} />
          <CardContent className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label htmlFor="purchase-order-facility" className="block text-sm font-medium text-n-text mb-1">
                  {t('purchaseOrders.facility')} *
                </label>
                <Select
                  id="purchase-order-facility"
                  className="h-11"
                  value={facilityId}
                  onChange={(e) => setFacilityId(e.target.value)}
                  disabled={Boolean(purchaseOrder)}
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
                <label htmlFor="purchase-order-supplier" className="block text-sm font-medium text-n-text mb-1">
                  {t('purchaseOrders.supplier')} *
                </label>
                <Select
                  id="purchase-order-supplier"
                  className="h-11"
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
              <label htmlFor="purchase-order-notes" className="block text-sm font-medium text-n-text mb-1">
                {t('purchaseOrders.notes')}
              </label>
              <Textarea
                id="purchase-order-notes"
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
              <div key={item.id} className="p-4 bg-n-panel-alt/30 rounded-lg space-y-4">
                <div className="flex items-start justify-between gap-4">
                  <div className="flex-1 space-y-4">
                    {/* Part Search */}
                    <div className="relative">
                      <label htmlFor={`purchase-order-part-search-${item.id}`} className="block text-xs font-medium text-n-muted mb-1">
                        {t('purchaseOrders.searchPart')}
                      </label>
                      <div className="relative">
                        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-n-muted" />
                        <input
                          id={`purchase-order-part-search-${item.id}`}
                          type="text"
                          value={selectedItemIndex === index ? searchPartQuery : ''}
                          onChange={(e) => {
                            setSearchPartQuery(e.target.value);
                            setSelectedItemIndex(index);
                          }}
                          onFocus={() => setSelectedItemIndex(index)}
                          placeholder={t('purchaseOrders.searchPartPlaceholder')}
                          className="input w-full min-h-11 pl-10"
                        />
                      </div>
                      
                      {/* Part Search Results */}
                      {selectedItemIndex === index && searchPartQuery.length > 2 && parts.length > 0 && (
                        <div className="absolute z-10 w-full mt-1 bg-n-panel border border-n-border rounded-lg shadow-lg max-h-48 overflow-y-auto">
                          {parts.map((part: any) => (
                            <button
                              key={part.id}
                              type="button"
                              onClick={() => selectPart(index, part)}
                              className="w-full px-4 py-2 text-left hover:bg-n-accent/10 flex items-center gap-2"
                            >
                              <Package className="w-4 h-4 text-n-muted" />
                              <div>
                                <p className="text-sm text-n-text">{part.name}</p>
                                <p className="text-xs text-n-muted">{part.partNumber}</p>
                              </div>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* Description */}
                    <div>
                      <label htmlFor={`purchase-order-description-${item.id}`} className="block text-xs font-medium text-n-muted mb-1">
                        {t('purchaseOrders.item.description')} *
                      </label>
                      <Input
                        id={`purchase-order-description-${item.id}`}
                        className="h-11"
                        value={item.description}
                        onChange={(e) => updateItem(index, { description: e.target.value })}
                        placeholder={t('purchaseOrders.item.descriptionPlaceholder')}
                        required
                      />
                    </div>

                    {/* Quantity & Price */}
                    <div className="grid grid-cols-3 gap-4">
                      <div>
                        <label htmlFor={`purchase-order-quantity-${item.id}`} className="block text-xs font-medium text-n-muted mb-1">
                          {t('purchaseOrders.item.quantity')} *
                        </label>
                        <Input
                          id={`purchase-order-quantity-${item.id}`}
                          className="h-11"
                          type="text"
                          inputMode="decimal"
                          min="1"
                          step="0.001"
                          value={item.quantity}
                          onChange={(e) => updateItem(index, { quantity: e.target.value })}
                          required
                        />
                      </div>
                      <div>
                        <label htmlFor={`purchase-order-unit-price-${item.id}`} className="block text-xs font-medium text-n-muted mb-1">
                          {t('purchaseOrders.item.unitPrice')} *
                        </label>
                        <Input
                          id={`purchase-order-unit-price-${item.id}`}
                          className="h-11"
                          type="text"
                          inputMode="decimal"
                          min="0"
                          step="0.0001"
                          value={item.unitPrice}
                          onChange={(e) => updateItem(index, { unitPrice: e.target.value })}
                          required
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-n-muted mb-1">
                          {t('purchaseOrders.item.total')}
                        </label>
                        <div className="h-10 flex items-center px-3 bg-n-panel-alt rounded-lg text-n-text font-medium">
                          ${new Decimal(String(item.quantity || 0)).mul(new Decimal(String(item.unitPrice || 0))).toFixed(4).replace(/0+$/, '').replace(/\.$/, '')}
                        </div>
                      </div>
                    </div>
                  </div>

                  {items.length > 1 && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={`${t('common.remove')}: ${item.description || index + 1}`}
                      className="text-n-crit"
                      onClick={() => removeItem(index)}
                    >
                      <Trash2 className="w-4 h-4" />
                    </Button>
                  )}
                </div>
              </div>
            ))}

            {/* Total */}
            <div className="flex items-center justify-between pt-4 border-t border-n-border">
              <p className="text-sm text-n-muted">
                {items.length} {t('purchaseOrders.itemsCount')}
              </p>
              <div className="text-right">
                <p className="text-sm text-n-muted">{t('purchaseOrders.total')}</p>
                <p className="text-2xl font-bold text-n-accent">
                  ${calculateTotals().toFixed(4).replace(/0+$/, '').replace(/\.$/, '')}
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
            onClick={leaveForm}
          >
            {t('common.cancel')}
          </Button>
          <Button
            type="submit"
            variant="premium"
            disabled={isSaving}
          >
            {isSaving ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : purchaseOrder ? t('common.saveChanges') : (
              <>
                <Plus className="w-4 h-4 mr-2" />
                {t('purchaseOrders.create.submit')}
              </>
            )}
          </Button>
        </div>
      </form>
      <ConfirmDialog
        isOpen={unsavedGuard.isConfirmOpen}
        onClose={unsavedGuard.cancelDiscard}
        onConfirm={unsavedGuard.confirmDiscard}
        title={t('common.unsavedChangesTitle')}
        message={t('common.unsavedChangesMessage')}
        confirmText={t('common.discardChanges')}
        cancelText={t('common.stayOnPage')}
        isDestructive
      />
    </div>
  );
}
