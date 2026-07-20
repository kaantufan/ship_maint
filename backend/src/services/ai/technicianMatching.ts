import { getTenantPrisma } from '../../config/tenantPrisma';
import logger from '../../config/logger';
import {
  heuristicEstimate,
  type HeuristicEstimateMetadata,
  type InsufficientPredictionResult,
} from './predictionContract';

interface TechnicianMatch {
  technicianId: string;
  technicianName: string;
  score: number;        // 0-1
  reason: string;       // human-readable explanation
  specializations: string[];
  successRate: number;
  currentWorkload: number;
}

interface TechnicianMatchingResult extends HeuristicEstimateMetadata {
  matches: TechnicianMatch[];
}

const MAX_CAPACITY = 10; // assumed max open WOs per technician
const TOP_N = 5;
export const REQUIRED_TECHNICIAN_HISTORY = 1;

/**
 * Match technicians to a work order based on specialization, success rate,
 * workload, and recency of similar work.
 *
 * Scores each eligible technician on four weighted factors and returns the
 * top 5 ranked candidates with explanations.
 */
export async function matchTechnicians(
  companyId: string,
  facilityId: string,
  workOrderId: string
): Promise<TechnicianMatchingResult | InsufficientPredictionResult> {
  try {
    const db = getTenantPrisma(companyId);

    // Fetch the target work order with equipment context
    const workOrder = await db.workOrder.findFirst({
      where: { id: workOrderId, companyId, facilityId },
      select: {
        id: true,
        type: true,
        facilityId: true,
        part: {
          select: {
            id: true,
            system: {
              select: { name: true },
            },
          },
        },
      },
    });

    if (!workOrder) {
      return {
        prediction: null,
        isSufficient: false,
        message: 'Work order not found.',
        currentCount: 0,
        requiredCount: 1,
      };
    }

    const equipmentType = workOrder.part?.system?.name ?? null;
    // Fetch active technicians assigned to the facility
    const technicians = await db.user.findMany({
      where: {
        companyId,
        role: { in: ['TECHNICIAN', 'MANAGER'] },
        isActive: true,
        facilityAssignments: {
          some: { facilityId },
        },
      },
      select: {
        id: true,
        name: true,
        role: true,
      },
    });

    if (technicians.length === 0) {
      return {
        prediction: null,
        isSufficient: false,
        message: 'No active technicians found for this facility.',
        currentCount: 0,
        requiredCount: 1,
      };
    }

    const now = new Date();
    const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    const ninetyDaysAgo = new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000);

    const results: TechnicianMatch[] = [];
    let dataPointCount = 0;

    for (const tech of technicians) {
      // Fetch all work orders assigned to this technician
      const techWOs = await db.workOrder.findMany({
        where: {
          companyId,
          facilityId,
          assignedToId: tech.id,
        },
        select: {
          id: true,
          status: true,
          completedDate: true,
          part: {
            select: {
              system: {
                select: { name: true },
              },
            },
          },
        },
      });

      const totalAssigned = techWOs.length;
      dataPointCount += totalAssigned;
      const completedWOs = techWOs.filter((wo) => wo.status === 'COMPLETED');
      const openWOs = techWOs.filter(
        (wo) => wo.status !== 'COMPLETED' && wo.status !== 'CANCELLED'
      );

      // (a) Specialization match (40%): WOs on same equipment type / total WOs
      let specializationScore = 0;
      const matchingEquipmentWOs = equipmentType
        ? completedWOs.filter((wo) => wo.part?.system?.name === equipmentType)
        : [];
      if (totalAssigned > 0 && equipmentType) {
        specializationScore = matchingEquipmentWOs.length / totalAssigned;
      }

      // Collect specializations (unique system names)
      const specializations = [
        ...new Set(
          completedWOs
            .map((wo) => wo.part?.system?.name)
            .filter((name): name is string => !!name)
        ),
      ];

      // (b) Success rate (30%): completed / total assigned
      const successRate = totalAssigned > 0 ? completedWOs.length / totalAssigned : 0;

      // (c) Workload (20%): 1 - (open WOs / max capacity)
      const workloadScore = Math.max(0, 1 - openWOs.length / MAX_CAPACITY);

      // (d) Recency (10%): recent similar work
      let recencyScore = 0;
      if (equipmentType) {
        const recentSimilar = matchingEquipmentWOs.filter(
          (wo) => wo.completedDate && new Date(wo.completedDate) >= thirtyDaysAgo
        );
        if (recentSimilar.length > 0) {
          recencyScore = 1;
        } else {
          const olderSimilar = matchingEquipmentWOs.filter(
            (wo) => wo.completedDate && new Date(wo.completedDate) >= ninetyDaysAgo
          );
          recencyScore = olderSimilar.length > 0 ? 0.5 : 0;
        }
      }

      // Weighted total score
      const score =
        specializationScore * 0.4 +
        successRate * 0.3 +
        workloadScore * 0.2 +
        recencyScore * 0.1;

      // Build human-readable reason based on top factor
      let reason: string;
      const factors = [
        { name: 'specialization', value: specializationScore * 0.4 },
        { name: 'success rate', value: successRate * 0.3 },
        { name: 'availability', value: workloadScore * 0.2 },
        { name: 'recent experience', value: recencyScore * 0.1 },
      ];
      factors.sort((a, b) => b.value - a.value);
      const topFactor = factors[0].name;

      if (topFactor === 'specialization') {
        reason = `${Math.round(specializationScore * 100)}% experience with ${equipmentType ?? 'similar equipment'}`;
      } else if (topFactor === 'success rate') {
        reason = `${Math.round(successRate * 100)}% success rate with ${completedWOs.length} completed work orders`;
      } else if (topFactor === 'availability') {
        reason = `Currently handling ${openWOs.length} open work orders (high availability)`;
      } else {
        reason = `Recently completed similar work on ${equipmentType ?? 'related equipment'}`;
      }

      results.push({
        technicianId: tech.id,
        technicianName: tech.name,
        score: Math.round(score * 1000) / 1000,
        reason,
        specializations,
        successRate: Math.round(successRate * 1000) / 1000,
        currentWorkload: openWOs.length,
      });
    }

    if (dataPointCount < REQUIRED_TECHNICIAN_HISTORY) {
      return {
        prediction: null,
        isSufficient: false,
        message: `Need at least ${REQUIRED_TECHNICIAN_HISTORY} historical technician work order before a heuristic match can be calculated. Currently have ${dataPointCount}.`,
        currentCount: dataPointCount,
        requiredCount: REQUIRED_TECHNICIAN_HISTORY,
      };
    }

    // Sort by score descending and return top N
    results.sort((a, b) => b.score - a.score);
    return {
      ...heuristicEstimate('WEIGHTED_RULE_SCORE', dataPointCount),
      matches: results.slice(0, TOP_N),
    };
  } catch (error) {
    logger.error('Technician matching error', { error, companyId, facilityId, workOrderId });
    throw error;
  }
}
