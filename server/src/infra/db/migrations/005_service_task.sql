-- 服务任务详情：子女下单时填写的具体任务描述（如“陪老人去华西医院心内科复诊”）
ALTER TABLE orders ADD COLUMN IF NOT EXISTS service_task VARCHAR(255);

-- +migrate Down
ALTER TABLE orders DROP COLUMN IF EXISTS service_task;
