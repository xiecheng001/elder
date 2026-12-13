/**
 * 订单评价表 SQL（手写 SQL，禁止 ORM）。
 * 一单一评：order_id 唯一索引保证同一订单只能评价一次。
 * @rule G-09 时间列为 BIGINT UTC 毫秒
 * @rule B-09 评价写入仅经仓储，SQL 不暴露任意更新入口
 */

export const REVIEW_COLUMNS = `
  id,
  order_id AS "orderId",
  provider_id AS "providerId",
  child_id AS "childId",
  rating,
  tags,
  content,
  created_at AS "createdAt"
`;

export const SQL_FIND_REVIEW_BY_ORDER = `
  SELECT ${REVIEW_COLUMNS} FROM reviews WHERE order_id = $1 LIMIT 1
`;

export const SQL_INSERT_REVIEW = `
  INSERT INTO reviews (id, order_id, provider_id, child_id, rating, tags, content, created_at)
  VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8)
  RETURNING ${REVIEW_COLUMNS}
`;
