/**
 * @file wifi_setup.h
 * @brief 无屏设备 Wi-Fi 入网：STA 优先 + AP Captive Portal 兜底（Task 1~3）。
 * @rule G-12 凭据只存 NVS，日志不打印密码
 * @rule E-25 deviceId 从 NVS/MAC 派生，不硬编码
 *
 * 典型调用（app_main）：
 *   1) wifi_setup_connect_sta()   有凭据则连 STA（15s 超时）；
 *   2) 失败/无凭据 -> wifi_setup_start_portal(device_id) 或 BLE 配网；
 *   3) 配网页面 POST /configure 保存 NVS 后 1s 重启，重启后走第 1 步。
 */

#pragma once

#include <stdbool.h>
#include <stddef.h>

typedef enum {
    WIFI_SETUP_CONNECTED = 0, /**< STA 已连接，可进入业务主循环 */
    WIFI_SETUP_PORTAL = 1,    /**< 已启动 AP + DNS + HTTP 配网页面，等待手机提交 */
    WIFI_SETUP_ERROR = 2,     /**< 初始化失败 */
} wifi_setup_result_t;

/** NVS 中是否已有 wifi_ssid 与 wifi_password */
bool wifi_setup_has_credentials(void);

/**
 * @brief 读取 NVS 凭据并尝试 STA 连接（最长 15s）。
 * @return true 拿到 IP；false 无凭据 / 连接超时 / 初始化失败
 */
bool wifi_setup_connect_sta(void);

/**
 * @brief 启动 AP 热点 + DNS 劫持 + HTTP 配网页面。
 *        SSID = "ElderCall-" + deviceId 后 4 位，开放网络，网关 192.168.4.1。
 * @param device_id 设备 ID（取后 4 位拼 SSID）
 */
wifi_setup_result_t wifi_setup_start_portal(const char *device_id);

/**
 * @brief 保存 Wi-Fi 凭据到 NVS(netcfg)，供重启后 STA 连接。
 * @return true 写入成功
 */
bool wifi_setup_save_credentials(const char *ssid, const char *password);

/**
 * @brief 1 秒后重启设备（让新配置生效；HTTP/BLE 配网共用）。
 */
void wifi_setup_schedule_restart(void);

/**
 * @brief 从扁平 JSON 中提取字符串字段（不引入 cJSON 依赖）。
 * @return true 取到非空值
 */
bool wifi_setup_json_string(const char *json, const char *field, char *out, size_t cap);

/**
 * @brief 开机入网一站式入口：STA 优先，失败降级 AP 配网。
 * @param device_id 用于生成 SSID 后缀（ElderCall-XXXX）
 */
wifi_setup_result_t wifi_setup_boot(const char *device_id);
