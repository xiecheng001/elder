import { describe, expect, it } from 'vitest';
import { resolveCompletionType, shouldAutoConfirm, validateCompletion } from '../../src/domain/completion';

describe('分类型完成条件（B-20/B-21/G-28）', () => {
  it('MEDICAL 缺项拒绝并返回缺失清单', () => {
    const result = validateCompletion({ completionType: 'MEDICAL', reportPhotos: [] });
    expect(result.ok).toBe(false);
    expect(result.missing).toEqual(['medicalSummary', 'reportPhotos', 'conditionNote']);
  });

  it('MEDICAL 三项齐全通过', () => {
    const result = validateCompletion({
      completionType: 'MEDICAL',
      medicalSummary: '医生建议复查',
      reportPhotos: ['evidence/ord_1/a.jpg'],
      conditionNote: '精神状态良好',
    });
    expect(result.ok).toBe(true);
    expect(result.missing).toEqual([]);
  });

  it('ERRAND 缺项拒绝', () => {
    const result = validateCompletion({ completionType: 'ERRAND', itemPhoto: 'evidence/ord_1/item.jpg' });
    expect(result.ok).toBe(false);
    expect(result.missing).toEqual(['completionPhoto']);
  });

  it('ERRAND 两项齐全通过', () => {
    const result = validateCompletion({
      completionType: 'ERRAND',
      itemPhoto: 'evidence/ord_1/item.jpg',
      completionPhoto: 'evidence/ord_1/done.jpg',
    });
    expect(result.ok).toBe(true);
  });

  it('仅跑腿类 24h 自动确认，陪诊不自动', () => {
    const now = 100 * 3600 * 1000;
    expect(
      shouldAutoConfirm({
        completionType: 'ERRAND',
        status: 'PENDING_CONFIRM',
        finishedAt: now - 24 * 3600 * 1000,
        now,
      }),
    ).toBe(true);
    expect(
      shouldAutoConfirm({
        completionType: 'MEDICAL',
        status: 'PENDING_CONFIRM',
        finishedAt: now - 48 * 3600 * 1000,
        now,
      }),
    ).toBe(false);
    expect(
      shouldAutoConfirm({
        completionType: 'ERRAND',
        status: 'PENDING_CONFIRM',
        finishedAt: now - 23 * 3600 * 1000,
        now,
      }),
    ).toBe(false);
  });

  it('服务类别映射完成类型', () => {
    expect(resolveCompletionType('陪诊')).toBe('MEDICAL');
    expect(resolveCompletionType('代取药')).toBe('ERRAND');
  });
});
