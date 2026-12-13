-- +migrate Up
-- 订单评价：一单一评，用于接单人服务质量统计
CREATE TABLE IF NOT EXISTS reviews (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL UNIQUE REFERENCES orders(id) ON DELETE CASCADE,
  provider_id TEXT,
  child_id TEXT,
  rating SMALLINT NOT NULL CHECK (rating BETWEEN 1 AND 5),
  tags JSONB NOT NULL DEFAULT '[]'::jsonb,
  content TEXT,
  created_at BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS ix_reviews_provider ON reviews (provider_id, created_at DESC);

-- +migrate Down
DROP TABLE IF EXISTS reviews;
