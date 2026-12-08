-- +migrate Up
-- 设备-老人映射 + 事件关联订单（避免同一 eventId 重复成单）
ALTER TABLE orders ADD COLUMN IF NOT EXISTS device_event_id TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS ux_orders_device_event_id
  ON orders (device_event_id) WHERE device_event_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS device_bindings (
  device_id TEXT PRIMARY KEY,
  elder_id TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_device_bindings_elder ON device_bindings (elder_id);

-- +migrate Down
DROP TABLE IF EXISTS device_bindings;
DROP INDEX IF EXISTS ux_orders_device_event_id;
ALTER TABLE orders DROP COLUMN IF EXISTS device_event_id;
