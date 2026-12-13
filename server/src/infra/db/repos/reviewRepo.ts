/**
 * 订单评价仓储：读写 reviews 表。
 * @rule G-09 时间列为 BIGINT UTC 毫秒
 * @rule B-09 评价写入仅经本仓储，接口层不直接拼 SQL
 */
import type { Pool } from 'pg';
import type { ReviewRecord, ReviewStore } from '../../../domain/ports';
import {
  SQL_FIND_REVIEW_BY_ORDER,
  SQL_INSERT_REVIEW,
} from '../sql/reviews';

type Row = Record<string, unknown>;

function stringArray(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === 'string');
  }
  if (typeof value === 'string' && value.length > 0) {
    try {
      const parsed: unknown = JSON.parse(value);
      if (Array.isArray(parsed)) {
        return parsed.filter((item): item is string => typeof item === 'string');
      }
    } catch {
      return [];
    }
  }
  return [];
}

function mapReview(row: Row): ReviewRecord {
  return {
    id: String(row.id),
    orderId: String(row.orderId),
    providerId: typeof row.providerId === 'string' ? row.providerId : null,
    childId: typeof row.childId === 'string' ? row.childId : null,
    rating: Number(row.rating),
    tags: stringArray(row.tags),
    content: typeof row.content === 'string' ? row.content : null,
    createdAt: Number(row.createdAt),
  };
}

/** 评价仓储：一单一评，写入后返回记录。 */
export class PgReviewRepository implements ReviewStore {
  constructor(private readonly pool: Pool) {}

  async findByOrderId(orderId: string): Promise<ReviewRecord | null> {
    const result = await this.pool.query<Row>(SQL_FIND_REVIEW_BY_ORDER, [orderId]);
    const row = result.rows[0];
    return row ? mapReview(row) : null;
  }

  async insert(review: ReviewRecord): Promise<ReviewRecord> {
    const result = await this.pool.query<Row>(SQL_INSERT_REVIEW, [
      review.id,
      review.orderId,
      review.providerId,
      review.childId,
      review.rating,
      JSON.stringify(review.tags),
      review.content,
      review.createdAt,
    ]);
    return mapReview(result.rows[0] as Row);
  }
}
