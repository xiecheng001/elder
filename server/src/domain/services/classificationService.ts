import type { OrderCategory } from '../../contracts';
import { routeClassification, type ClassificationResult } from '../classification';
import type { ClassificationSink } from '../ports';

/**
 * 意图分类服务：按置信度分流并落库（分类结果 + 人工复核队列）。
 * @rule G-27 0.75/0.5 阈值
 * @rule B-17 分类与人工修正均落库
 */
export class IntentClassificationService {
  constructor(private readonly sink: ClassificationSink) {}

  async classify(
    eventId: string,
    input: { category: OrderCategory; confidence: number; text?: string },
  ): Promise<ClassificationResult> {
    const result = routeClassification(input.confidence);
    await this.sink.saveClassification(eventId, input.category, input.confidence, result.route);
    if (result.needsManualReview) {
      // Rule G-27: <0.5 入人工复核队列，不自动成单
      await this.sink.enqueueReview({
        source: 'CLASSIFICATION',
        refId: eventId,
        category: input.category,
        confidence: input.confidence,
        payload: { text: input.text ?? null, route: result.route },
      });
    }
    return result;
  }
}
