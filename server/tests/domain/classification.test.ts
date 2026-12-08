import { describe, expect, it } from 'vitest';
import { routeClassification } from '../../src/domain/classification';

describe('分类置信度分流（G-27）', () => {
  it('0.75 直接下单', () => {
    const result = routeClassification(0.75);
    expect(result.route).toBe('AUTO_ORDER');
    expect(result.needsChildConfirm).toBe(false);
    expect(result.needsManualReview).toBe(false);
  });

  it('0.7499 推子女确认', () => {
    const result = routeClassification(0.7499);
    expect(result.route).toBe('CHILD_CONFIRM');
    expect(result.needsChildConfirm).toBe(true);
    expect(result.needsManualReview).toBe(false);
  });

  it('0.5 边界推子女确认', () => {
    expect(routeClassification(0.5).route).toBe('CHILD_CONFIRM');
  });

  it('0.4999 进人工复核', () => {
    const result = routeClassification(0.4999);
    expect(result.route).toBe('MANUAL_REVIEW');
    expect(result.needsManualReview).toBe(true);
  });

  it('非法置信度抛错', () => {
    expect(() => routeClassification(1.1)).toThrow(RangeError);
    expect(() => routeClassification(Number.NaN)).toThrow(RangeError);
  });
});
