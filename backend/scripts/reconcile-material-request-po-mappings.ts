import { Prisma, UserRole } from '@prisma/client';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type ReconciliationCliOptions = { companyId: string; apply: boolean };
export type LegacyMappingDecision =
  | { kind: 'MATCH'; inventoryItemId: string }
  | { kind: 'NO_MATCH' }
  | { kind: 'AMBIGUOUS' };

export function parseReconciliationCliArgs(args: readonly string[]): ReconciliationCliOptions {
  let companyId: string | undefined;
  let apply = false;
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === '--apply') {
      if (apply) throw new Error('--apply may be provided only once.');
      apply = true;
      continue;
    }
    if (argument === '--company-id') {
      if (companyId !== undefined) throw new Error('--company-id may be provided only once.');
      const value = args[index + 1];
      if (!value || value.startsWith('--')) throw new Error('--company-id requires a UUID.');
      companyId = value;
      index += 1;
      continue;
    }
    throw new Error(`Unknown option: ${argument}`);
  }
  if (!companyId || !UUID.test(companyId)) throw new Error('A single valid --company-id is required.');
  return { companyId, apply };
}

function snapshotDescription(item: { itemNameSnapshot: string; partNumberSnapshot?: string | null }): string {
  return `${item.itemNameSnapshot}${item.partNumberSnapshot ? ` (${item.partNumberSnapshot})` : ''}`;
}

/** Match only one exact source row; a best-effort guess would change stock. */
export function decideLegacyMapping(
  line: { description: string; quantityDecimal: Prisma.Decimal | string },
  requestItems: Array<{ inventoryItemId: string; itemNameSnapshot: string; partNumberSnapshot?: string | null; quantity: Prisma.Decimal | string }>,
): LegacyMappingDecision {
  const quantity = new Prisma.Decimal(line.quantityDecimal).toString();
  const matches = requestItems.filter((item) =>
    snapshotDescription(item) === line.description
    && new Prisma.Decimal(item.quantity).toString() === quantity,
  );
  if (matches.length === 0) return { kind: 'NO_MATCH' };
  if (matches.length !== 1) return { kind: 'AMBIGUOUS' };
  return { kind: 'MATCH', inventoryItemId: matches[0].inventoryItemId };
}

export type AggregateCounts = { scanned: number; matched: number; applied: number; noMatch: number; ambiguous: number; unavailable: number; stale: number; scopeMismatch: number; terminal: number };

export function hasBlockingReconciliationOutcome(counts: AggregateCounts): boolean {
  return counts.noMatch > 0 || counts.ambiguous > 0 || counts.unavailable > 0 || counts.stale > 0 || counts.scopeMismatch > 0 || counts.terminal > 0;
}

export async function executeMaterialRequestPoReconciliation(
  options: ReconciliationCliOptions,
  db: any,
  stdout: (value: string) => void,
): Promise<0 | 2> {
  const lines = await db.purchaseOrderItem.findMany({
    where: {
      companyId: options.companyId,
      inventoryDisposition: 'UNRESOLVED',
      receivedQuantityDecimal: new Prisma.Decimal(0),
      purchaseOrder: { materialRequestId: { not: null } },
    },
    select: {
      id: true,
      purchaseOrderId: true,
      companyId: true,
      facilityId: true,
      description: true,
      quantityDecimal: true,
      version: true,
      purchaseOrder: {
        select: {
          id: true,
          facilityId: true,
          status: true,
          materialRequest: {
            select: {
              id: true,
              facilityId: true,
              items: { select: { inventoryItemId: true, itemNameSnapshot: true, partNumberSnapshot: true, quantity: true } },
            },
          },
        },
      },
    },
    orderBy: { id: 'asc' },
  });
  const counts: AggregateCounts = { scanned: lines.length, matched: 0, applied: 0, noMatch: 0, ambiguous: 0, unavailable: 0, stale: 0, scopeMismatch: 0, terminal: 0 };
  const decisions: Array<Record<string, string>> = [];
  for (const line of lines) {
    const opaque = { purchaseOrderId: line.purchaseOrderId, purchaseOrderItemId: line.id };
    const request = line.purchaseOrder.materialRequest;
    if (!request || line.facilityId !== line.purchaseOrder.facilityId || line.purchaseOrder.facilityId !== request.facilityId) {
      counts.scopeMismatch += 1;
      decisions.push({ ...opaque, outcome: 'SCOPE_MISMATCH' });
      continue;
    }
    if (line.purchaseOrder.status === 'RECEIVED' || line.purchaseOrder.status === 'CANCELLED') {
      counts.terminal += 1;
      decisions.push({ ...opaque, outcome: 'TERMINAL' });
      continue;
    }
    const decision = decideLegacyMapping(line, request.items);
    if (decision.kind === 'NO_MATCH') {
      counts.noMatch += 1;
      decisions.push({ ...opaque, outcome: 'NO_MATCH' });
      continue;
    }
    if (decision.kind === 'AMBIGUOUS') {
      counts.ambiguous += 1;
      decisions.push({ ...opaque, outcome: 'AMBIGUOUS' });
      continue;
    }
    counts.matched += 1;
    // Dry run still verifies the concrete target. It must never announce a
    // mapping that the APPLY path would reject due to scope or soft deletion.
    const activeInventory = await db.inventoryItem.findFirst({
      where: { id: decision.inventoryItemId, companyId: options.companyId, facilityId: line.facilityId, deletedAt: null },
      select: { id: true },
    });
    if (!activeInventory) {
      counts.unavailable += 1;
      decisions.push({ ...opaque, outcome: 'UNAVAILABLE' });
      continue;
    }
    if (!options.apply) {
      decisions.push({ ...opaque, outcome: 'WOULD_MAP', inventoryItemId: decision.inventoryItemId });
      continue;
    }
    const outcome = await db.$transaction(async (tx: any) => {
      // Serialise against PO cancellation/receipt before trusting the outer
      // candidate. Prisma's tenant extension cannot scope raw SQL, so the
      // company predicate is explicit and bound in this static query.
      await tx.$queryRaw(Prisma.sql`
        SELECT "id"
        FROM "purchase_orders"
        WHERE "id" = ${line.purchaseOrderId}
          AND "companyId" = ${options.companyId}
        FOR UPDATE
      `);
      const currentOrder = await tx.purchaseOrder.findFirst({
        where: { id: line.purchaseOrderId, companyId: options.companyId },
        select: {
          id: true,
          facilityId: true,
          status: true,
          materialRequest: {
            select: {
              id: true,
              facilityId: true,
              items: { select: { inventoryItemId: true, itemNameSnapshot: true, partNumberSnapshot: true, quantity: true } },
            },
          },
        },
      });
      const currentRequest = currentOrder?.materialRequest;
      if (!currentOrder || !currentRequest || currentOrder.facilityId !== line.facilityId || currentRequest.facilityId !== currentOrder.facilityId) {
        return 'SCOPE_MISMATCH' as const;
      }
      if (currentOrder.status === 'RECEIVED' || currentOrder.status === 'CANCELLED') {
        return 'TERMINAL' as const;
      }
      const currentDecision = decideLegacyMapping(line, currentRequest.items);
      if (currentDecision.kind === 'NO_MATCH') return 'NO_MATCH' as const;
      if (currentDecision.kind === 'AMBIGUOUS') return 'AMBIGUOUS' as const;
      // A changed source must be handled by an operator; never silently map
      // a line to a different item between the outer read and APPLY.
      if (currentDecision.inventoryItemId !== decision.inventoryItemId) return 'STALE' as const;
      const inventory = await tx.inventoryItem.findFirst({
        where: { id: currentDecision.inventoryItemId, companyId: options.companyId, facilityId: line.facilityId, deletedAt: null },
        select: { id: true },
      });
      if (!inventory) return 'UNAVAILABLE' as const;
      const updated = await tx.purchaseOrderItem.updateMany({
        where: {
          id: line.id,
          purchaseOrderId: line.purchaseOrderId,
          companyId: options.companyId,
          facilityId: line.facilityId,
          inventoryDisposition: 'UNRESOLVED',
          receivedQuantityDecimal: new Prisma.Decimal(0),
          version: line.version,
        },
        data: { inventoryDisposition: 'STOCK', inventoryItemId: currentDecision.inventoryItemId, version: { increment: 1 } },
      });
      if (updated.count !== 1) return 'STALE' as const;
      await tx.procurementAudit.create({
        data: {
          companyId: options.companyId,
          facilityId: line.facilityId,
          purchaseOrderId: line.purchaseOrderId,
          action: 'MAP_INVENTORY',
          fromState: 'UNRESOLVED',
          toState: 'STOCK',
          metadata: { purchaseOrderItemId: line.id, inventoryItemId: currentDecision.inventoryItemId, source: 'MATERIAL_REQUEST_PO_RECONCILIATION' },
          actorId: null,
          actorNameSnapshot: 'material-request-po-reconciliation',
          actorRoleSnapshot: UserRole.SUPER_ADMIN,
        },
      });
      return 'APPLIED' as const;
    });
    if (outcome === 'APPLIED') counts.applied += 1;
    if (outcome === 'UNAVAILABLE') counts.unavailable += 1;
    if (outcome === 'STALE') counts.stale += 1;
    if (outcome === 'SCOPE_MISMATCH') counts.scopeMismatch += 1;
    if (outcome === 'TERMINAL') counts.terminal += 1;
    if (outcome === 'NO_MATCH') counts.noMatch += 1;
    if (outcome === 'AMBIGUOUS') counts.ambiguous += 1;
    decisions.push({ ...opaque, outcome, ...(outcome === 'APPLIED' ? { inventoryItemId: decision.inventoryItemId } : {}) });
  }
  // IDs are opaque UUIDs. Deliberately omit vendors, users, e-mails and all prices.
  stdout(JSON.stringify({ mode: options.apply ? 'APPLY' : 'DRY_RUN', counts, decisions }, null, 2));
  return hasBlockingReconciliationOutcome(counts) ? 2 : 0;
}

async function main(): Promise<number> {
  const options = parseReconciliationCliArgs(process.argv.slice(2));
  // The CLI owns one explicit tenant authority. Importing this module for a
  // test does not construct or connect a database client.
  const [{ getTenantPrisma }, { prisma }] = await Promise.all([
    import('../src/config/tenantPrisma'),
    import('../src/config/database'),
  ]);
  try {
    return await executeMaterialRequestPoReconciliation(options, getTenantPrisma(options.companyId), (value) => console.log(value));
  } finally {
    await prisma.$disconnect();
  }
}

if (typeof require !== 'undefined' && require.main === module) {
  main()
    .then((exitCode) => { process.exitCode = exitCode; })
    .catch(() => {
      // Keep operational failures non-sensitive: DB URLs, vendor values and
      // internal driver text do not belong in an operator-visible report.
      console.error('Material-request PO reconciliation failed.');
      process.exitCode = 1;
    });
}
