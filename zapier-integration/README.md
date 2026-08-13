# Neryth Zapier Integration

Connect Neryth CMMS with 5000+ apps via Zapier (private beta only; provider
review and explicit publish approval are required).

## Triggers

- **New Work Order** - Triggers when a work order is created
- **Work Order Completed** - Triggers when a work order is completed
- **SLA Violation** - Triggers when an SLA is violated
- **Low Stock Alert** - Triggers when inventory is low

## Actions

- **Create Work Order** - Create a new work order
- **Update Work Order Status** - Update status of existing work order

## Setup

1. Install the locked runtime dependencies:
```bash
npm ci
```

2. Run the connector contracts and core schema validator:
```bash
npm test
```

3. Do not install or execute Zapier's release CLI in this repository session.
Provider login/push belongs to a separately audited, disposable owner toolchain
after private-beta review and explicit publication approval.

## API Configuration

- API URL: Your Neryth instance URL (e.g., `https://api.neryth.io/v1`)
- API Key: Found in Settings > Integrations

## License

MIT
