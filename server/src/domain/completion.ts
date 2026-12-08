import type { CompletionType, OrderCategory } from '../contracts';

/**
 * 分类型完成条件与超时自动确认。
 * @rule B-20 陪诊类必须医嘱摘要 + 报告照片 + 身体状况简述
 * @rule B-21 跑腿类必须物品照片 + 完成照片
 * @rule G-28 完成证据按类别校验，缺失项返回具体清单
 */

export const ERRAND_AUTO_CONFIRM_MS = 24 * 60 * 60 * 1000;

/** 服务类别 -> 完成类型：陪诊为 MEDICAL，其余按跑腿类处理。 */
export function resolveCompletionType(category: OrderCategory): CompletionType {
  return category === '陪诊' ? 'MEDICAL' : 'ERRAND';
}

export interface CompletionEvidenceInput {
  completionType: CompletionType;
  medicalSummary?: string | null;
  reportPhotos?: string[] | null;
  conditionNote?: string | null;
  itemPhoto?: string | null;
  completionPhoto?: string | null;
}

export interface CompletionValidationResult {
  ok: boolean;
  missing: string[];
}

/** 校验完成证据；MEDICAL 与 ERRAND 的必填项不同。 */
export function validateCompletion(input: CompletionEvidenceInput): CompletionValidationResult {
  const missing: string[] = [];
  if (input.completionType === 'MEDICAL') {
    // Rule B-20: 陪诊类缺医嘱摘要/报告照片/身体状况简述任一即拒绝完成
    if (!input.medicalSummary || input.medicalSummary.trim().length === 0) {
      missing.push('medicalSummary');
    }
    if (!Array.isArray(input.reportPhotos) || input.reportPhotos.length === 0) {
      missing.push('reportPhotos');
    }
    if (!input.conditionNote || input.conditionNote.trim().length === 0) {
      missing.push('conditionNote');
    }
  } else if (input.completionType === 'ERRAND') {
    // Rule B-21: 跑腿类缺物品照片或完成照片即拒绝完成
    if (!input.itemPhoto || input.itemPhoto.trim().length === 0) {
      missing.push('itemPhoto');
    }
    if (!input.completionPhoto || input.completionPhoto.trim().length === 0) {
      missing.push('completionPhoto');
    }
  }
  return { ok: missing.length === 0, missing };
}

export interface AutoConfirmInput {
  completionType: CompletionType | null;
  status: string;
  finishedAt: number | null;
  now: number;
}

/** 仅跑腿类允许 24h 未确认自动确认；陪诊类必须人工确认。 */
export function shouldAutoConfirm(input: AutoConfirmInput): boolean {
  if (input.completionType !== 'ERRAND') {
    // Rule G-28: 陪诊类不自动确认，必须子女/老人确认
    return false;
  }
  if (input.status !== 'PENDING_CONFIRM') {
    return false;
  }
  if (input.finishedAt === null) {
    return false;
  }
  return input.now - input.finishedAt >= ERRAND_AUTO_CONFIRM_MS;
}
