# /extract-i18n-strings — Phase 4.2

**Agent:** neryth_fixer
**Phase:** 4 (Internationalization)
**Estimated Time:** 4h

## Objective
Extract all hardcoded user-facing strings from frontend components and replace with `t()` translation calls.

## Procedure

### Step 1: Scan All Pages
For each file in `frontend/src/pages/*.tsx`:
1. Read the file
2. Identify all hardcoded strings (in JSX, tooltips, placeholders, error messages)
3. Create translation keys following the convention
4. Replace with `useTranslation()` hook and `t()` calls

### Step 2: Scan All Components
For each file in `frontend/src/components/*.tsx`:
- Same procedure as pages

### Step 3: Scan Stores and Utilities
- `frontend/src/store/authStore.ts` — `getRankDisplayName()` returns display names
- `frontend/src/utils/` — Any user-facing string helpers

### Replacement Pattern
```tsx
// Before
<h1>Dashboard</h1>
<button>Create Work Order</button>
<p>No maintenance records found</p>

// After
import { useTranslation } from 'react-i18next';
const { t } = useTranslation();

<h1>{t('dashboard.title')}</h1>
<button>{t('workOrders.create')}</button>
<p>{t('maintenance.noRecords')}</p>
```

### Dynamic Values
```tsx
// Before
<p>{count} items found</p>

// After
<p>{t('common.itemsFound', { count })}</p>
// en.json: "itemsFound": "{{count}} items found"
```

### Important: DO NOT translate
- Console.log messages
- Error codes (machine-readable)
- API endpoint paths
- CSS class names
- Component prop names

### Validation After Each File
- Component still renders
- No broken JSX
- Translation key exists in en.json

## Quality Check
```bash
# Find remaining hardcoded strings (rough check)
grep -rn ">[A-Z][a-z]" frontend/src/pages/ --include="*.tsx" | grep -v "{t(" | grep -v "import" | grep -v "//" | grep -v "className"
```

## Validation
- Build passes
- All pages render correctly with English translations
- No visible untranslated strings when browsing the app
