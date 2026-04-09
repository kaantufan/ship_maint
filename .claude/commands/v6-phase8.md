# /v6-phase8 — Predictive AI

## Objective
Implement predictive maintenance, cost forecasting, demand prediction, PM optimization, and technician matching using statistical models and machine learning.

## Tasks

### 8.1 Failure Prediction Service
- Create `backend/src/services/ai/failurePrediction.ts`:
  - Input: equipment_id, work_order completion history
  - Algorithm:
    - Calculate WO completion intervals (days between WOs)
    - Fit Weibull distribution to intervals (measure shape & scale parameters)
    - Detect MTBF (Mean Time Between Failures) pattern
    - Predict: probability of failure in next 30/60/90 days
  - Fallback: simple moving average on last 5 intervals if < 20 WOs
  - Output: {failureRisk: 0-100, timeToFailure: days, confidence: 0-1}
  - Minimum data: 20+ completed WOs per equipment
  - Data sufficiency check: if < 20 WOs, return {risk: null, reason: "Yeterli veri yok"}
- Dashboard widget: "Arıza Riski" badge on Equipment detail page
  - Color: Red (>70%), Orange (50-70%), Green (<50%)
  - Clickable: shows historical intervals + predicted next failure date

### 8.2 Cost Forecasting Service
- Create `backend/src/services/ai/costForecast.ts`:
  - Input: company_id, time horizon (quarterly/annual)
  - Data source: work_order.actual_cost, monthly aggregates
  - Algorithm:
    - Linear regression on 12+ months cost data
    - Seasonal adjustment: identify monthly patterns (e.g., higher costs in summer)
    - Decompose into trend + seasonality
    - Forecast next 3-12 months with confidence intervals
  - Output: {forecastedCost: $, lower_bound: $, upper_bound: $, confidence: 0-1}
  - Minimum data: 12+ months cost history
- Report widget: "Gelecek Çeyrek Tahmini" on Dashboard
  - Display: forecast $, trend arrow (up/down), confidence %
  - Hover: shows breakdown (labor, parts, contracted services)

### 8.3 Parts Demand Prediction Service
- Create `backend/src/services/ai/partsDemand.ts`:
  - Input: part_id, inventory consumption history
  - Algorithm:
    - Fit Poisson distribution to monthly consumption counts
    - Moving average on last 6 months
    - Account for seasonality (e.g., HVAC parts spike in summer)
  - Safety stock calculation: `safety_stock = z_score(0.95) * std_dev(consumption)`
  - Output: {demandPerMonth: qty, safetyStock: qty, recommendedOrder: qty, confidence: 0-1}
  - Minimum data: 6+ months consumption data
- Inventory page widget: "Önerilen Sipariş" panel
  - Show: recommended order qty, lead time, safety stock
  - Action: "Sipariş Oluştur" button → creates procurement WO

### 8.4 Optimal PM Interval Service
- Create `backend/src/services/ai/optimalPM.ts`:
  - Input: pm_task_id, historical failure data + PM cost + equipment downtime cost
  - Algorithm:
    - Cost-risk optimization: shorter PM interval = higher cost, longer = higher failure risk
    - Minimize: `total_cost = PM_frequency * PM_cost + failure_rate * downtime_cost`
    - Constraint: failure_rate must be < acceptable threshold (e.g., 5%)
  - Output: {optimalInterval: days, costSavings: $, failureRiskReduction: %}
  - Minimum data: 30+ records per PM type
- PM edit page: "AI Önerisi" bubble
  - Show: current interval vs. optimal interval
  - Clickable: explains reasoning (cost vs. risk tradeoff)
  - Action: "Aralığı Güncelle" → applies recommendation

### 8.5 Technician Matching Service
- Create `backend/src/services/ai/technicianMatching.ts`:
  - Input: work_order properties (equipment type, task type, estimated hours)
  - Algorithm:
    - Feature vector for WO: {equipmentType, taskType, estimatedHours}
    - Feature vector for technician: {specializations[], pastWOTypes[], successRate, currentWorkload, availability}
    - Cosine similarity matching
    - Score components:
      - Specialization match: 40%
      - Past success rate: 30%
      - Current workload/availability: 20%
      - Training recency: 10%
  - Output: [{technicianId, name, score: 0-1, reason: "Dıştı pompaları konusunda %95 başarı"}]
  - Minimum data: 50+ completed WOs per technician
- WO assignment dialog: "Önerilen Teknisyen" ranking
  - Show: top-3 technicians with scores + specializations
  - Allow override: manual selection still possible
  - Log selection: track if user accepts/rejects recommendation

### 8.6 AI Dashboard Widgets
- Create `frontend/src/components/dashboard/PredictiveWidgets.tsx`:
  - Widget 1: Equipment Health (failure risk by equipment)
  - Widget 2: Cost Forecast (quarterly prediction chart)
  - Widget 3: PM Recommendations (top-3 optimal intervals to update)
  - Widget 4: Technician Demand (workload distribution)
  - All widgets show: metric + confidence % + "Yeterli veri yok" fallback
  - Refresh: auto-update on daily schedule (cron job 6:00 AM)

### 8.7 Feature Flags & Configuration
- Add feature flags (per company):
  - `ai.failurePrediction` (default: true)
  - `ai.costForecast` (default: true)
  - `ai.partsDemand` (default: true)
  - `ai.optimalPM` (default: true)
  - `ai.technicianMatching` (default: true)
- Each flag can be toggled independently in Settings → Admin Panel
- Graceful degradation: if flag OFF, hide widget + don't run prediction job

### 8.8 Data Sufficiency Checks
- Before running any prediction, check minimum thresholds:
  - Failure prediction: 20+ WOs
  - Cost forecast: 12+ months
  - Parts demand: 6+ months
  - PM optimization: 30+ records
  - Technician matching: 50+ WOs
- Response format: `{prediction: null, isSufficient: false, message: "Yeterli veri yok (şu ana kadar X WO)"}`
- UI: show gray/disabled widget with "Daha fazla veriye ihtiyaç var" tooltip

### 8.9 Prediction Caching & Scheduling
- Cache predictions for 24 hours (Redis key: `prediction:{type}:{entity_id}`)
- BullMQ cron jobs (daily 6:00 AM):
  - Recalculate all failure predictions
  - Recalculate cost forecasts
  - Recalculate parts demand
  - Cache results
  - Emit events for dashboard update
- Event-triggered updates:
  - When new WO completed: invalidate failure + cost caches
  - When new technician trained: invalidate technician matching

## Acceptance Criteria
- [ ] Failure prediction: test equipment with 25 WOs → returns risk 0-100 + time estimate
- [ ] Cost forecast: test company with 14 months data → returns quarterly forecast $
- [ ] Parts demand: test part with 8 months consumption → returns recommended order qty
- [ ] PM optimization: test PM task with 35 records → returns optimal interval days
- [ ] Technician matching: test WO assignment → returns top-3 matching technicians with scores
- [ ] Data sufficiency: <minimum threshold → gracefully returns null + message
- [ ] Feature flags: toggle each AI feature OFF → widgets hidden, no calculations
- [ ] Dashboard widgets: load <1s, refresh daily via cron job
- [ ] Confidence scores: all predictions return 0-1 confidence metric
- [ ] Cross-facility isolation: predictions filtered by facility_id where applicable
- [ ] Caching: Redis stores predictions, reused on subsequent requests within 24h
- [ ] Backend build: 0 errors
- [ ] Maritime regression: unchanged behavior

## Estimated Time
6-7 hours (statistical modeling + caching + testing)
