import { describe, expect, it } from 'vitest';
import {
  calcReferencePrice,
  evaluateOvertime,
  evaluatePriceAdjustment,
  evaluateQuote,
  roundMoney,
} from '../../src/domain/pricing';

describe('定价与 ±5% 浮动（B-19/G-21）', () => {
  it('参考价 = 基础服务费 + 难度系数×时长费 + 距离补贴', () => {
    const price = calcReferencePrice({
      baseFee: 20,
      minuteFee: 1,
      distanceSubsidyPerKm: 2,
      difficulty: 1.5,
      estimatedMinutes: 60,
      distanceKm: 5,
    });
    // 20 + 1.5 * 60 * 1 + 5 * 2 = 120
    expect(price).toBe(120);
  });

  it('恰好 5% 浮动直接生效', () => {
    const result = evaluatePriceAdjustment(100, 105);
    expect(result.withinLimit).toBe(true);
    expect(result.requiresReason).toBe(false);
    expect(result.requiresReview).toBe(false);
  });

  it('5.01% 需要理由并进审核', () => {
    const result = evaluatePriceAdjustment(100, 105.01);
    expect(result.withinLimit).toBe(false);
    expect(result.requiresReason).toBe(true);
    expect(result.requiresReview).toBe(true);
    expect(result.varianceRatio).toBeGreaterThan(0.05);
  });

  it('老人端不可浮动', () => {
    const decision = evaluateQuote({ role: 'ELDER', priceRef: 100, priceFinal: 105 });
    expect(decision.allowed).toBe(false);
    expect(decision.code).toBe('ELDER_PRICE_IMMUTABLE');
    // 老人端等值出价允许
    expect(evaluateQuote({ role: 'ELDER', priceRef: 100, priceFinal: 100 }).allowed).toBe(true);
  });

  it('子女端超限无理由拒绝，有理由进审核', () => {
    const rejected = evaluateQuote({ role: 'CHILD', priceRef: 100, priceFinal: 120 });
    expect(rejected.allowed).toBe(false);
    expect(rejected.code).toBe('PRICE_REASON_REQUIRED');

    const accepted = evaluateQuote({
      role: 'CHILD',
      priceRef: 100,
      priceFinal: 120,
      reason: '周末加急',
    });
    expect(accepted.allowed).toBe(true);
    expect(accepted.requiresReview).toBe(true);
  });

  it('实际时长超预估 30% 需子女确认', () => {
    expect(evaluateOvertime(60, 78).requiresChildConfirm).toBe(false);
    expect(evaluateOvertime(60, 78.1).requiresChildConfirm).toBe(true);
    expect(evaluateOvertime(60, 90).percent).toBe(50);
  });

  it('金额统一四舍五入到分', () => {
    expect(roundMoney(10.005)).toBe(10.01);
  });
});
