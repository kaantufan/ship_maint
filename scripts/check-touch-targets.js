#!/usr/bin/env node
/**
 * Touch-target audit (S2-T23): finds buttons/inputs without min-w/min-h ≥ 44px on mobile.
 * Heuristic only — for full a11y, run Lighthouse + WCAG checker.
 * Usage: node scripts/check-touch-targets.js [--strict]
 */
const fs = require("fs");
const path = require("path");
const STRICT = process.argv.includes("--strict");

function walk(dir, callback) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, callback);
    else if (entry.isFile() && /\.(tsx|jsx)$/.test(entry.name)) callback(full);
  }
}

let totalButtons = 0, smallButtons = 0;
const offenders = [];

walk(path.join(__dirname, "..", "frontend", "src"), (file) => {
  const src = fs.readFileSync(file, "utf8");
  const lines = src.split("\n");
  lines.forEach((line, idx) => {
    // Look for <button or <Input or <input lines
    if (!/<(button|input|Input|Button)\s/.test(line) && !/<(button|Button)>/.test(line)) return;
    totalButtons++;
    // Small touch-target heuristic: explicit small width/height OR no min-w/min-h
    const hasMinWH = /min-w-\[?(4[4-9]|[5-9]\d|\d{3})/.test(line) || /min-h-\[?(4[4-9]|[5-9]\d|\d{3})/.test(line) || /h-\[?(4[4-9]|[5-9]\d|\d{3})/.test(line) || /h-(11|12|14)/.test(line) || /py-(2|3|4|5)/.test(line);
    if (!hasMinWH && /(p-(0|1)|w-(4|5|6|7)|h-(4|5|6|7))\b/.test(line)) {
      smallButtons++;
      offenders.push(`  ${path.relative(process.cwd(), file)}:${idx + 1}: ${line.trim().slice(0, 100)}`);
    }
  });
});

console.log(`Audit ${totalButtons} button/input lines.`);
console.log(`Likely small touch-targets (heuristic): ${smallButtons}`);
if (offenders.length > 0) {
  console.log("\nSample offenders (first 10):");
  console.log(offenders.slice(0, 10).join("\n"));
}
if (STRICT && smallButtons > 50) { // tolerance threshold
  console.error("\nSTRICT failed — too many small touch-targets.");
  process.exit(1);
}
console.log("\nNote: heuristic-only. For full WCAG audit, use Lighthouse a11y.");
