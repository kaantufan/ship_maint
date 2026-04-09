import * as ss from 'simple-statistics';
import { erf } from 'mathjs';

export interface WeibullParameters {
    shape: number;      // β (beta) - shape parameter
    scale: number;      // η (eta) - scale parameter (characteristic life)
    location: number;   // γ (gamma) - location parameter (default 0)
}

export interface WeibullResult {
    parameters: WeibullParameters;
    reliability: number;           // Current reliability R(t)
    failureProbability: number;  // Current failure probability F(t)
    hazardRate: number;           // Instantaneous failure rate
    meanLife: number;            // Mean time to failure (MTTF)
    medianLife: number;         // Median time to failure
    confidence: number;          // Confidence in the fit
    sampleSize: number;
    fitQuality: 'excellent' | 'good' | 'fair' | 'poor';
    predictions: {
        time: number;             // Operating hours
        reliability: number;    // R(t)
        failureProbability: number; // F(t)
    }[];
}

export class WeibullError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'WeibullError';
    }
}

const MIN_SAMPLES = 3;

/**
 * Estimate Weibull parameters using maximum likelihood estimation (MLE)
 * with Newton-Raphson method for shape parameter
 */
export function estimateWeibullParameters(
    failureTimes: number[],
    location: number = 0
): WeibullParameters {
    if (!failureTimes || failureTimes.length < MIN_SAMPLES) {
        throw new WeibullError(`Minimum ${MIN_SAMPLES} failure times required. Got ${failureTimes?.length || 0}.`);
    }

    // Remove location parameter and filter valid values
    const adjustedTimes = failureTimes
        .filter(t => t !== null && t !== undefined && !isNaN(t) && t > location)
        .map(t => t - location);

    if (adjustedTimes.length < MIN_SAMPLES) {
        throw new WeibullError(`Only ${adjustedTimes.length} valid failure times after adjustment. Minimum ${MIN_SAMPLES} required.`);
    }

    const n = adjustedTimes.length;
    const lnT = adjustedTimes.map(t => Math.log(t));
    const meanLnT = ss.mean(lnT);

    // Newton-Raphson iteration to find shape parameter (beta)
    let beta = 1.0; // Initial guess
    const maxIterations = 100;
    const tolerance = 1e-6;

    for (let i = 0; i < maxIterations; i++) {
        // Calculate terms for the equation
        const tToBeta = adjustedTimes.map(t => Math.pow(t, beta));
        const sumTToBeta = ss.sum(tToBeta);
        
        const tToBetaLnT = adjustedTimes.map((t, idx) => Math.pow(t, beta) * lnT[idx]);
        const sumTToBetaLnT = ss.sum(tToBetaLnT);
        
        const tToBetaLnTSquared = adjustedTimes.map((t, idx) => Math.pow(t, beta) * Math.pow(lnT[idx], 2));
        const sumTToBetaLnTSquared = ss.sum(tToBetaLnTSquared);

        // Newton-Raphson: f(beta) / f'(beta)
        const f = (n / beta) - n * meanLnT + (n * sumTToBetaLnT / sumTToBeta);
        const fPrime = -(n / Math.pow(beta, 2)) + 
            n * ((sumTToBetaLnTSquared * sumTToBeta - Math.pow(sumTToBetaLnT, 2)) / Math.pow(sumTToBeta, 2));

        const delta = f / fPrime;
        beta = beta - delta;

        if (Math.abs(delta) < tolerance) {
            break;
        }

        // Ensure beta stays positive and finite
        if (beta <= 0 || !isFinite(beta)) {
            beta = 1.0;
        }
    }

    // Calculate scale parameter (eta)
    // Fallback to simple method if Newton-Raphson fails
    let eta: number;
    if (!isFinite(beta) || beta <= 0) {
        beta = 1.0;
    }
    
    const sumTToBeta = ss.sum(adjustedTimes.map(t => Math.pow(t, beta)));
    if (sumTToBeta <= 0 || !isFinite(sumTToBeta)) {
        // Fallback: use mean of failure times
        eta = ss.mean(adjustedTimes);
    } else {
        eta = Math.pow(sumTToBeta / n, 1 / beta);
    }

    // Final sanity checks
    if (!isFinite(beta) || beta <= 0) beta = 1.0;
    if (!isFinite(eta) || eta <= 0) eta = ss.mean(adjustedTimes) || 1.0;

    return {
        shape: Math.round(beta * 1000) / 1000,
        scale: Math.round(eta * 100) / 100,
        location,
    };
}

/**
 * Weibull reliability function: R(t) = exp(-((t - γ) / η)^β)
 */
export function weibullReliability(t: number, params: WeibullParameters): number {
    if (t <= params.location) {
        return 1.0;
    }
    const adjustedT = t - params.location;
    const exponent = -Math.pow(adjustedT / params.scale, params.shape);
    return Math.exp(exponent);
}

/**
 * Weibull CDF (failure probability): F(t) = 1 - exp(-((t - γ) / η)^β)
 */
export function weibullCDF(t: number, params: WeibullParameters): number {
    return 1 - weibullReliability(t, params);
}

/**
 * Weibull PDF (probability density function)
 */
export function weibullPDF(t: number, params: WeibullParameters): number {
    if (t <= params.location) {
        return 0;
    }
    const adjustedT = t - params.location;
    const term1 = (params.shape / params.scale);
    const term2 = Math.pow(adjustedT / params.scale, params.shape - 1);
    const term3 = Math.exp(-Math.pow(adjustedT / params.scale, params.shape));
    return term1 * term2 * term3;
}

/**
 * Weibull hazard rate (instantaneous failure rate): h(t) = (β/η) * ((t-γ)/η)^(β-1)
 */
export function weibullHazardRate(t: number, params: WeibullParameters): number {
    if (t <= params.location) {
        return 0;
    }
    const adjustedT = t - params.location;
    return (params.shape / params.scale) * Math.pow(adjustedT / params.scale, params.shape - 1);
}

/**
 * Mean time to failure (MTTF) for Weibull: η * Γ(1 + 1/β)
 * Uses approximation for gamma function
 */
export function weibullMTTF(params: WeibullParameters): number {
    // Lanczos approximation for Gamma function
    const gamma = lanczosGamma(1 + 1 / params.shape);
    return params.scale * gamma;
}

/**
 * Median life (B50 life): η * (ln 2)^(1/β)
 */
export function weibullMedianLife(params: WeibullParameters): number {
    return params.scale * Math.pow(Math.log(2), 1 / params.shape);
}

/**
 * B-life: time at which R% of units survive
 * B10 = time where 10% have failed (90% survive)
 */
export function weibullBLife(percentFailed: number, params: WeibullParameters): number {
    const survivalRate = 1 - (percentFailed / 100);
    return params.scale * Math.pow(-Math.log(survivalRate), 1 / params.shape) + params.location;
}

/**
 * Perform complete Weibull analysis on failure data
 */
export function performWeibullAnalysis(
    failureTimes: number[],
    currentOperatingHours: number,
    location: number = 0
): WeibullResult {
    const params = estimateWeibullParameters(failureTimes, location);

    // Calculate reliability metrics at current time
    const reliability = weibullReliability(currentOperatingHours, params);
    const failureProbability = weibullCDF(currentOperatingHours, params);
    const hazardRate = weibullHazardRate(currentOperatingHours, params);
    const meanLife = weibullMTTF(params);
    const medianLife = weibullMedianLife(params);

    // Generate predictions for future times
    const predictions = [];
    const predictionHorizons = [30, 60, 90, 180, 365]; // days
    for (const days of predictionHorizons) {
        const futureHours = currentOperatingHours + (days * 24);
        predictions.push({
            time: futureHours,
            reliability: Math.round(weibullReliability(futureHours, params) * 1000) / 1000,
            failureProbability: Math.round(weibullCDF(futureHours, params) * 1000) / 1000,
        });
    }

    // Calculate confidence and fit quality based on sample size and parameter stability
    const sampleSize = failureTimes.length;
    let confidence: number;
    let fitQuality: 'excellent' | 'good' | 'fair' | 'poor';

    if (sampleSize >= 20) {
        confidence = 0.95;
        fitQuality = 'excellent';
    } else if (sampleSize >= 10) {
        confidence = 0.85;
        fitQuality = 'good';
    } else if (sampleSize >= 5) {
        confidence = 0.70;
        fitQuality = 'fair';
    } else {
        confidence = 0.50;
        fitQuality = 'poor';
    }

    // Adjust confidence based on shape parameter reasonableness
    if (params.shape < 0.5 || params.shape > 10) {
        confidence *= 0.8;
        fitQuality = fitQuality === 'excellent' ? 'good' : 
                     fitQuality === 'good' ? 'fair' : 'poor';
    }

    return {
        parameters: params,
        reliability: Math.round(reliability * 1000) / 1000,
        failureProbability: Math.round(failureProbability * 1000) / 1000,
        hazardRate: Math.round(hazardRate * 10000) / 10000,
        meanLife: Math.round(meanLife * 100) / 100,
        medianLife: Math.round(medianLife * 100) / 100,
        confidence: Math.round(confidence * 100) / 100,
        sampleSize,
        fitQuality,
        predictions,
    };
}

/**
 * Lanczos approximation for Gamma function
 * Used for calculating MTTF
 */
function lanczosGamma(z: number): number {
    const g = 7;
    const p = [
        0.99999999999980993,
        676.5203681218851,
        -1259.1392167224028,
        771.32342877765313,
        -176.61502916214059,
        12.507343278686905,
        -0.13857109526572012,
        9.9843695780195716e-6,
        1.5056327351493116e-7
    ];

    if (z < 0.5) {
        return Math.PI / (Math.sin(Math.PI * z) * lanczosGamma(1 - z));
    }

    z -= 1;
    let x = p[0];
    for (let i = 1; i < g + 2; i++) {
        x += p[i] / (z + i);
    }

    const t = z + g + 0.5;
    return Math.sqrt(2 * Math.PI) * Math.pow(t, z + 0.5) * Math.exp(-t) * x;
}

/**
 * Compare two Weibull distributions using likelihood ratio test
 * Returns true if distributions are significantly different
 */
export function compareWeibullDistributions(
    params1: WeibullParameters,
    sample1: number[],
    params2: WeibullParameters,
    sample2: number[]
): { areDifferent: boolean; confidence: number } {
    // Calculate log-likelihoods for each sample under both distributions
    const ll1Under1 = calculateLogLikelihood(sample1, params1);
    const ll1Under2 = calculateLogLikelihood(sample1, params2);
    const ll2Under1 = calculateLogLikelihood(sample2, params1);
    const ll2Under2 = calculateLogLikelihood(sample2, params2);

    // Likelihood ratio test statistic
    const lr = -2 * ((ll1Under1 + ll2Under2) - (ll1Under2 + ll2Under1));
    
    // Approximate p-value using chi-square distribution with 2 degrees of freedom
    // (testing shape and scale parameters)
    const pValue = 1 - chiSquareCDF(lr, 2);
    
    return {
        areDifferent: pValue < 0.05,
        confidence: 1 - pValue,
    };
}

function calculateLogLikelihood(data: number[], params: WeibullParameters): number {
    return data.reduce((sum, t) => {
        if (t <= params.location) return sum + Math.log(0.0001); // Very small probability
        const pdf = weibullPDF(t, params);
        return sum + Math.log(Math.max(pdf, 1e-300));
    }, 0);
}

function chiSquareCDF(x: number, k: number): number {
    // Approximation of chi-square CDF using incomplete gamma function
    // Using regularized gamma function approximation
    if (x <= 0) return 0;
    
    // Use approximation for large k
    if (k > 50) {
        const z = (Math.pow(x / k, 1/3) - (1 - 2/(9*k))) / Math.sqrt(2/(9*k));
        return 0.5 * (1 + erf(z / Math.sqrt(2)));
    }
    
    // Simplified approximation for small k
    return 1 - Math.exp(-x / 2) * Math.pow(x / 2, k / 2 - 1);
}
