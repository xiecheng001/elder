-- 接单人完成服务时填写的情况说明，供子女验收时查看
ALTER TABLE orders ADD COLUMN IF NOT EXISTS completion_note TEXT;

-- +migrate Down
ALTER TABLE orders DROP COLUMN IF EXISTS completion_note;
