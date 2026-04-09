#!/bin/bash
# =============================================================================
# Phase 2 Build Verification Script
# Neryth CMMS - Comprehensive testing and validation
# =============================================================================

set -e  # Exit on error

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

# Counters
TESTS_PASSED=0
TESTS_FAILED=0
WARNINGS=0

# Helper functions
print_header() {
    echo -e "\n${BLUE}============================================${NC}"
    echo -e "${BLUE}$1${NC}"
    echo -e "${BLUE}============================================${NC}"
}

print_success() {
    echo -e "${GREEN}✓ $1${NC}"
    ((TESTS_PASSED++))
}

print_error() {
    echo -e "${RED}✗ $1${NC}"
    ((TESTS_FAILED++))
}

print_warning() {
    echo -e "${YELLOW}⚠ $1${NC}"
    ((WARNINGS++))
}

print_info() {
    echo -e "${BLUE}ℹ $1${NC}"
}

# Get script directory
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(dirname "$SCRIPT_DIR")"

cd "$PROJECT_ROOT"

echo -e "${BLUE}"
echo "███╗   ██╗███████╗██████╗ ██╗   ██╗████████╗██╗  ██╗"
echo "████╗  ██║██╔════╝██╔══██╗╚██╗ ██╔╝╚══██╔══╝██║  ██║"
echo "██╔██╗ ██║█████╗  ██████╔╝ ╚████╔╝    ██║   ███████║"
echo "██║╚██╗██║██╔══╝  ██╔══██╗  ╚██╔╝     ██║   ██╔══██║"
echo "██║ ╚████║███████╗██║  ██║   ██║      ██║   ██║  ██║"
echo "╚═╝  ╚═══╝╚══════╝╚═╝  ╚═╝   ╚═╝      ╚═╝   ╚═╝  ╚═╝"
echo -e "${NC}"
echo "Phase 2 Build Verification"
echo "Timestamp: $(date '+%Y-%m-%d %H:%M:%S')"
echo ""

# =============================================================================
# 1. TypeScript Compilation Check - Backend
# =============================================================================
print_header "1. TypeScript Compilation - Backend"

cd "$PROJECT_ROOT/backend"

if npx tsc --noEmit 2>&1 | tee /tmp/tsc-backend.log; then
    print_success "Backend TypeScript compilation successful"
else
    print_error "Backend TypeScript compilation failed"
    cat /tmp/tsc-backend.log
fi

# =============================================================================
# 2. TypeScript Compilation Check - Frontend
# =============================================================================
print_header "2. TypeScript Compilation - Frontend"

cd "$PROJECT_ROOT/frontend"

if npx tsc --noEmit 2>&1 | tee /tmp/tsc-frontend.log; then
    print_success "Frontend TypeScript compilation successful"
else
    print_error "Frontend TypeScript compilation failed"
    cat /tmp/tsc-frontend.log
fi

# =============================================================================
# 3. Frontend Build Check
# =============================================================================
print_header "3. Frontend Production Build"

cd "$PROJECT_ROOT/frontend"

if npm run build 2>&1 | tee /tmp/build-frontend.log; then
    print_success "Frontend build successful"
else
    print_error "Frontend build failed"
    cat /tmp/build-frontend.log
fi

# =============================================================================
# 4. Prisma Schema Validation
# =============================================================================
print_header "4. Prisma Schema Validation"

cd "$PROJECT_ROOT/backend"

if npx prisma validate 2>&1 | tee /tmp/prisma-validate.log; then
    print_success "Prisma schema validation passed"
else
    print_error "Prisma schema validation failed"
    cat /tmp/prisma-validate.log
fi

# Check for pgvector extension
cd "$PROJECT_ROOT/backend"
if grep -q "pgvector" prisma/schema.prisma 2>/dev/null || grep -q "vector" prisma/schema.prisma 2>/dev/null; then
    print_success "pgvector extension detected in schema"
else
    print_warning "pgvector extension not detected - verify manually"
fi

# =============================================================================
# 5. Run Tests
# =============================================================================
print_header "5. Running Test Suite"

cd "$PROJECT_ROOT/backend"

if npx vitest run 2>&1 | tee /tmp/vitest.log; then
    print_success "All tests passed"
else
    print_error "Some tests failed"
    cat /tmp/vitest.log | tail -50
fi

# Check test coverage summary
if grep -q "Tests.*failed" /tmp/vitest.log 2>/dev/null; then
    FAILED_COUNT=$(grep "Tests.*failed" /tmp/vitest.log | grep -oE '[0-9]+ failed' | head -1 | cut -d' ' -f1)
    if [ ! -z "$FAILED_COUNT" ] && [ "$FAILED_COUNT" -gt 0 ]; then
        print_error "$FAILED_COUNT test(s) failed"
    fi
fi

# =============================================================================
# 6. Lint Check
# =============================================================================
print_header "6. Lint Check"

# Backend lint
cd "$PROJECT_ROOT/backend"
if [ -f ".eslintrc.js" ] || [ -f ".eslintrc.json" ] || [ -f "eslint.config.js" ]; then
    if npm run lint 2>&1 | tee /tmp/lint-backend.log; then
        print_success "Backend lint check passed"
    else
        print_warning "Backend lint issues found (non-blocking)"
    fi
else
    print_info "No ESLint config found for backend, skipping"
fi

# Frontend lint
cd "$PROJECT_ROOT/frontend"
if [ -f ".eslintrc.js" ] || [ -f ".eslintrc.json" ] || [ -f "eslint.config.js" ]; then
    if npm run lint 2>&1 | tee /tmp/lint-frontend.log; then
        print_success "Frontend lint check passed"
    else
        print_warning "Frontend lint issues found (non-blocking)"
    fi
else
    print_info "No ESLint config found for frontend, skipping"
fi

# =============================================================================
# 7. Dependency Audit
# =============================================================================
print_header "7. Dependency Security Audit"

cd "$PROJECT_ROOT/backend"
if npm audit --audit-level=high 2>&1 | tee /tmp/audit-backend.log; then
    print_success "Backend dependency audit passed (no high/critical vulnerabilities)"
else
    print_warning "Backend dependency vulnerabilities found - review required"
    grep -A 2 "Severity:" /tmp/audit-backend.log | head -20 || true
fi

cd "$PROJECT_ROOT/frontend"
if npm audit --audit-level=high 2>&1 | tee /tmp/audit-frontend.log; then
    print_success "Frontend dependency audit passed (no high/critical vulnerabilities)"
else
    print_warning "Frontend dependency vulnerabilities found - review required"
    grep -A 2 "Severity:" /tmp/audit-frontend.log | head -20 || true
fi

# =============================================================================
# 8. Docker Compose Validation
# =============================================================================
print_header "8. Docker Compose Validation"

cd "$PROJECT_ROOT"

if [ -f "docker-compose.yml" ]; then
    if docker-compose config > /dev/null 2>&1; then
        print_success "Docker Compose file is valid"
        
        # Check for required services
        if docker-compose config 2>&1 | grep -q "postgres"; then
            print_success "PostgreSQL service configured"
        else
            print_warning "PostgreSQL service not found in compose file"
        fi
        
        if docker-compose config 2>&1 | grep -q "redis"; then
            print_success "Redis service configured (for BullMQ)"
        else
            print_warning "Redis service not found - BullMQ requires Redis"
        fi
        
        # Check for pgvector image
        if docker-compose config 2>&1 | grep -q "pgvector\|ankane"; then
            print_success "pgvector image detected"
        else
            print_warning "pgvector image not detected - update postgres image to ankane/pgvector"
        fi
    else
        print_error "Docker Compose file validation failed"
    fi
else
    print_warning "No docker-compose.yml found"
fi

# =============================================================================
# 9. Environment Variables Check
# =============================================================================
print_header "9. Environment Variables Check"

cd "$PROJECT_ROOT/backend"

REQUIRED_ENV_VARS=(
    "DATABASE_URL"
    "JWT_SECRET"
    "AI_PROVIDER"
)

OPTIONAL_ENV_VARS=(
    "OPENAI_API_KEY"
    "ANTHROPIC_API_KEY"
    "OLLAMA_BASE_URL"
    "REDIS_URL"
)

if [ -f ".env.example" ] || [ -f ".env.phase2.example" ]; then
    print_success "Environment template file exists"
else
    print_warning "No environment template file found"
fi

for var in "${REQUIRED_ENV_VARS[@]}"; do
    if grep -q "$var" .env.example 2>/dev/null || grep -q "$var" .env.phase2.example 2>/dev/null; then
        print_success "Required variable $var documented"
    else
        print_warning "Required variable $var not found in template"
    fi
done

for var in "${OPTIONAL_ENV_VARS[@]}"; do
    if grep -q "$var" .env.example 2>/dev/null || grep -q "$var" .env.phase2.example 2>/dev/null; then
        print_success "Optional variable $var documented"
    fi
done

# =============================================================================
# 10. File Structure Validation
# =============================================================================
print_header "10. File Structure Validation"

REQUIRED_FILES=(
    "backend/src/services/ai/aiProviderService.ts"
    "backend/src/services/ai/embeddingService.ts"
    "backend/src/services/ai/ragPipeline.ts"
    "backend/src/services/ai/chatService.ts"
    "backend/src/services/ai/documentLoader.ts"
    "backend/src/routes/sensorReadings.ts"
    "backend/src/services/prediction/mtbfCalculator.ts"
    "backend/src/services/prediction/weibullAnalysis.ts"
    "backend/src/services/prediction/trendAnalysis.ts"
    "backend/src/services/prediction/anomalyDetector.ts"
)

REQUIRED_TEST_FILES=(
    "backend/src/__tests__/phase2.integration.test.ts"
    "backend/src/services/ai/aiProviderService.test.ts"
    "backend/src/services/ai/embeddingService.test.ts"
    "backend/src/services/ai/ragPipeline.test.ts"
    "backend/src/services/ai/chatService.test.ts"
    "backend/src/services/ai/documentLoader.test.ts"
    "backend/src/routes/sensorReadings.test.ts"
    "backend/src/services/prediction/predictionService.test.ts"
)

for file in "${REQUIRED_FILES[@]}"; do
    if [ -f "$PROJECT_ROOT/$file" ]; then
        print_success "Required file exists: $file"
    else
        print_error "Missing required file: $file"
    fi
done

for file in "${REQUIRED_TEST_FILES[@]}"; do
    if [ -f "$PROJECT_ROOT/$file" ]; then
        print_success "Test file exists: $file"
    else
        print_warning "Missing test file: $file"
    fi
done

# =============================================================================
# 11. Check for Critical Security Issues
# =============================================================================
print_header "11. Security Checks"

# Check for console.log in production code
cd "$PROJECT_ROOT/backend/src"
CONSOLE_COUNT=$(grep -r "console\.log" --include="*.ts" --exclude="*.test.ts" --exclude="*.spec.ts" . 2>/dev/null | wc -l)
if [ "$CONSOLE_COUNT" -gt 0 ]; then
    print_warning "Found $CONSOLE_COUNT console.log statements (should use logger)"
else
    print_success "No console.log statements found in production code"
fi

# Check for hardcoded secrets
cd "$PROJECT_ROOT/backend/src"
SECRET_PATTERNS=("password" "secret" "api_key" "apikey" "token")
FOUND_SECRETS=0
for pattern in "${SECRET_PATTERNS[@]}"; do
    count=$(grep -ri "$pattern=" --include="*.ts" --exclude="*.test.ts" --exclude-dir=node_modules . 2>/dev/null | grep -v "process\.env" | wc -l)
    FOUND_SECRETS=$((FOUND_SECRETS + count))
done

if [ "$FOUND_SECRETS" -gt 0 ]; then
    print_warning "Potential hardcoded secrets found: $FOUND_SECRETS instances"
else
    print_success "No obvious hardcoded secrets detected"
fi

# =============================================================================
# Summary
# =============================================================================
print_header "Verification Summary"

echo ""
echo -e "${GREEN}Tests Passed: $TESTS_PASSED${NC}"
echo -e "${RED}Tests Failed: $TESTS_FAILED${NC}"
echo -e "${YELLOW}Warnings: $WARNINGS${NC}"
echo ""

if [ $TESTS_FAILED -eq 0 ]; then
    echo -e "${GREEN}============================================${NC}"
    echo -e "${GREEN}Phase 2 Build Verification: PASSED${NC}"
    echo -e "${GREEN}============================================${NC}"
    echo ""
    echo "All critical checks passed. The codebase is ready for deployment."
    exit 0
else
    echo -e "${RED}============================================${NC}"
    echo -e "${RED}Phase 2 Build Verification: FAILED${NC}"
    echo -e "${RED}============================================${NC}"
    echo ""
    echo "Please fix the failed checks before proceeding."
    exit 1
fi
