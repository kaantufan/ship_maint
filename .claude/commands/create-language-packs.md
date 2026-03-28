# /create-language-packs — Phase 4.3

**Agent:** neryth_fixer
**Phase:** 4 (Internationalization)
**Estimated Time:** 3h

## Objective
Create translation files for all 10 non-English languages based on the English source.

## Languages to Create

| File | Language | Notes |
|------|----------|-------|
| `tr.json` | Turkish | Full translation (project owner speaks Turkish) |
| `es.json` | Spanish | Full translation |
| `fr.json` | French | Full translation |
| `de.json` | German | Full translation |
| `pt.json` | Portuguese (BR) | Full translation |
| `ar.json` | Arabic | Full translation + RTL considerations |
| `zh.json` | Chinese Simplified | Full translation |
| `ja.json` | Japanese | Full translation |
| `ru.json` | Russian | Full translation |
| `ko.json` | Korean | Full translation |

## Translation Guidelines

### Maritime Terminology
Use industry-standard maritime terminology in each language:
- "Facility" → Ship/Vessel equivalent
- "Maintenance" → Standard maritime maintenance term
- "Work Order" → Standard term
- "Running Hours" → Standard marine engineering term
- "Part" → Equipment/component standard term

### Turkish Special Attention
Since the project owner is Turkish, ensure Turkish translations are natural and professional:
- Use formal register (siz form)
- Maritime terms should match Turkish maritime industry standards
- UI labels should be concise

### Arabic Special Attention
- Ensure all strings work with RTL layout
- Numbers should remain LTR within RTL text
- Date formats should use appropriate format

### General Rules
- Keep translations concise (similar length to English)
- Use formal register in all languages
- Don't translate brand names ("Neryth")
- Don't translate technical codes (error codes, status codes)
- Use standard date/number formatting per locale

## Output
All files in `frontend/src/i18n/locales/`:
- Each file has exact same key structure as `en.json`
- No missing keys
- All values translated (no English placeholders)

## Validation
- All JSON files parse without errors
- Key count matches across all locale files
- Build passes
- Switch to each language and verify major pages render correctly
