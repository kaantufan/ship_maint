export interface HeuristicEstimateMetadata {
  isSufficient: true;
  estimateKind: 'HEURISTIC';
  method: string;
  dataPointCount: number;
}

export interface InsufficientPredictionResult {
  prediction: null;
  isSufficient: false;
  message: string;
  currentCount: number;
  requiredCount: number;
}

export function heuristicEstimate(
  method: string,
  dataPointCount: number,
): HeuristicEstimateMetadata {
  return {
    isSufficient: true,
    estimateKind: 'HEURISTIC',
    method,
    dataPointCount,
  };
}
