/**
 * 意图分类置信度分流。
 * @rule G-27 ≥0.75 直接下单；0.5~0.75 待确认推子女；<0.5 人工复核
 * @rule B-17 分类结果与人工修正必须落库
 */

export const DIRECT_ORDER_THRESHOLD = 0.75;
export const CHILD_CONFIRM_THRESHOLD = 0.5;

export type ClassificationRoute = 'AUTO_ORDER' | 'CHILD_CONFIRM' | 'MANUAL_REVIEW';

export interface ClassificationResult {
  confidence: number;
  route: ClassificationRoute;
  needsChildConfirm: boolean;
  needsManualReview: boolean;
}

/** 按阈值决定分流路线；边界：0.75 直接下单，0.5 推子女确认。 */
export function routeClassification(confidence: number): ClassificationResult {
  if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
    throw new RangeError('置信度必须位于 [0,1]');
  }
  if (confidence >= DIRECT_ORDER_THRESHOLD) {
    return {
      confidence,
      route: 'AUTO_ORDER',
      needsChildConfirm: false,
      needsManualReview: false,
    };
  }
  if (confidence >= CHILD_CONFIRM_THRESHOLD) {
    return {
      confidence,
      route: 'CHILD_CONFIRM',
      needsChildConfirm: true,
      needsManualReview: false,
    };
  }
  return {
    confidence,
    route: 'MANUAL_REVIEW',
    needsChildConfirm: false,
    needsManualReview: true,
  };
}

export interface HumanCorrection {
  source: 'CLASSIFIER' | 'CHILD' | 'OPS';
  originalCategory: string;
  correctedCategory: string;
  correctedBy: string;
  correctedAt: number;
  note?: string;
}

/** 人工修正记录统一写入 review_queue / audit_logs，保留原始分类便于复盘。 */
export function buildHumanCorrection(input: HumanCorrection): HumanCorrection & { type: 'CATEGORY_CORRECTION' } {
  return { ...input, type: 'CATEGORY_CORRECTION' };
}
