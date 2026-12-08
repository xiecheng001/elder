import type { OrderCategory } from '../../contracts';

/**
 * 意图分类器接口 + Mock 实现（可注入替换为真实 ASR/LLM 分类）。
 * @rule G-27 输出类别 + 置信度，由 domain/classification 按阈值分流
 */

export interface IntentClassification {
  category: OrderCategory;
  confidence: number;
  text: string | null;
}

export interface IntentClassifier {
  classify(input: { eventId: string; audioRef: string | null; text?: string }): Promise<IntentClassification>;
}

/**
 * Mock 意图分类：按 audioRef/文本关键词命中测试类别。
 * TODO: 接入真实意图分类（ASR 转写 + 领域模型），替换 MockIntentClassifier。
 */
export class MockIntentClassifier implements IntentClassifier {
  async classify(input: { eventId: string; audioRef: string | null; text?: string }): Promise<IntentClassification> {
    const hint = `${input.text ?? ''} ${input.audioRef ?? ''}`.toLowerCase();
    if (/medical|hospital|陪诊|医院/.test(hint)) {
      return { category: '陪诊', confidence: 0.9, text: input.text ?? null };
    }
    if (/medicine|drug|取药|药/.test(hint)) {
      return { category: '代取药', confidence: 0.82, text: input.text ?? null };
    }
    if (/bill|fee|缴费/.test(hint)) {
      return { category: '代缴费', confidence: 0.78, text: input.text ?? null };
    }
    // 默认低置信度，进入人工复核（G-27）
    return { category: '其他', confidence: 0.42, text: input.text ?? null };
  }
}

/** 便于单测注入固定置信度的分类器（不用于生产）。 */
export class FixedIntentClassifier implements IntentClassifier {
  constructor(
    private readonly result: IntentClassification,
  ) {}

  async classify(): Promise<IntentClassification> {
    return this.result;
  }
}

/** 事件未命中关键词时的兜底分类（供调用方显式注入）。 */
export async function classifyIntent(input: {
  eventId: string;
  audioRef: string | null;
  text?: string;
}): Promise<IntentClassification> {
  return new MockIntentClassifier().classify(input);
}
