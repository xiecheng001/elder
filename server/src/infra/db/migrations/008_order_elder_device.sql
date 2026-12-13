-- +migrate Up
-- 来源手环 deviceId：到达打卡时按该 ID 匹配 BLE 广播，仅在到达窗口对服务方披露
ALTER TABLE orders ADD COLUMN IF NOT EXISTS elder_device_id TEXT;

-- +migrate Down
ALTER TABLE orders DROP COLUMN IF EXISTS elder_device_id;
