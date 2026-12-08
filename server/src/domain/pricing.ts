import type { ActorRole } from './actor';

/**
 * 定价与浮动规则。
 * @rule B-19 参考价 = 基础服务费 + 难度系数 × 时长费 + 距离补贴
 * @rule G-21 子女端 ±5% 内直接生效；超出必须理由并进运营审核；老人端不可浮动
 */

export interface PricingConfig {
  baseFee: number;
  minuteFee: number;
  distanceSubsidyPerKm: number;
}

export const DEFAULT_PRICING: PricingConfig = {
  baseFee: 20,
  minuteFee: 1,
  distanceSubsidyPerKm: 2,
};

export const PRICE_FLOAT_LIMIT = 0.05;
export const OVERTIME_CONFIRM_RATIO = 0.3;
export const APPOINTMENT_FEE_MAX = 20;

export function roundMoney(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function roundRatio(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}

export interface ReferencePriceInput extends Partial<PricingConfig> {
  difficulty: number;
  estimatedMinutes: number;
  distanceKm: number;
}

/** 计算参考价；所有入参必须非负，否则抛 RangeError。 */
export function calcReferencePrice(input: ReferencePriceInput): number {
  const baseFee = input.baseFee ?? DEFAULT_PRICING.baseFee;
  const minuteFee = input.minuteFee ?? DEFAULT_PRICING.minuteFee;
  const distanceSubsidyPerKm = input.distanceSubsidyPerKm ?? DEFAULT_PRICING.distanceSubsidyPerKm;
  const values = [
    baseFee,
    minuteFee,
    distanceSubsidyPerKm,
    input.difficulty,
    input.estimatedMinutes,
    input.distanceKm,
  ];
  if (values.some((value) => !Number.isFinite(value) || value < 0)) {
    throw new RangeError('定价参数必须为非负有限数');
  }
  const price =
    baseFee + input.difficulty * input.estimatedMinutes * minuteFee + input.distanceKm * distanceSubsidyPerKm;
  return roundMoney(price);
}

export interface PriceAdjustmentResult {
  varianceRatio: number;
  withinLimit: boolean;
  requiresReason: boolean;
  requiresReview: boolean;
}

/** 判断最终价相对参考价的浮动比例，恰好 5% 视为在限内。 */
export function evaluatePriceAdjustment(priceRef: number, priceFinal: number): PriceAdjustmentResult {
  if (priceRef <= 0) {
    const varianceRatio = priceFinal === 0 ? 0 : Number.POSITIVE_INFINITY;
    return {
      varianceRatio,
      withinLimit: priceFinal === 0,
      requiresReason: priceFinal !== 0,
      requiresReview: priceFinal !== 0,
    };
  }
  const varianceRatio = roundRatio((priceFinal - priceRef) / priceRef);
  const withinLimit = Math.abs(varianceRatio) <= PRICE_FLOAT_LIMIT;
  return {
    varianceRatio,
    withinLimit,
    requiresReason: !withinLimit,
    requiresReview: !withinLimit,
  };
}

export interface QuoteInput {
  role: ActorRole;
  priceRef: number;
  priceFinal: number;
  reason?: string | null;
}

export interface QuoteDecision {
  allowed: boolean;
  code?: 'ELDER_PRICE_IMMUTABLE' | 'PRICE_REASON_REQUIRED';
  requiresReview: boolean;
  varianceRatio: number;
}

/** 按角色评估出价：老人端不接受任何浮动，子女端超限必须理由。 */
export function evaluateQuote(input: QuoteInput): QuoteDecision {
  const adjustment = evaluatePriceAdjustment(input.priceRef, input.priceFinal);
  // Rule G-21: 老人端不可浮动，即使 ±5% 内也不允许改价
  if (input.role === 'ELDER') {
    const unchanged = roundMoney(input.priceRef) === roundMoney(input.priceFinal);
    return {
      allowed: unchanged,
      code: unchanged ? undefined : 'ELDER_PRICE_IMMUTABLE',
      requiresReview: false,
      varianceRatio: adjustment.varianceRatio,
    };
  }
  if (adjustment.withinLimit) {
    return {
      allowed: true,
      requiresReview: false,
      varianceRatio: adjustment.varianceRatio,
    };
  }
  // Rule G-21: 超出 ±5% 必须填写理由，并进入运营审核
  const hasReason = typeof input.reason === 'string' && input.reason.trim().length > 0;
  return {
    allowed: hasReason,
    code: hasReason ? undefined : 'PRICE_REASON_REQUIRED',
    requiresReview: hasReason,
    varianceRatio: adjustment.varianceRatio,
  };
}

export interface OvertimeResult {
  ratio: number;
  percent: number;
  requiresChildConfirm: boolean;
}

/** 实际时长超预估 30% 需子女确认（严格大于 30%）。 */
export function evaluateOvertime(estimatedMinutes: number, actualMinutes: number): OvertimeResult {
  if (!Number.isFinite(estimatedMinutes) || estimatedMinutes <= 0) {
    throw new RangeError('预估时长必须为正数');
  }
  if (!Number.isFinite(actualMinutes) || actualMinutes < 0) {
    throw new RangeError('实际时长必须为非负数');
  }
  const ratio = roundRatio((actualMinutes - estimatedMinutes) / estimatedMinutes);
  return {
    ratio,
    percent: roundRatio(ratio * 100),
    requiresChildConfirm: ratio > OVERTIME_CONFIRM_RATIO,
  };
}

export function isAppointmentFeeValid(fee: number): boolean {
  return Number.isFinite(fee) && fee >= 0 && fee <= APPOINTMENT_FEE_MAX;
}
