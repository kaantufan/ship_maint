#!/bin/bash
# Neryth stres testi — orkestratör.
# Sıralı çalıştırma + abort gate (smoke fail → kalanı atla).

set -e
cd "$(dirname "$0")/.."

K6=${K6:-~/bin/k6}
REPORT_DIR=reports
mkdir -p "$REPORT_DIR"

echo "=========================================="
echo "Neryth Stres Testi — $(date -u +%Y-%m-%dT%H:%M:%SZ)"
echo "BASE_URL=${NERYTH_BASE_URL:-https://app.neryth.com}"
echo "HAS_TOKEN=${NERYTH_TEST_TOKEN:+yes}${NERYTH_TEST_TOKEN:-no}"
echo "=========================================="

# 1. Smoke (abort gate)
echo ""
echo "[1/7] SMOKE TEST"
if ! $K6 run --quiet scripts/01-smoke.js; then
  echo "🛑 SMOKE FAIL — stopping. Diğer senaryolar iptal."
  exit 1
fi

# 2. Load
echo ""
echo "[2/7] LOAD TEST (50 VU, 5dk)"
$K6 run --quiet scripts/02-load.js || echo "⚠️  LOAD threshold breach — devam ediyoruz, raporu kontrol et."

# 3. Spike (stress'ten önce daha az invasive)
echo ""
echo "[3/7] SPIKE TEST"
$K6 run --quiet scripts/04-spike.js || echo "⚠️  SPIKE threshold breach"

# 4. Stress
echo ""
echo "[4/7] STRESS TEST (ramp 0→200 VU, ~13dk)"
$K6 run --quiet scripts/03-stress.js || echo "⚠️  STRESS threshold breach (kırılma noktası bulundu — beklenen)"

# 5. RAG (token gerektirir)
if [ -n "$NERYTH_TEST_TOKEN" ]; then
  echo ""
  echo "[5/7] RAG/AI CHAT STRESS"
  $K6 run --quiet scripts/05-rag-chat.js || echo "⚠️  RAG threshold breach"
else
  echo "[5/7] RAG/AI CHAT — skipped (no token)"
fi

# 6. Multi-tenant (multiple tokens gerektirir)
if [ -n "$NERYTH_TENANT_TOKENS" ]; then
  echo ""
  echo "[6/7] MULTI-TENANT ISOLATION"
  $K6 run --quiet scripts/06-multi-tenant.js || echo "⚠️  MULTI-TENANT threshold breach"
else
  echo "[6/7] MULTI-TENANT — skipped (need NERYTH_TENANT_TOKENS=t1,t2,...)"
fi

# 7. Lighthouse
if command -v lighthouse &>/dev/null; then
  echo ""
  echo "[7/7] LIGHTHOUSE"
  lighthouse https://neryth.com --quiet --chrome-flags="--headless --no-sandbox" \
    --output=json --output=html \
    --output-path="$REPORT_DIR/lighthouse-landing" || true
  lighthouse https://app.neryth.com/login --quiet --chrome-flags="--headless --no-sandbox" \
    --output=json --output=html \
    --output-path="$REPORT_DIR/lighthouse-login" || true
else
  echo "[7/7] LIGHTHOUSE — skipped (lighthouse not installed)"
fi

echo ""
echo "=========================================="
echo "✅ Tüm test koşumu tamamlandı"
echo "Raporlar: stress-test/reports/"
echo "=========================================="
