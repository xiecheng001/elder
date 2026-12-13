/**
 * @file net_service.h
 * @brief 网络服务：事件发布、音频上传、离线队列与补传的统一门面（服务层）。
 * @rule E-08 业务层不直接发 AT/HTTP，统一走本接口
 * @rule E-12 发送失败落盘 LittleFS，下次心跳以 OFFLINE_BACKFILL 补传
 * @rule E-11 发布完成立即结束，不等待服务端下行
 *
 * 数据通道分工（受当前硬件方案限制）：
 *   - MQTT 事件：4G Air780E AT 短连接（`modem_mqtt_publish`）；
 *   - 音频上传：Wi-Fi + HTTP（OSS 预签名）；
 *   - 两者任一失败即判定本次投递失败，事件入离线队列，音频保留待 BLE 中继或下次补传。
 */

#pragma once

#include <stdbool.h>
#include <stddef.h>

#include "contracts/device_event.h"
#include "domain/error_codes.h"

/** 4G 链路状态（app 状态机日志使用） */
typedef enum {
    NET_MODEM_OFFLINE = 0, /**< 未启动网络任务或配置无效 */
    NET_MODEM_DIALING,     /**< 正在拨号（AT 交互中） */
    NET_MODEM_BACKOFF,     /**< 失败后退避等待，禁止任何 AT */
    NET_MODEM_ONLINE,      /**< PDP 已激活，可发布 MQTT */
} net_modem_state_t;

/**
 * @brief 初始化网络服务：解析 APN（含备用）、挂载离线队列、创建互斥量。
 * @param device_id 设备 ID（NVS 或 MAC 派生）
 * @param firmware_version 固件版本（≤15 字符）
 * @param wifi_online 启动阶段 STA 是否已连接
 */
error_code_t net_service_init(const char *device_id,
                              const char *firmware_version,
                              bool wifi_online);

/**
 * @brief 启动后台网络任务（拨号 + 补传），失败按 5/15/30/60 分钟指数退避。
 * @note 不阻塞调用者；退避窗口内不会发送任何 4G AT 指令。
 */
error_code_t net_service_start(void);

/** 立即尝试把 4G 拉起到 PDP_ACTIVE（受退避窗口约束，窗口内直接返回 NETWORK） */
error_code_t net_service_warmup(void);

/** 当前 4G 链路状态 */
net_modem_state_t net_service_modem_state(void);

/** 距离下次允许拨号的剩余毫秒数（0 表示不在退避或已到期） */
uint32_t net_service_backoff_remaining_ms(void);

/** MQTT（4G）或音频（Wi-Fi）任一可用即视为在线 */
bool net_service_is_online(void);

/** 当前是否 Wi-Fi 在线（决定音频能否走 HTTP 上传） */
bool net_service_wifi_online(void);

/**
 * @brief 投递一次呼叫事件：上传音频（若 Wi-Fi 在线）→ 发布 MQTT 事件。
 *        失败时把事件写入离线队列并返回 ERROR_CODE_NETWORK（音频目录保留）。
 * @param event 待发送事件（audio_ref 由本函数回填）
 * @param chunk_dir 录音分片目录（如 /littlefs/rec/<eventId>），无音频时传 NULL
 */
error_code_t net_service_deliver(device_event_v1_t *event, const char *chunk_dir);

/** 仅入队（离线场景，不尝试网络） */
error_code_t net_service_store_offline(const device_event_v1_t *event);

/**
 * @brief 心跳补传：队首条目改写 type=OFFLINE_BACKFILL 后发布，成功即删除。
 * @return 本次成功补传条数
 */
int net_service_flush_offline(void);

/** 离线队列积压条数 */
size_t net_service_pending_count(void);

/** 当前 deviceId（事件组装使用，初始化前返回空串） */
const char *net_service_device_id(void);
