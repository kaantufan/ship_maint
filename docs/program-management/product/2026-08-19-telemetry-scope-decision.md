# Telemetry Scope Decision

**Decision:** `CANCELLED_AS_HARDWARE_PRODUCT`

**Date:** 2026-08-19

Neryth remains software-only. It will not own sensors, gateways, firmware, field installation, SIM contracts or hardware support. The three telemetry master-plan variants are retained as historical research and must not be used as implementation authority.

Allowed future scope is deliberately narrower:

1. manual readings entered by authorized facility users;
2. validated CSV imports with tenant/facility mapping and an audit receipt;
3. opt-in third-party API connectors with scoped credentials, rate limits, replay protection and facility isolation;
4. derived alerts that state data provenance and freshness without claiming hardware reliability.

Any connector proposal needs its own customer demand evidence, provider cost decision and implementation plan. No connector is implicitly approved by this record.
