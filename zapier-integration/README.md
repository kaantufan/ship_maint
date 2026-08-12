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

1. Install Zapier CLI:
```bash
npm install -g zapier-platform-cli
```

2. Install dependencies:
```bash
npm install
```

3. Authenticate with Zapier:
```bash
zapier login
```

4. Test locally:
```bash
npm test
```

5. Do not publish from this repository session. Run the private-beta contract
review and obtain a separate provider approval before any `zapier push`.

## API Configuration

- API URL: Your Neryth instance URL (e.g., `https://api.neryth.io/v1`)
- API Key: Found in Settings > Integrations

## License

MIT
