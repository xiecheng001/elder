#pragma once

/**
 * @file net_transport.h
 * @brief 统一网络传输接口（SubTask 7.12，E-08/E-22）。
 * @rule E-08 业务层只依赖 connect/publish/close，不区分 Wi-Fi 与 4G 的细节
 * @rule E-22 MQTT QoS1 短连接，发布成功后立即关闭，不等下行
 */

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "domain/error_codes.h"

/** 传输类型由 NVS 配置 netTransport 选择（局域网/HIL 用 WIFI，量产用 MODEM_4G） */
typedef enum {
    NET_TRANSPORT_WIFI = 0,
    NET_TRANSPORT_MODEM_4G = 1,
} net_transport_kind_t;

/** 传输参数（凭据来自 NVS，禁止硬编码） */
typedef struct {
    net_transport_kind_t kind;
    char wifi_ssid[33];
    char wifi_password[65];
    char apn[33];
    char mqtt_host[65];
    uint16_t mqtt_port;
    char device_id[33];
    /** 完整 broker uri（mqtt:// 或 mqtts://）；为空时由 mqtt_host/mqtt_port 拼接 */
    char mqtt_uri[128];
    /** MQTT 用户名/密码（可为空 = 匿名 broker）；禁止写入日志 */
    char mqtt_username[65];
    char mqtt_password[65];
} net_transport_config_t;

/**
 * @brief 建立到 MQTT broker 的连接（Wi-Fi 或 4G PSM 数据通道）。
 * @return ERROR_CODE_NONE 成功；ERROR_CODE_NETWORK 失败
 */
error_code_t net_transport_connect(const net_transport_config_t *config);

/**
 * @brief 发布一条 QoS1 消息；返回成功即视为 broker 已接受（PUBACK）。
 * @param topic 主题，v1/devices/{deviceId}/events
 * @param payload UTF-8 JSON（固定 ≤512B）
 * @param payload_len 长度
 */
error_code_t net_transport_publish(const char *topic,
                                   const uint8_t *payload,
                                   size_t payload_len,
                                   uint8_t qos);

/** 关闭连接并释放底层资源（发送后立即调用，不等下行，E-11/E-22） */
void net_transport_close(void);

/** 当前传输类型；未初始化返回 NET_TRANSPORT_WIFI */
net_transport_kind_t net_transport_kind(void);

#ifdef HOST_TEST
/**
 * 主机单测专用桩：真实构建使用 esp-mqtt，不提供以下接口。
 * 用于验证「发布成功」与「发布失败由上层写离线队列」两条路径。
 */
void net_transport_test_reset(void);
void net_transport_test_set_publish_result(error_code_t result);
int net_transport_test_publish_count(void);
const char *net_transport_test_last_topic(void);
#endif
