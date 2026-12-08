-- +migrate Up
-- 老年人一键呼叫与本地履约平台初始表结构
-- 时间列统一 BIGINT（UTC epoch 毫秒，G-09）

CREATE TABLE IF NOT EXISTS device_event (
  event_id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL,
  firmware_version TEXT NOT NULL,
  timestamp_ms BIGINT NOT NULL,
  type TEXT NOT NULL,
  audio_ref TEXT,
  audio_manifest TEXT,
  nfc_state TEXT NOT NULL,
  battery_mv INTEGER NOT NULL,
  error_code INTEGER NOT NULL,
  payload JSONB NOT NULL,
  received_at BIGINT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_device_event_event_id ON device_event (event_id);
CREATE INDEX IF NOT EXISTS ix_device_event_timestamp ON device_event (timestamp_ms);

CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  elder_id TEXT NOT NULL,
  child_id TEXT,
  provider_id TEXT,
  status TEXT NOT NULL,
  category TEXT NOT NULL,
  category_confidence NUMERIC(5,4) NOT NULL DEFAULT 0,
  price_ref NUMERIC(10,2) NOT NULL,
  price_final NUMERIC(10,2) NOT NULL,
  price_reason TEXT,
  paid_by TEXT NOT NULL,
  elder_authorized_voice BOOLEAN NOT NULL DEFAULT FALSE,
  notified_elder BOOLEAN NOT NULL DEFAULT FALSE,
  notified_at BIGINT,
  notified_by TEXT,
  completion_type TEXT,
  completion_evidence JSONB,
  schedule_type TEXT NOT NULL DEFAULT 'IMMEDIATE',
  scheduled_start_time BIGINT,
  scheduled_end_time BIGINT,
  schedule_status TEXT NOT NULL DEFAULT 'PENDING_ACCEPT',
  reminder_sent BOOLEAN NOT NULL DEFAULT FALSE,
  reminder_sent_24h BOOLEAN NOT NULL DEFAULT FALSE,
  reminder_sent_2h BOOLEAN NOT NULL DEFAULT FALSE,
  appointment_fee NUMERIC(10,2) NOT NULL DEFAULT 0,
  estimated_minutes INTEGER NOT NULL DEFAULT 30,
  actual_minutes INTEGER,
  difficulty NUMERIC(5,2) NOT NULL DEFAULT 1,
  distance_km NUMERIC(6,2) NOT NULL DEFAULT 0,
  address_full TEXT,
  address_region TEXT,
  audio_ref TEXT,
  asr_text TEXT,
  child_note TEXT,
  display_name TEXT,
  is_paid BOOLEAN NOT NULL DEFAULT FALSE,
  version INTEGER NOT NULL DEFAULT 1,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  accepted_at BIGINT,
  departed_at BIGINT,
  arrived_at BIGINT,
  started_at BIGINT,
  finished_at BIGINT,
  completed_at BIGINT,
  cancelled_at BIGINT,
  settlement_frozen BOOLEAN NOT NULL DEFAULT FALSE,
  dispute_deadline_at BIGINT
);
CREATE INDEX IF NOT EXISTS ix_orders_elder ON orders (elder_id);
CREATE INDEX IF NOT EXISTS ix_orders_child ON orders (child_id);
CREATE INDEX IF NOT EXISTS ix_orders_provider ON orders (provider_id);
CREATE INDEX IF NOT EXISTS ix_orders_status ON orders (status);
CREATE INDEX IF NOT EXISTS ix_orders_schedule ON orders (schedule_type, schedule_status, scheduled_start_time);

CREATE TABLE IF NOT EXISTS order_events (
  id BIGSERIAL PRIMARY KEY,
  order_id TEXT NOT NULL,
  status TEXT NOT NULL,
  actor TEXT NOT NULL,
  reason TEXT,
  created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_order_events_order ON order_events (order_id);

CREATE TABLE IF NOT EXISTS audit_logs (
  id BIGSERIAL PRIMARY KEY,
  actor_id TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  action TEXT NOT NULL,
  target_type TEXT,
  target_id TEXT,
  details JSONB,
  created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_audit_logs_created ON audit_logs (created_at);

CREATE TABLE IF NOT EXISTS elder_child_bindings (
  id TEXT PRIMARY KEY,
  elder_id TEXT NOT NULL,
  child_id TEXT NOT NULL,
  voice_authorized BOOLEAN NOT NULL DEFAULT FALSE,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  UNIQUE (elder_id, child_id)
);

CREATE TABLE IF NOT EXISTS providers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  phone TEXT,
  region TEXT NOT NULL,
  skills JSONB NOT NULL DEFAULT '[]'::jsonb,
  status TEXT NOT NULL DEFAULT 'AVAILABLE',
  is_emergency BOOLEAN NOT NULL DEFAULT FALSE,
  created_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS dispatch_pool (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL UNIQUE,
  reason TEXT NOT NULL,
  created_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS completion_evidence (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  object_key TEXT NOT NULL,
  size_bytes BIGINT NOT NULL,
  content_type TEXT,
  uploaded_by TEXT,
  created_at BIGINT NOT NULL,
  UNIQUE (order_id, object_key)
);
CREATE INDEX IF NOT EXISTS ix_completion_evidence_order ON completion_evidence (order_id);

CREATE TABLE IF NOT EXISTS payments (
  id TEXT PRIMARY KEY,
  out_trade_no TEXT NOT NULL UNIQUE,
  order_id TEXT NOT NULL,
  amount NUMERIC(10,2) NOT NULL,
  status TEXT NOT NULL,
  result_raw JSONB,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_payments_order ON payments (order_id);

CREATE TABLE IF NOT EXISTS virtual_numbers (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL UNIQUE,
  elder_id TEXT NOT NULL,
  virtual_no TEXT NOT NULL,
  provider_no TEXT,
  status TEXT NOT NULL,
  bound_at BIGINT NOT NULL,
  released_at BIGINT
);

CREATE TABLE IF NOT EXISTS notification_logs (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL,
  status TEXT NOT NULL,
  channel TEXT NOT NULL,
  dedupe_key TEXT NOT NULL UNIQUE,
  payload JSONB,
  attempts INTEGER NOT NULL DEFAULT 0,
  sent_at BIGINT,
  error TEXT,
  created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_notification_logs_order ON notification_logs (order_id);

CREATE TABLE IF NOT EXISTS review_queue (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  ref_id TEXT NOT NULL,
  category TEXT,
  confidence NUMERIC(5,4),
  status TEXT NOT NULL,
  payload JSONB,
  created_at BIGINT NOT NULL,
  UNIQUE (source, ref_id)
);

CREATE TABLE IF NOT EXISTS asr_callbacks (
  asr_id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL,
  payload JSONB NOT NULL,
  created_at BIGINT NOT NULL
);

-- +migrate Down
DROP TABLE IF EXISTS asr_callbacks;
DROP TABLE IF EXISTS review_queue;
DROP TABLE IF EXISTS notification_logs;
DROP TABLE IF EXISTS virtual_numbers;
DROP TABLE IF EXISTS payments;
DROP TABLE IF EXISTS completion_evidence;
DROP TABLE IF EXISTS dispatch_pool;
DROP TABLE IF EXISTS providers;
DROP TABLE IF EXISTS elder_child_bindings;
DROP TABLE IF EXISTS audit_logs;
DROP TABLE IF EXISTS order_events;
DROP TABLE IF EXISTS orders;
DROP TABLE IF EXISTS device_event;
