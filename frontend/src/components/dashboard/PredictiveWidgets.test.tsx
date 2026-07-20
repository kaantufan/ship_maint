import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { mockApi, mockFacilityState } = vi.hoisted(() => ({
  mockApi: { get: vi.fn() },
  mockFacilityState: { currentFacilityId: null as string | null },
}));

vi.mock('../../services/client', () => ({ default: mockApi }));
vi.mock('../../store/facilityStore', () => ({
  useFacilityStore: <T,>(selector: (state: typeof mockFacilityState) => T): T =>
    selector(mockFacilityState),
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, number>) => {
      if (key === 'facilities.selectFacility') return 'Select Facility';
      if (key === 'dashboard.predictive.heuristicEvidence') {
        return `Heuristic estimate · based on ${values?.count} data points`;
      }
      if (key === 'dashboard.predictive.requiredRecords') {
        return `${values?.current} / ${values?.required} required records`;
      }
      return key;
    },
  }),
}));

import PredictiveWidgets from './PredictiveWidgets';

function makeQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: Infinity },
    },
  });
}

function renderWidgets(queryClient: QueryClient) {
  return render(
    <QueryClientProvider client={queryClient}>
      <PredictiveWidgets />
    </QueryClientProvider>
  );
}

describe('PredictiveWidgets facility scoping', () => {
  beforeEach(() => {
    mockApi.get.mockReset();
    mockFacilityState.currentFacilityId = null;
  });

  it('does not request predictions until a facility is selected', async () => {
    const queryClient = makeQueryClient();

    renderWidgets(queryClient);

    expect(screen.getByRole('status')).toHaveTextContent('Select Facility');
    await waitFor(() => expect(mockApi.get).not.toHaveBeenCalled());
    expect(queryClient.getQueryState([
      'predictions',
      'dashboard-summary',
      null,
    ])?.fetchStatus).toBe('idle');
  });

  it('uses separate cache keys and starts a new request after a facility switch', async () => {
    const firstSummary = {
      highRiskParts: [{ partId: 'part-a', partName: 'Facility A Pump', riskPercent: 72, isSufficient: true, estimateKind: 'HEURISTIC', method: 'WEIBULL_APPROXIMATION', dataPointCount: 25 }],
      costForecast: null,
      pmRecommendations: null,
      technicianWorkload: null,
    };
    const secondSummary = {
      highRiskParts: [{ partId: 'part-b', partName: 'Facility B Pump', riskPercent: 65, isSufficient: true, estimateKind: 'HEURISTIC', method: 'WEIBULL_APPROXIMATION', dataPointCount: 22 }],
      costForecast: null,
      pmRecommendations: null,
      technicianWorkload: null,
    };
    mockFacilityState.currentFacilityId = 'facility-a';
    mockApi.get
      .mockResolvedValueOnce({ data: { data: firstSummary } })
      .mockResolvedValueOnce({ data: { data: secondSummary } });
    const queryClient = makeQueryClient();
    const view = renderWidgets(queryClient);

    expect(await screen.findByText('Facility A Pump')).toBeVisible();
    expect(mockApi.get).toHaveBeenCalledTimes(1);
    expect(queryClient.getQueryData([
      'predictions',
      'dashboard-summary',
      'facility-a',
    ])).toEqual(firstSummary);

    mockFacilityState.currentFacilityId = 'facility-b';
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <PredictiveWidgets />
      </QueryClientProvider>
    );

    expect(await screen.findByText('Facility B Pump')).toBeVisible();
    expect(mockApi.get).toHaveBeenCalledTimes(2);
    expect(mockApi.get).toHaveBeenNthCalledWith(1, '/predictions/dashboard-summary');
    expect(mockApi.get).toHaveBeenNthCalledWith(2, '/predictions/dashboard-summary');
    expect(queryClient.getQueryData([
      'predictions',
      'dashboard-summary',
      'facility-a',
    ])).toEqual(firstSummary);
    expect(queryClient.getQueryData([
      'predictions',
      'dashboard-summary',
      'facility-b',
    ])).toEqual(secondSummary);
  });

  it('shows one prerequisite state instead of untrusted prediction placeholders', async () => {
    mockFacilityState.currentFacilityId = 'facility-a';
    mockApi.get.mockResolvedValue({
      data: {
        data: {
          highRiskParts: [{ partId: 'part-a', partName: 'Untrusted Pump', riskPercent: 90 }],
          costForecast: { forecastedCost: 1000, trend: 'up' },
          pmRecommendations: [],
          technicianWorkload: [],
        },
      },
    });

    renderWidgets(makeQueryClient());

    expect(await screen.findByText('dashboard.predictive.prerequisiteTitle')).toBeInTheDocument();
    expect(screen.queryByText('Untrusted Pump')).not.toBeInTheDocument();
    expect(screen.queryByText('$1,000')).not.toBeInTheDocument();
  });

  it('labels sufficient values as heuristic estimates with their exact data-point count', async () => {
    mockFacilityState.currentFacilityId = 'facility-a';
    mockApi.get.mockResolvedValue({
      data: {
        data: {
          highRiskParts: [{
            partId: 'part-a',
            partName: 'Pump',
            riskPercent: 72,
            isSufficient: true,
            estimateKind: 'HEURISTIC',
            method: 'WEIBULL_APPROXIMATION',
            dataPointCount: 20,
          }],
          costForecast: null,
          pmRecommendations: null,
          technicianWorkload: [],
          dataSufficiency: {
            failure: null,
            cost: { prediction: null, isSufficient: false, currentCount: 11, requiredCount: 12 },
            pm: { prediction: null, isSufficient: false, currentCount: 29, requiredCount: 30 },
          },
        },
      },
    });

    renderWidgets(makeQueryClient());

    expect(await screen.findByText('Heuristic estimate · based on 20 data points')).toBeVisible();
    expect(screen.queryByText(/confidence|reliable/i)).not.toBeInTheDocument();
  });

  it('shows exact current and required record counts for insufficient models', async () => {
    mockFacilityState.currentFacilityId = 'facility-a';
    mockApi.get.mockResolvedValue({
      data: {
        data: {
          highRiskParts: [],
          costForecast: null,
          pmRecommendations: [],
          technicianWorkload: [],
          dataSufficiency: {
            failure: { prediction: null, isSufficient: false, currentCount: 19, requiredCount: 20 },
            cost: { prediction: null, isSufficient: false, currentCount: 11, requiredCount: 12 },
            pm: { prediction: null, isSufficient: false, currentCount: 29, requiredCount: 30 },
          },
        },
      },
    });

    renderWidgets(makeQueryClient());

    expect(await screen.findByText('19 / 20 required records')).toBeVisible();
    expect(screen.getByText('11 / 12 required records')).toBeVisible();
    expect(screen.getByText('29 / 30 required records')).toBeVisible();
    expect(screen.queryByText(/confidence|reliable/i)).not.toBeInTheDocument();
  });
});
