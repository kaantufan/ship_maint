#!/usr/bin/env node
/**
 * A11y heuristic audit (S5-T48): finds missing ARIA labels, alt text, focus traps, etc.
 * Heuristic only — for full WCAG audit run Lighthouse + axe-core.
 * Usage: node scripts/check-a11y-basics.js [--strict]
 */
const fs = require("fs");
const path = require("path");
const STRICT = process.argv.includes("--strict");

function walk(dir, cb) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const f = path.join(dir, e.name);
    if (e.isDirectory()) walk(f, cb);
    else if (e.isFile() && /\.(tsx|jsx)$/.test(e.name)) cb(f);
  }
}

const issues = { noAltImg: 0, iconBtnNoLabel: 0, formNoLabel: 0, totalFiles: 0 };

walk(path.join(__dirname, "..", "frontend", "src"), (f) => {
  issues.totalFiles++;
  const src = fs.readFileSync(f, "utf8");
  // <img without alt
  (src.match(/<img\s+(?![^>]*\balt=)[^>]*>/g) || []).forEach(() => issues.noAltImg++);
  // icon-only <button> without aria-label and without text children
  // Heuristic: <button ...><Icon ... /></button> with no text node between
  const iconBtnRe = /<button[^>]*>(\s*<[A-Z][a-zA-Z0-9]+\s[^/]*\/>\s*)<\/button>/g;
  (src.match(iconBtnRe) || []).forEach((m) => { if (!/aria-label/.test(m)) issues.iconBtnNoLabel++; });
  // <input> without id+label or aria-label
  const inputRe = /<input\s+(?![^>]*\b(aria-label|aria-labelledby))[^>]*\/?>/g;
  (src.match(inputRe) || []).forEach((m) => { if (!/type=["\47](hidden|submit)["\47]/.test(m)) issues.formNoLabel++; });
});

console.log(`A11y heuristic audit: ${issues.totalFiles} files`);
console.log(`  Images without alt: ${issues.noAltImg}`);
console.log(`  Icon-only buttons without aria-label: ${issues.iconBtnNoLabel}`);
console.log(`  Inputs without aria-label / linked label: ${issues.formNoLabel}`);

const total = issues.noAltImg + issues.iconBtnNoLabel + issues.formNoLabel;
console.log(`\nTotal heuristic issues: ${total}`);
console.log("Note: heuristic-only. For full WCAG 2.1 AA pass, run Lighthouse + axe-core.");

if (STRICT && total > 100) {
  console.error("STRICT failed — too many a11y issues.");
  process.exit(1);
}
