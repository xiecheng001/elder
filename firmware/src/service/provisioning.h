#pragma once

/**
 * @file provisioning.h
 * @brief NVS 配网读取与串口 CLI 配置分支（SubTask 7.13，E-12/E-25/G-12）。
 * @rule E-25 设备 ID / 固件版本从 NVS/配置读取，禁止硬编码
 * @rule E-12 仅保存网络配置与状态量
 * @rule G-12 凭据不硬编码、日志不打印完整值
 *
 * 本模块通过注入的 NVS/CLI/reboot 端口工作，主机测试使用内存桩即可验证
 * 「NVS 空配置进入 CLI 分支，写入后可读回」。
 */

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "domain/error_codes.h"
#include "service/net_transport.h"

/** NVS 键名（统一前缀，避免与其他命名空间冲突） */
#define PROVISIONING_KEY_WIFI_SSID "wifi_ssid"
#define PROVISIONING_KEY_WIFI_PASSWORD "wifi_password"
/** 旧固件写入的密码键，升级设备时兼容读取 */
#define PROVISIONING_KEY_WIFI_PASSWORD_LEGACY "wifi_pwd"
#define PROVISIONING_KEY_MODEM_APN "apn"
/** 旧固件写入的 APN 键，升级设备时兼容读取 */
#define PROVISIONING_KEY_MODEM_APN_LEGACY "modem_apn"
/** 备用 APN（联通 3GNET / 电信 CTNET），主用拨号失败后轮换使用 */
#define PROVISIONING_KEY_MODEM_APN_FALLBACK "apn2"
#define PROVISIONING_KEY_MQTT_URI "mqtt_uri"
#define PROVISIONING_KEY_MQTT_HOST "mqtt_host"
#define PROVISIONING_KEY_MQTT_PORT "mqtt_port"
#define PROVISIONING_KEY_MQTT_USERNAME "mqtt_username"
#define PROVISIONING_KEY_MQTT_PASSWORD "mqtt_password"
#define PROVISIONING_KEY_NET_TRANSPORT "net_transport"
#define PROVISIONING_KEY_DEVICE_ID "device_id"
#define PROVISIONING_KEY_FIRMWARE_VERSION "fw_version"
#define PROVISIONING_DEFAULT_MQTT_PORT 1883

/** 运行时网络配置 */
typedef struct {
    net_transport_config_t net;
    char firmware_version[16];
    bool from_cli;
} provisioning_config_t;

/** 注入端口：NVS、串口输入、重启 */
typedef struct {
    /** 返回 0 读到；1 键不存在；<0 读取错误 */
    int (*nvs_get)(void *ctx, const char *key, char *out, size_t cap);
    /** 返回 0 成功 */
    int (*nvs_set)(void *ctx, const char *key, const char *value);
    /** 返回 0 读到一行；1 无输入；<0 错误 */
    int (*cli_read_line)(void *ctx, char *out, size_t cap);
    /** 写入 NVS 后重启生效 */
    void (*reboot)(void *ctx);
    /** 脱敏日志输出（不允许打印密码明文） */
    void (*log)(void *ctx, const char *message);
    void *ctx;
} provisioning_ports_t;

/** 只从 NVS 读取配置；缺少 SSID 或（4G 模式下）APN 时返回 ERROR_CODE_INVALID_PARAM */
error_code_t provisioning_load(const provisioning_ports_t *ports, provisioning_config_t *config);

/**
 * @brief 启动时调用：配置齐全直接返回；缺失则进入串口 CLI，
 *        依次提示输入 SSID 与密码，写 NVS 后调用 reboot。
 * @param out_entered_cli 可选，返回是否走了 CLI 分支
 * @return ERROR_CODE_NONE 完成（含 CLI 已写入将重启）；ERROR_CODE_INVALID_PARAM 输入非法
 */
error_code_t provisioning_ensure_configured(const provisioning_ports_t *ports,
                                            provisioning_config_t *config,
                                            bool *out_entered_cli);

/** 日志脱敏：保留首字符，其余替换为 *，空串返回 "<empty>" */
void provisioning_mask_secret(const char *secret, char *out, size_t cap);
