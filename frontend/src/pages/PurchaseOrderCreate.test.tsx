import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  purchaseOrdersAPI: { create: vi.fn(), update: vi.fn() },
  suppliersAPI: { getAll: vi.fn() },
  facilitiesAPI: { getAll: vi.fn() },
  partsAPI: { getAll: vi.fn() },
  currentFacility: { id: 'facility-1', name: 'Main Facility' } as null | { id: string; name: string },
}));

vi.mock('react-router-dom', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-router-dom')>()),
  useNavigate: () => mocks.navigate,
}));

vi.mock('../services/api', () => ({
  purchaseOrdersAPI: mocks.purchaseOrdersAPI,
  suppliersAPI: mocks.suppliersAPI,
  facilitiesAPI: mocks.facilitiesAPI,
  partsAPI: mocks.partsAPI,
}));

vi.mock('../store/facilityStore', () => ({
  useFacilityStore: (selector: (state: { currentFacility: typeof mocks.currentFacility }) => unknown) =>
    selector({ currentFacility: mocks.currentFacility }),
}));

vi.mock('../components/ConfirmDialog', () => ({
  default: ({ isOpen, onConfirm, onClose, confirmText, cancelText }: {
    isOpen: boolean;
    onConfirm: () => void;
    onClose: () => void;
    confirmText: string;
    cancelText: string;
  }) => isOpen ? (
    <div role="dialog" aria-label="Unsaved changes">
      <button onClick={onConfirm}>{confirmText}</button>
      <button onClick={onClose}>{cancelText}</button>
    </div>
  ) : null,
}));

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

import PurchaseOrderCreate from './PurchaseOrderCreate';

function renderPage(props: NonNullable<Parameters<typeof PurchaseOrderCreate>[0]> = {}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <PurchaseOrderCreate {...props} />
    </QueryClientProvider>,
  );
}

const draft = {
  id: 'po-7',
  poNumber: 'PO-2026-AB12CD',
  facilityId: 'facility-1',
  version: 7,
  vendorName: 'Reliable Parts',
  notes: 'Old note',
  items: [{ id: 'line-1', partId: 'part-1', description: 'Hydraulic seal', quantityDecimal: '2', unitPriceDecimal: '12.5' }],
};

describe('PurchaseOrderCreate workflow', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.currentFacility = { id: 'facility-1', name: 'Main Facility' };
    mocks.facilitiesAPI.getAll.mockResolvedValue({ data: [{ id: 'facility-1', name: 'Main Facility' }] });
    mocks.suppliersAPI.getAll.mockResolvedValue({
      data: [{ id: 'supplier-1', name: 'Reliable Parts', email: 'parts@example.test', phone: '+90 555 000 0000' }],
    });
    mocks.partsAPI.getAll.mockResolvedValue({ data: [] });
    mocks.purchaseOrdersAPI.create.mockResolvedValue({ data: { id: 'po-1' } });
  });

  it('associates visible labels with every core purchase-order control', async () => {
    renderPage();

    const facility = await screen.findByLabelText(/purchaseOrders\.facility/);
    await waitFor(() => expect(facility).toHaveValue('facility-1'));
    expect(screen.getByLabelText(/purchaseOrders\.supplier/)).toBeInTheDocument();
    expect(screen.getByLabelText('purchaseOrders.notes')).toBeInTheDocument();
    expect(screen.getByLabelText('purchaseOrders.searchPart')).toHaveClass('min-h-11');
    expect(screen.getByLabelText(/purchaseOrders\.item\.description/)).toHaveClass('h-11');
    expect(screen.getByLabelText(/purchaseOrders\.item\.quantity/)).toHaveClass('h-11');
    expect(screen.getByLabelText(/purchaseOrders\.item\.unitPrice/)).toHaveClass('h-11');
  });

  it('announces all submit validation failures in a focused summary', async () => {
    const user = userEvent.setup();
    mocks.currentFacility = null;
    renderPage();
    await screen.findByLabelText(/purchaseOrders\.facility/);

    await user.click(screen.getByRole('button', { name: 'purchaseOrders.create.submit' }));

    const summary = await screen.findByRole('alert');
    expect(summary).toHaveTextContent('purchaseOrders.selectFacility');
    expect(summary).toHaveTextContent('purchaseOrders.selectSupplier');
    expect(summary).toHaveTextContent('purchaseOrders.item.description');
    await waitFor(() => expect(summary).toHaveFocus());
    expect(mocks.purchaseOrdersAPI.create).not.toHaveBeenCalled();
  });

  it('guards dirty cancellation, then submits labelled form values', async () => {
    const user = userEvent.setup();
    renderPage();
    const supplier = await screen.findByLabelText(/purchaseOrders\.supplier/);
    await screen.findByRole('option', { name: 'Reliable Parts' });

    await user.selectOptions(supplier, 'supplier-1');
    await user.type(screen.getByLabelText(/purchaseOrders\.item\.description/), 'Hydraulic seal');
    await user.type(screen.getByLabelText('purchaseOrders.notes'), 'Deliver to workshop');
    await user.click(screen.getByRole('button', { name: 'common.cancel' }));

    const dialog = screen.getByRole('dialog', { name: 'Unsaved changes' });
    expect(mocks.navigate).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: 'common.stayOnPage' }));

    await user.click(screen.getByRole('button', { name: 'purchaseOrders.create.submit' }));

    await waitFor(() => expect(mocks.purchaseOrdersAPI.create).toHaveBeenCalled());
    expect(mocks.purchaseOrdersAPI.create.mock.calls[0][0]).toEqual({
      facilityId: 'facility-1',
      vendorName: 'Reliable Parts',
      vendorEmail: 'parts@example.test',
      vendorPhone: '+90 555 000 0000',
      notes: 'Deliver to workshop',
      items: [{
        partId: undefined,
        description: 'Hydraulic seal',
        quantity: 1,
        unitPrice: 0,
      }],
    });
    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith('/purchase-orders/po-1'));
  });

  it('searches parts of the selected facility again after a facility switch', async () => {
    const user = userEvent.setup();
    mocks.facilitiesAPI.getAll.mockResolvedValue({
      data: [{ id: 'facility-1', name: 'Main Facility' }, { id: 'facility-2', name: 'Second Vessel' }],
    });
    mocks.partsAPI.getAll.mockImplementation(async ({ facilityId }: { facilityId: string }) => ({
      data: [{ id: `part-${facilityId}`, name: `Pump of ${facilityId}`, partNumber: 'P-1' }],
    }));
    renderPage();
    const search = await screen.findByLabelText('purchaseOrders.searchPart');
    await user.type(search, 'pump');
    expect(await screen.findByText('Pump of facility-1')).toBeInTheDocument();

    await screen.findByRole('option', { name: 'Second Vessel' });
    await user.selectOptions(screen.getByLabelText(/purchaseOrders\.facility/), 'facility-2');
    await user.click(search);

    expect(await screen.findByText('Pump of facility-2')).toBeInTheDocument();
    expect(screen.queryByText('Pump of facility-1')).not.toBeInTheDocument();
    expect(mocks.partsAPI.getAll).toHaveBeenLastCalledWith({ search: 'pump', facilityId: 'facility-2' });
  });

  it('surfaces the API error contract in the summary', async () => {
    const user = userEvent.setup();
    mocks.purchaseOrdersAPI.create.mockRejectedValue({
      response: { data: { error: { message: 'Vendor unavailable' } } },
    });
    renderPage();

    const supplier = await screen.findByLabelText(/purchaseOrders\.supplier/);
    await screen.findByRole('option', { name: 'Reliable Parts' });
    await user.selectOptions(supplier, 'supplier-1');
    await user.type(screen.getByLabelText(/purchaseOrders\.item\.description/), 'Filter');
    await user.click(screen.getByRole('button', { name: 'purchaseOrders.create.submit' }));

    const summary = await screen.findByRole('alert');
    expect(summary).toHaveTextContent('Vendor unavailable');
    await waitFor(() => expect(summary).toHaveFocus());
  });

  describe('editing a draft', () => {
    beforeEach(() => {
      mocks.purchaseOrdersAPI.update.mockResolvedValue({ data: { id: 'po-7' } });
    });

    it('prefills the draft and sends only the changed header, never replacing unchanged lines', async () => {
      const user = userEvent.setup();
      const onClose = vi.fn();
      renderPage({ purchaseOrder: draft, onClose });

      expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('purchaseOrders.actions.edit: PO-2026-AB12CD');
      const facility = await screen.findByLabelText(/purchaseOrders\.facility/);
      expect(facility).toBeDisabled();
      await waitFor(() => expect(screen.getByLabelText(/purchaseOrders\.supplier/)).toHaveValue('supplier-1'));
      expect(screen.getByLabelText(/purchaseOrders\.item\.description/)).toHaveValue('Hydraulic seal');
      expect(screen.getByLabelText(/purchaseOrders\.item\.quantity/)).toHaveValue('2');

      const notes = screen.getByLabelText('purchaseOrders.notes');
      await user.clear(notes);
      await user.type(notes, 'New note');
      await user.click(screen.getByRole('button', { name: 'common.saveChanges' }));

      await waitFor(() => expect(mocks.purchaseOrdersAPI.update).toHaveBeenCalledWith('po-7', { notes: 'New note' }, { expectedVersion: 7 }));
      await waitFor(() => expect(onClose).toHaveBeenCalled());
      expect(mocks.purchaseOrdersAPI.create).not.toHaveBeenCalled();
    });

    it('sends the lines and the picked supplier when they changed', async () => {
      const user = userEvent.setup();
      mocks.suppliersAPI.getAll.mockResolvedValue({
        data: [
          { id: 'supplier-1', name: 'Reliable Parts', email: 'parts@example.test' },
          { id: 'supplier-2', name: 'Harbour Supply', email: '', phone: '+90 555 111 1111' },
        ],
      });
      renderPage({ purchaseOrder: draft, onClose: vi.fn() });
      await screen.findByRole('option', { name: 'Harbour Supply' });

      await user.selectOptions(screen.getByLabelText(/purchaseOrders\.supplier/), 'supplier-2');
      const quantity = screen.getByLabelText(/purchaseOrders\.item\.quantity/);
      await user.clear(quantity);
      await user.type(quantity, '3');
      await user.click(screen.getByRole('button', { name: 'common.saveChanges' }));

      await waitFor(() => expect(mocks.purchaseOrdersAPI.update).toHaveBeenCalledWith('po-7', {
        vendorName: 'Harbour Supply',
        vendorEmail: null,
        vendorPhone: '+90 555 111 1111',
        notes: 'Old note',
        items: [{ partId: 'part-1', description: 'Hydraulic seal', quantity: '3', unitPrice: '12.5' }],
      }, { expectedVersion: 7 }));
    });
  });
});
