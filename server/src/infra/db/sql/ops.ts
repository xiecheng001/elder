/**
 * 其余业务表 SQL（绑定、服务方、审计、通知、支付、虚拟号、证据、ASR）。
 * @rule B-13 通知去重键 dedupe_key 唯一，防重复推送
 * @rule B-14 支付按 out_trade_no 幂等
 */

export const SQL_INSERT_BINDING = `
  INSERT INTO elder_child_bindings (id, elder_id, child_id, voice_authorized, elder_name, created_at, updated_at)
  VALUES ($1, $2, $3, $4, $5, $6, $6)
  ON CONFLICT (elder_id, child_id)
  DO UPDATE SET voice_authorized = EXCLUDED.voice_authorized,
                elder_name = COALESCE(EXCLUDED.elder_name, elder_child_bindings.elder_name),
                updated_at = EXCLUDED.updated_at
  RETURNING elder_id AS "elderId", child_id AS "childId", voice_authorized AS "voiceAuthorized",
            elder_name AS "elderName", created_at AS "createdAt", updated_at AS "updatedAt"
`;

export const SQL_FIND_BINDING = `
  SELECT elder_id AS "elderId", child_id AS "childId", voice_authorized AS "voiceAuthorized",
         elder_name AS "elderName", created_at AS "createdAt", updated_at AS "updatedAt"
  FROM elder_child_bindings WHERE elder_id = $1 AND child_id = $2
`;

export const SQL_LIST_BINDINGS_BY_CHILD = `
  SELECT elder_id AS "elderId", child_id AS "childId", voice_authorized AS "voiceAuthorized",
         elder_name AS "elderName", created_at AS "createdAt", updated_at AS "updatedAt"
  FROM elder_child_bindings WHERE child_id = $1 ORDER BY created_at ASC
`;

export const SQL_LIST_BINDINGS_BY_ELDER = `
  SELECT elder_id AS "elderId", child_id AS "childId", voice_authorized AS "voiceAuthorized",
         elder_name AS "elderName", created_at AS "createdAt", updated_at AS "updatedAt"
  FROM elder_child_bindings WHERE elder_id = $1 ORDER BY created_at ASC
`;

export const SQL_HAS_BINDING = `
  SELECT 1 FROM elder_child_bindings WHERE elder_id = $1 LIMIT 1
`;

export const SQL_UPDATE_BINDING_VOICE = `
  UPDATE elder_child_bindings SET voice_authorized = $3, updated_at = $4
  WHERE elder_id = $1 AND child_id = $2
  RETURNING elder_id AS "elderId", child_id AS "childId", voice_authorized AS "voiceAuthorized",
            elder_name AS "elderName", created_at AS "createdAt", updated_at AS "updatedAt"
`;

/** 解绑：子女主动解除与长辈的绑定关系 */
export const SQL_DELETE_BINDING = `
  DELETE FROM elder_child_bindings WHERE elder_id = $1 AND child_id = $2
`;

export const SQL_PROVIDER_BY_ID = `
  SELECT id, name, phone, region, skills, status, online, is_emergency AS "isEmergency", created_at AS "createdAt"
  FROM providers WHERE id = $1
`;

/** 人工派单只展示在线接单人（B-22）。 */
export const SQL_ONLINE_PROVIDERS = `
  SELECT id, name, region, status, online, is_emergency AS "isEmergency", created_at AS "createdAt"
  FROM providers
  WHERE online = TRUE
  ORDER BY created_at ASC
`;

export const SQL_EMERGENCY_PROVIDER = `
  SELECT id, name, phone, region, skills, status, is_emergency AS "isEmergency", created_at AS "createdAt"
  FROM providers
  WHERE is_emergency = TRUE AND status = 'AVAILABLE' AND ($1::text IS NULL OR region = $1)
  ORDER BY created_at ASC
  LIMIT 1
`;

export const SQL_INSERT_AUDIT = `
  INSERT INTO audit_logs (actor_id, actor_role, action, target_type, target_id, details, created_at)
  VALUES ($1, $2, $3, $4, $5, $6, $7)
`;

export const SQL_INSERT_NOTIFICATION = `
  INSERT INTO notification_logs
    (id, order_id, status, channel, dedupe_key, payload, attempts, sent_at, error, created_at)
  VALUES ($1, $2, $3, $4, $5, $6, 1, $7, NULL, $8)
  ON CONFLICT (dedupe_key) DO NOTHING
  RETURNING id
`;

export const SQL_INSERT_REVIEW = `
  INSERT INTO review_queue (id, source, ref_id, category, confidence, status, payload, created_at)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
  ON CONFLICT (source, ref_id) DO NOTHING
  RETURNING id
`;

export const SQL_INSERT_PAYMENT = `
  INSERT INTO payments (id, out_trade_no, order_id, amount, status, result_raw, created_at, updated_at)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $7)
  ON CONFLICT (out_trade_no) DO NOTHING
  RETURNING id
`;

export const SQL_FIND_PAYMENT_BY_OUT_TRADE_NO = `
  SELECT id, out_trade_no AS "outTradeNo", order_id AS "orderId", amount, status,
         result_raw AS "resultRaw", created_at AS "createdAt", updated_at AS "updatedAt"
  FROM payments WHERE out_trade_no = $1
`;

export const SQL_FIND_PAYMENT_BY_ORDER = `
  SELECT id, out_trade_no AS "outTradeNo", order_id AS "orderId", amount, status,
         result_raw AS "resultRaw", created_at AS "createdAt", updated_at AS "updatedAt"
  FROM payments WHERE order_id = $1 ORDER BY created_at DESC LIMIT 1
`;

export const SQL_UPDATE_PAYMENT_STATUS = `
  UPDATE payments SET status = $2, result_raw = $3, updated_at = $4 WHERE out_trade_no = $1
`;

export const SQL_UPSERT_VIRTUAL_NUMBER = `
  INSERT INTO virtual_numbers (id, order_id, elder_id, virtual_no, provider_no, status, bound_at, released_at)
  VALUES ($1, $2, $3, $4, $5, 'BOUND', $6, NULL)
  ON CONFLICT (order_id)
  DO UPDATE SET virtual_no = EXCLUDED.virtual_no, provider_no = EXCLUDED.provider_no,
                status = 'BOUND', bound_at = EXCLUDED.bound_at, released_at = NULL
  RETURNING id, order_id AS "orderId", elder_id AS "elderId", virtual_no AS "virtualNo",
            provider_no AS "providerNo", status, bound_at AS "boundAt", released_at AS "releasedAt"
`;

export const SQL_RELEASE_VIRTUAL_NUMBER = `
  UPDATE virtual_numbers SET status = 'RELEASED', released_at = $2
  WHERE order_id = $1 AND status <> 'RELEASED'
  RETURNING order_id AS "orderId"
`;

export const SQL_FIND_VIRTUAL_NUMBER = `
  SELECT order_id AS "orderId", elder_id AS "elderId", virtual_no AS "virtualNo",
         provider_no AS "providerNo", status, bound_at AS "boundAt", released_at AS "releasedAt"
  FROM virtual_numbers WHERE order_id = $1
`;

export const SQL_INSERT_EVIDENCE = `
  INSERT INTO completion_evidence
    (id, order_id, kind, object_key, size_bytes, content_type, uploaded_by, created_at)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
  ON CONFLICT (order_id, object_key) DO NOTHING
  RETURNING id
`;

export const SQL_LIST_EVIDENCE = `
  SELECT id, order_id AS "orderId", kind, object_key AS "objectKey", size_bytes AS "sizeBytes",
         content_type AS "contentType", uploaded_by AS "uploadedBy", created_at AS "createdAt"
  FROM completion_evidence WHERE order_id = $1 ORDER BY created_at ASC
`;

export const SQL_INSERT_ASR_CALLBACK = `
  INSERT INTO asr_callbacks (asr_id, event_id, payload, created_at)
  VALUES ($1, $2, $3, $4)
  ON CONFLICT (asr_id) DO NOTHING
  RETURNING asr_id
`;

export const SQL_INSERT_DISPATCH_POOL = `
  INSERT INTO dispatch_pool (id, order_id, reason, created_at)
  VALUES ($1, $2, $3, $4)
  ON CONFLICT (order_id) DO NOTHING
  RETURNING id
`;

export const SQL_FIND_DISPATCH_POOL = `
  SELECT id, order_id AS "orderId", reason, created_at AS "createdAt"
  FROM dispatch_pool WHERE order_id = $1
`;

export const SQL_UPSERT_DEVICE_BINDING = `
  INSERT INTO device_bindings (device_id, elder_id, created_at, updated_at)
  VALUES ($1, $2, $3, $3)
  ON CONFLICT (device_id)
  DO UPDATE SET elder_id = EXCLUDED.elder_id, updated_at = EXCLUDED.updated_at
  RETURNING device_id AS "deviceId", elder_id AS "elderId", created_at AS "createdAt",
            updated_at AS "updatedAt"
`;

export const SQL_FIND_DEVICE_BINDING = `
  SELECT device_id AS "deviceId", elder_id AS "elderId", created_at AS "createdAt",
         updated_at AS "updatedAt"
  FROM device_bindings WHERE device_id = $1
`;
