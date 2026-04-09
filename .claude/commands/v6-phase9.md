# /v6-phase9 — Reporting + API Gateway + i18n

## Objective
Build comprehensive reporting system, external API gateway, and complete internationalization across all 15 sectors and 11 languages.

## Tasks

### 9.1 Report Engine
- Create `backend/src/services/reporting/reportEngine.ts`:
  - Support 5 report types:
    1. **Work Order Summary**: total WOs, completed %, average resolution time, technician breakdown
    2. **Maintenance Cost**: by equipment, by maintenance type, labor vs. parts breakdown, budget vs. actual
    3. **Inventory Status**: stock levels, turnover rates, obsolete items, shortage predictions
    4. **SLA Performance**: uptime %, response time compliance, breaches, by facility/equipment
    5. **Equipment Health**: MTBF, failure predictions, maintenance cost per equipment, utilization %
  - Time range: custom date picker (last 30/90/365 days, YTD, custom range)
  - Filtering: by facility, by equipment type, by technician, by sector
  - Aggregation: daily/weekly/monthly/quarterly grouping

### 9.2 Report Export Formats
- PDF export: use `pdfkit` or `react-pdf`
  - Generate: company logo + header, title, date range, filters applied
  - Content: tables + charts (bar/line/pie using `recharts`)
  - Footer: page numbers, disclaimer (e.g., "Confidential - Internal Use Only")
- CSV export: use `json2csv` library
  - Flatten nested structures: "equipment.name" → "Equipment Name" column header
  - Proper escaping: quotes in cells, line breaks
  - BOM for Excel UTF-8: `\xEF\xBB\xBF` prefix
- Excel export: use `exceljs` library
  - Multiple sheets: one per section (Summary, Details, Charts)
  - Formatting: bold headers, number formatting (currency, percentages)
  - Charts embedded: bar chart for cost breakdown, trend line for SLA performance

### 9.3 Report Storage & Retrieval
- Backend: `backend/src/services/reporting/reportStorage.ts`
  - Store generated reports: S3 or local filesystem with path structure `/reports/{company_id}/{year}/{report_type}-{timestamp}.pdf`
  - Metadata in database: `reports` table (id, company_id, report_type, generated_at, file_path, filters_json)
  - Retention: auto-delete reports older than 1 year (cron job)
  - Access control: user can only retrieve own company's reports

### 9.4 Scheduled Reports (BullMQ)
- Create `backend/src/jobs/scheduledReportJob.ts`:
  - User configurable report schedule in Settings → Reporting
  - Options:
    - Report type: dropdown (5 types)
    - Frequency: daily/weekly (Monday)/monthly (1st of month)
    - Recipients: email addresses (multi-select)
    - Auto-export: PDF + CSV + Excel (checkbox for each)
    - Filters: facility, equipment type, date range presets
  - Job execution:
    - Generate report using reportEngine
    - Export to selected formats
    - Email via `nodemailer`: create HTML email with report summary, attach file
    - Log: audit trail entry (report generated, recipients, file size)
  - Retry: 3 attempts if email fails, exponential backoff

### 9.5 Frontend Report UI
- Create `frontend/src/pages/Reports.tsx`:
  - Tab interface: Pre-built Reports | Scheduled Reports | Saved Reports
  - Tab 1: Report builder
    - Dropdowns: report type, date range, filters (facility, equipment, technician)
    - Preview button: show table/chart before generating
    - Generate buttons: PDF | CSV | Excel (with spinner during generation)
    - Download automatically triggered on completion
  - Tab 2: Scheduled report management
    - Table: scheduled reports, frequency, next run, last run date
    - Actions: Edit | Run Now | Delete
    - Add new: form wizard (5-step: select type → set frequency → choose recipients → select formats → save)
  - Tab 3: Saved reports history
    - Sortable table: report type, date generated, file size, download link, delete button

### 9.6 API Gateway & External Integration
- Create `backend/src/services/api/apiGateway.ts`:
  - Tenant-scoped API keys: `api_keys` table
    - id, company_id, key_hash (bcrypt), key_name, created_at, last_used_at, permissions (JSON)
    - Soft delete: deleted_at timestamp
  - Rate limiting: 1000 requests/hour per key (configurable)
  - Return 429 with `Retry-After` header if exceeded
  - Request signing: optional HMAC-SHA256 validation

### 9.7 External WO Creation API
- Endpoint: `POST /api/external/work-orders` (authentication: API key in header `X-API-Key`)
- Request body:
  ```json
  {
    "facilityId": "uuid",
    "equipmentId": "uuid",
    "title": "string",
    "description": "string",
    "priority": "low|medium|high|critical",
    "maintenanceType": "string",
    "estimatedHours": "number",
    "parts": [{"partId": "uuid", "quantity": "number"}]
  }
  ```
- Response:
  ```json
  {
    "success": true,
    "workOrderId": "uuid",
    "status": "pending",
    "createdAt": "2026-04-09T..."
  }
  ```
- Validation: facility + equipment belong to company, parts exist, priority in enum
- Audit: log external API call with key_id + source IP
- Rate limiting: applies globally to API key

### 9.8 API Key Management Page
- Create `frontend/src/pages/Settings/APIManagement.tsx`:
  - Feature gated: ADMIN+ role only
  - Section: API Keys
    - Table: key name, created date, last used, actions (View | Edit Name | Rotate | Delete)
    - "Create New Key" button: modal → enter key name → generate key → show once (must copy)
    - Rotation: generate new key, display for 24h, then invalidate old
  - Section: API Usage Statistics
    - Graph: requests per day (last 30 days)
    - Table: top endpoints called, response codes distribution
  - Documentation: link to `/docs/api` (auto-generated via Swagger/OpenAPI)

### 9.9 i18n Completion & Sector Terminology
- Audit all i18n keys: ensure coverage for:
  - Core UI: common labels, buttons, form fields (already done)
  - Modules: checklist, SLA, fleet, BOM, running hours
  - AI: chatbots, predictions, RAG, confidence levels
  - Reports: all 5 report types, export formats, frequency options
  - Sectors: 15 sector names + terminology (vessel, facility, plant, etc.)
  - Predictive features: MTBF, failure risk, cost forecast, technician matching
- Add new locale files structure: `frontend/src/i18n/locales/`
  - All 11 languages: en, tr, de, fr, es, pt, ja, zh, ru, ar, hi
  - Namespace per feature: `report.json`, `ai.json`, `sector.json`
  - Flatten keys: `report.wo_summary.title` → "Work Order Summary" / "İş Emri Özeti"

### 9.10 Turkish Translation QA
- Critical review (project owner speaks Turkish):
  - Sector terminology: Maritime ("Gemi", "Kargo", "Motor"), Manufacturing ("Tesis", "Hattı", "Makine")
  - Technical terms: "Arıza Riski" (failure risk), "Bakım Maliyeti" (maintenance cost)
  - UI tone: formal ("Sizin") vs. informal (implied by Turkish grammar)
  - Date/number formatting: Turkish uses comma for decimal (1.234,56 ₺)
  - Consistency: same term always translated the same way
- Create translation glossary: `frontend/src/i18n/GLOSSARY_TR.md`
  - Technical terms + approved Turkish equivalents
  - Examples in context

### 9.11 Terminology System (Per-Facility)
- Allow facility-level term customization in Settings → Terminology:
  - Override sector defaults for that facility
  - Example: Maritime facility can rename "Vessel" → "Kargo Gemisi" for internal use
  - Store in `facilities` table: `terminology` JSONB field
  - Frontend: use custom term if defined, fall back to sector default, then default
  - System-wide impact: all reports + UI reflect custom terminology

## Acceptance Criteria
- [ ] Report engine: generates all 5 report types with sample data
- [ ] PDF export: validates file creation, readable formatting, embedded charts
- [ ] CSV export: opens in Excel, UTF-8 BOM present, proper escaping
- [ ] Excel export: multi-sheet workbook, formatted cells, embedded charts
- [ ] Scheduled reports: creates job, executes on schedule, emails to recipients
- [ ] API gateway: rate limiting works (1001st request → 429), audit log created
- [ ] External WO API: creates WO via API key, validates input, returns proper response
- [ ] API key management: create/rotate/delete works, usage stats accurate
- [ ] i18n coverage: all keys present in all 11 languages, zero missing translations
- [ ] Turkish QA: terminology reviewed by native speaker, date/currency formatting correct
- [ ] Terminology system: facility custom terms appear in reports + UI
- [ ] Cross-tenant isolation: Company B cannot access Company A's API keys or reports
- [ ] Frontend build: 0 errors
- [ ] Backend build: 0 errors
- [ ] Maritime regression: unchanged behavior

## Estimated Time
6-7 hours (reporting engine + API + i18n + QA)
