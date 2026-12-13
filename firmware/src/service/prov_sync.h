#pragma once

/**
 * @file prov_sync.h
 * @brief 配网完成同步：BLE/AP 回调置位，主任务阻塞等待后统一重启。
 * @rule E-12 凭据只写 NVS，收到配置后由 app_main 统一重启
 *
 * 使用方式：
 *   BLE/AP 回调保存 NVS 成功后调用 prov_sync_signal_configured()；
 *   app_main 在进入配网后调用 prov_sync_wait_configured(0) 永久阻塞，
 *   收到信号再延时 1s 重启，期间 BLE 广播 / AP 热点保持开启。
 */

#include <stdbool.h>
#include <stdint.h>

/** 配网完成事件位 */
#define PROV_SYNC_CONFIGURED_BIT (1u << 0)

/** 懒创建事件组（重复调用安全）；返回 false 表示内存不足 */
bool prov_sync_init(void);

/** 保存 NVS 成功后置位，唤醒等待中的主任务 */
void prov_sync_signal_configured(void);

/**
 * @brief 等待配网完成事件位。
 * @param timeout_ms 0 表示永久阻塞（portMAX_DELAY）
 * @return true 已收到配置；false 超时或事件组不可用
 */
bool prov_sync_wait_configured(uint32_t timeout_ms);
