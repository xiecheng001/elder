-- +migrate Up
-- 业务调整：老人求助语音默认对子女可见（默认值由 FALSE 改为 TRUE）
-- 绑定关系与订单授权位同步调整；历史数据由绑定/授权操作或 seed 脚本刷新

ALTER TABLE elder_child_bindings ALTER COLUMN voice_authorized SET DEFAULT TRUE;
ALTER TABLE orders ALTER COLUMN elder_authorized_voice SET DEFAULT TRUE;

-- +migrate Down
ALTER TABLE orders ALTER COLUMN elder_authorized_voice SET DEFAULT FALSE;
ALTER TABLE elder_child_bindings ALTER COLUMN voice_authorized SET DEFAULT FALSE;
