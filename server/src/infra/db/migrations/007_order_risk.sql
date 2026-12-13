-- +migrate Up
-- 到达多源交叉验证（BLE + 基站）风控标记，默认 NORMAL 兼容历史订单
ALTER TABLE orders ADD COLUMN IF NOT EXISTS risk_level TEXT NOT NULL DEFAULT 'NORMAL';
CREATE INDEX IF NOT EXISTS ix_orders_risk ON orders (risk_level);

-- +migrate Down
DROP INDEX IF EXISTS ix_orders_risk;
ALTER TABLE orders DROP COLUMN IF EXISTS risk_level;
