import { TenantPrismaClient } from '../config/tenantPrisma';

export interface DepreciationResult {
  currentValue: number;
  monthlyDepreciation: number;
  totalDepreciation: number;
  percentDepreciated: number;
  accumulatedDepreciation: number;
}

export const depreciationService = {
  calculateDepreciation(
    purchasePrice: number,
    salvageValue: number,
    usefulLifeYears: number,
    depreciationMethod: string,
    purchaseDate: Date
  ): DepreciationResult {
    const now = new Date();
    const monthsOwned = (now.getFullYear() - purchaseDate.getFullYear()) * 12 + 
                       (now.getMonth() - purchaseDate.getMonth());
    
    if (depreciationMethod === 'LINEAR') {
      const annualDepreciation = (purchasePrice - salvageValue) / usefulLifeYears;
      const monthlyDepreciation = annualDepreciation / 12;
      const accumulatedDepreciation = Math.min(monthlyDepreciation * monthsOwned, purchasePrice - salvageValue);
      const currentValue = Math.max(purchasePrice - accumulatedDepreciation, salvageValue);
      
      return {
        currentValue,
        monthlyDepreciation,
        totalDepreciation: purchasePrice - salvageValue,
        percentDepreciated: (accumulatedDepreciation / (purchasePrice - salvageValue)) * 100,
        accumulatedDepreciation
      };
    } else if (depreciationMethod === 'DECLINING_BALANCE') {
      const rate = 2 / usefulLifeYears;
      const yearsOwned = monthsOwned / 12;
      
      let bookValue = purchasePrice;
      let accumulatedDepreciation = 0;
      
      for (let i = 0; i < Math.floor(yearsOwned); i++) {
        const yearlyDepreciation = bookValue * rate;
        accumulatedDepreciation += yearlyDepreciation;
        bookValue -= yearlyDepreciation;
      }
      
      const partialYear = yearsOwned % 1;
      if (partialYear > 0) {
        const partialDepreciation = bookValue * rate * partialYear;
        accumulatedDepreciation += partialDepreciation;
        bookValue -= partialDepreciation;
      }
      
      accumulatedDepreciation = Math.min(accumulatedDepreciation, purchasePrice - salvageValue);
      bookValue = Math.max(bookValue, salvageValue);
      
      return {
        currentValue: bookValue,
        monthlyDepreciation: accumulatedDepreciation / monthsOwned || 0,
        totalDepreciation: purchasePrice - salvageValue,
        percentDepreciated: (accumulatedDepreciation / (purchasePrice - salvageValue)) * 100,
        accumulatedDepreciation
      };
    }
    
    throw new Error('Unknown depreciation method');
  },

  async getDepreciationSchedule(
    prisma: TenantPrismaClient,
    assetId: string,
    years: number = 5
  ) {
    const asset = await prisma.part.findUnique({
      where: { id: assetId }
    });

    if (!asset) {
      throw new Error('Asset not found');
    }

    // Cast to any to access new depreciation fields until Prisma client is regenerated
    const assetWithDepreciation = asset as any;

    // Check if asset has depreciation fields
    if (!assetWithDepreciation.purchasePrice || !assetWithDepreciation.usefulLifeYears || !assetWithDepreciation.depreciationMethod) {
      throw new Error('Asset does not have depreciation configuration');
    }

    const schedule: Array<{ year: number; startValue: number; depreciation: number; endValue: number; accumulatedDepreciation: number }> = [];
    const purchaseDate = assetWithDepreciation.purchaseDate ? new Date(assetWithDepreciation.purchaseDate) : new Date();
    const purchasePrice = assetWithDepreciation.purchasePrice;
    const salvageValue = assetWithDepreciation.salvageValue || 0;
    const usefulLifeYears = assetWithDepreciation.usefulLifeYears;
    const method = assetWithDepreciation.depreciationMethod;

    let currentValue = purchasePrice;
    let totalAccumulated = 0;

    for (let year = 1; year <= years; year++) {
      const yearResult = this.calculateDepreciation(
        purchasePrice,
        salvageValue,
        usefulLifeYears,
        method,
        new Date(purchaseDate.getFullYear() + year - 1, purchaseDate.getMonth(), purchaseDate.getDate())
      );

      const yearDepreciation = year <= usefulLifeYears
        ? (purchasePrice - salvageValue) / usefulLifeYears
        : 0;

      totalAccumulated += yearDepreciation;
      const endValue = Math.max(currentValue - yearDepreciation, salvageValue);

      schedule.push({
        year,
        startValue: currentValue,
        depreciation: yearDepreciation,
        endValue,
        accumulatedDepreciation: totalAccumulated
      });

      currentValue = endValue;
    }

    return {
      assetId,
      assetName: asset.name,
      purchasePrice,
      salvageValue,
      usefulLifeYears,
      method,
      schedule
    };
  }
};