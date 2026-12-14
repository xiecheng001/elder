-- +migrate Up
-- 绑定关系补充长辈姓名，供「我的长辈」列表展示（绑定时由子女填写）

ALTER TABLE elder_child_bindings ADD COLUMN IF NOT EXISTS elder_name TEXT;

-- +migrate Down
ALTER TABLE elder_child_bindings DROP COLUMN IF EXISTS elder_name;
