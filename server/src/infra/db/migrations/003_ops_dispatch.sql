-- +migrate Up
-- 人工派单 / ASR 人工复核所需字段
-- providers.online：人工派单只允许指派在线接单人（B-22）
-- 超时待接单时间复用 order_events 最近一次 PENDING_ACCEPT 事件，
-- 历史数据缺失事件时回退 orders.updated_at，因此无需新增 status_updated_at。

ALTER TABLE providers ADD COLUMN IF NOT EXISTS online BOOLEAN NOT NULL DEFAULT TRUE;
CREATE INDEX IF NOT EXISTS ix_providers_online ON providers (online);

-- +migrate Down
DROP INDEX IF EXISTS ix_providers_online;
ALTER TABLE providers DROP COLUMN IF EXISTS online;
