import { prisma } from '../src/config/database';
import { getTenantPrisma } from '../src/config/tenantPrisma';
import { reconcileProcurement } from '../src/services/procurementReconciliationService';

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const companyArg = args.find((arg) => arg.startsWith('--company='))?.slice('--company='.length);
  const poArg = args.find((arg) => arg.startsWith('--purchase-order='))?.slice('--purchase-order='.length);
  const companies = companyArg ? [{ id: companyArg }] : await prisma.company.findMany({ select: { id: true } });
  let exitCode = 0;
  for (const company of companies) {
    const report = await reconcileProcurement(getTenantPrisma(company.id), { companyId: company.id, purchaseOrderId: poArg });
    process.stdout.write(`${JSON.stringify(report)}\n`);
    if (!report.zeroDrift) exitCode = 2;
  }
  process.exitCode = exitCode;
}

main()
  .catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
