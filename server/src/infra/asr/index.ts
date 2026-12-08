import type { Logger } from '../logger';

/**
 * ASR 适配器 + Mock 实现。
 * @rule B-07 ASR 回调必须幂等；低置信度入人工复核队列
 */

export interface AsrCallbackPayload {
  asrId: string;
  eventId: string;
  text: string;
  confidence: number;
  category?: string;
  categoryConfidence?: number;
}

export interface AsrSubmitResult {
  asrId: string;
  accepted: boolean;
}

/** 回调结果落库接口：返回 false 表示已处理过（幂等丢弃）。 */
export interface AsrCallbackSink {
  markProcessed(asrId: string, eventId: string, payload: unknown): Promise<boolean>;
}

export interface AsrAdapter {
  submit(eventId: string, audioRef: string): Promise<AsrSubmitResult>;
}

/**
 * Mock ASR：只生成回调 id，不真正转写。
 * TODO: 接入真实 ASR 服务并实现回调验签。
 */
export class MockAsrAdapter implements AsrAdapter {
  private seq = 0;

  async submit(eventId: string, audioRef: string): Promise<AsrSubmitResult> {
    this.seq += 1;
    return { asrId: `mock-asr-${eventId}-${this.seq}`, accepted: true };
  }
}

export interface AsrCallbackResult {
  applied: boolean;
  needsManualReview: boolean;
}

export class AsrCallbackService {
  constructor(
    private readonly sink: AsrCallbackSink,
    private readonly onTranscript: (payload: AsrCallbackPayload) => Promise<void>,
    private readonly onManualReview: (payload: AsrCallbackPayload) => Promise<void>,
    private readonly logger?: Logger,
  ) {}

  /**
   * 处理 ASR 回调，asrId 为幂等键。
   * @rule B-07 幂等键=asrId，重复回调直接返回
   */
  async handleCallback(payload: AsrCallbackPayload): Promise<AsrCallbackResult> {
    const first = await this.sink.markProcessed(payload.asrId, payload.eventId, payload);
    if (!first) {
      this.logger?.info('ASR 回调重复，忽略', { asrId: payload.asrId, eventId: payload.eventId });
      return { applied: false, needsManualReview: false };
    }
    await this.onTranscript(payload);
    // 分类置信度 <0.5 或语音置信度 <0.5 都需进入人工复核
    const confidence = payload.categoryConfidence ?? payload.confidence;
    const needsManualReview = confidence < 0.5;
    if (needsManualReview) {
      await this.onManualReview(payload);
    }
    return { applied: true, needsManualReview };
  }
}
