# /setup-i18n — Phase 4.1

**Agent:** neryth_fixer
**Phase:** 4 (Internationalization)
**Estimated Time:** 2h

## Objective
Set up the i18n infrastructure using react-i18next.

## Implementation

### Step 1: Install Dependencies
```bash
cd frontend
npm install i18next react-i18next i18next-browser-languagedetector i18next-http-backend
```

### Step 2: Create i18n Config
File: `frontend/src/i18n/index.ts`
```typescript
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import LanguageDetector from 'i18next-browser-languagedetector';

import en from './locales/en.json';
import tr from './locales/tr.json';
// ... other locales

i18n
  .use(LanguageDetector)
  .use(initReactI18next)
  .init({
    resources: {
      en: { translation: en },
      tr: { translation: tr },
      // ...
    },
    fallbackLng: 'en',
    interpolation: { escapeValue: false },
    detection: {
      order: ['localStorage', 'navigator'],
      caches: ['localStorage'],
    },
  });

export default i18n;
```

### Step 3: Create English Locale (Source of Truth)
File: `frontend/src/i18n/locales/en.json`

Structure all user-facing strings in nested JSON with these namespaces:
- `common` — Shared buttons, labels, messages
- `nav` — Navigation items
- `auth` — Login, register, password pages
- `dashboard` — Dashboard page
- `workOrders` — Work orders page
- `maintenance` — Maintenance page
- `facilities` — Facilities pages
- `inventory` — Inventory page
- `personnel` — Personnel page
- `suppliers` — Suppliers page
- `documents` — Documents/manuals pages
- `settings` — Settings page
- `notifications` — Notification messages
- `errors` — Error messages
- `validation` — Form validation messages

### Step 4: Create Placeholder Locale Files
Create JSON files for all 11 languages with the same key structure but English values as placeholders.
Mark untranslated strings with a comment convention (or just use English as fallback).

### Step 5: Integrate in App
In `frontend/src/main.tsx`:
```typescript
import './i18n';
```

### Step 6: Add RTL Support
For Arabic:
- Detect language direction
- Apply `dir="rtl"` to document root
- Use Tailwind logical properties where possible

### Step 7: Create Language Selector
File: `frontend/src/components/LanguageSelector.tsx`
- Dropdown with flag + language name
- Save preference to localStorage
- Trigger i18n language change
- Show in Settings page and Login page

## Languages
| Code | Name | Direction |
|------|------|-----------|
| en | English | LTR |
| tr | Türkçe | LTR |
| es | Español | LTR |
| fr | Français | LTR |
| de | Deutsch | LTR |
| pt | Português | LTR |
| ar | العربية | RTL |
| zh | 中文 | LTR |
| ja | 日本語 | LTR |
| ru | Русский | LTR |
| ko | 한국어 | LTR |

## Validation
- Build passes
- Language selector changes language
- English renders correctly everywhere
- RTL direction works for Arabic
- Language preference persists across page reload
