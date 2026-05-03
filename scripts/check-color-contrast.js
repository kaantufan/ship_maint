#!/usr/bin/env node
/**
 * Color contrast heuristic (S5-T49): scans Tailwind class pairs known to be low-contrast.
 * For full WCAG AA (4.5:1 text, 3:1 UI), run Lighthouse audit on actual pages.
 * Usage: node scripts/check-color-contrast.js
 */
const fs = require("fs");
const path = require("path");

const RISKY = [
  { fg: "text-n-muted/40", bg: ["bg-n-panel", "bg-n-panel-alt"], note: "muted/40 on panel — likely fails 4.5:1" },
  { fg: "text-n-muted/60", bg: ["bg-n-panel", "bg-n-panel-alt"], note: "muted/60 on panel — borderline" },
  { fg: "text-white/40", bg: ["bg-n-panel"], note: "white/40 on dark panel — likely fails" },
  { fg: "text-white/50", bg: ["bg-n-panel"], note: "white/50 on dark panel — borderline" },
];

function walk(dir, cb) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const f = path.join(dir, e.name);
    if (e.isDirectory()) walk(f, cb);
    else if (e.isFile() && /\.(tsx|jsx)$/.test(e.name)) cb(f);
  }
}

const findings = [];
walk(path.join(__dirname, "..", "frontend", "src"), (f) => {
  const src = fs.readFileSync(f, "utf8");
  for (const r of RISKY) {
    const re = new RegExp(r.fg.replace("/", "\\/").replace(/[-]/g, "[-]"), "g");
    const matches = (src.match(re) || []).length;
    if (matches > 0) {
      findings.push({ file: path.relative(process.cwd(), f), pattern: r.fg, count: matches, note: r.note });
    }
  }
});

console.log(`Color contrast heuristic — ${findings.length} files flagged:`);
findings.slice(0, 15).forEach((f) => {
  console.log(`  ${f.file}: ${f.pattern} (${f.count}x) — ${f.note}`);
});
if (findings.length > 15) console.log(`  ... +${findings.length - 15} more`);
console.log("\nNote: heuristic-only. Run Lighthouse for actual WCAG AA verdict.");
