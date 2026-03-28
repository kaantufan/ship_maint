# /fix-country-select — Phase 2.4

**Agent:** neryth_fixer
**Phase:** 2 (Core Feature Changes)
**Estimated Time:** 2h

## Objective
Replace manual country text input with a searchable dropdown to prevent typos.

## Where Country Input Exists
Search for country/flag input fields in:
- Facility creation form (flag state / country of registration)
- Company registration form
- Any other forms with country/nationality fields

## Implementation

### Create CountrySelect Component
File: `frontend/src/components/CountrySelect.tsx`

Features:
1. **Searchable Dropdown:** Type to filter countries
2. **Full Country List:** All ~195 countries with ISO codes
3. **Flag Emoji:** Show country flag emoji next to name (e.g., 🇹🇷 Turkey)
4. **Keyboard Navigation:** Arrow keys, Enter to select, Escape to close
5. **Grouped Display:** Optional grouping by first letter
6. **Popular Countries First:** Maritime-relevant countries at top (Panama, Liberia, Marshall Islands, Bahamas, Malta, Greece, etc.)
7. **Accessible:** Proper ARIA labels, keyboard support

### Country Data Source
Create `frontend/src/data/countries.ts`:
```typescript
export interface Country {
  code: string;      // ISO 3166-1 alpha-2
  name: string;      // English name
  flag: string;      // Flag emoji
  maritime?: boolean; // Popular maritime registration country
}

export const countries: Country[] = [
  { code: 'PA', name: 'Panama', flag: '🇵🇦', maritime: true },
  { code: 'LR', name: 'Liberia', flag: '🇱🇷', maritime: true },
  { code: 'MH', name: 'Marshall Islands', flag: '🇲🇭', maritime: true },
  { code: 'BS', name: 'Bahamas', flag: '🇧🇸', maritime: true },
  { code: 'MT', name: 'Malta', flag: '🇲🇹', maritime: true },
  { code: 'GR', name: 'Greece', flag: '🇬🇷', maritime: true },
  { code: 'TR', name: 'Turkey', flag: '🇹🇷', maritime: true },
  // ... all other countries
];
```

### UI Design
- Same styling as existing form inputs
- Dropdown with glass effect (Neryth 3.1)
- Search input at top with magnifying glass icon
- Maritime countries section at top with label "Common Maritime Registries"
- Divider, then alphabetical list
- Max height with scroll
- Selected country shows flag + name in the input

### Integration
Replace all `<input type="text">` for country fields with `<CountrySelect>`.
Ensure form values store the country code (ISO alpha-2) and display the name.

### i18n Ready
Country names should be translatable. Use English names as default but structure allows i18n overlay later.

## Validation
- Build passes
- Dropdown opens and filters correctly
- Keyboard navigation works
- Selected value persists in form
- Maritime countries appear first
- Works in both light/dark modes
