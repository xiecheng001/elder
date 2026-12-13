#pragma once

/**
 * @file device_mqtt_client.h
 * @brief 设备事件 MQTT 发布封装（SubTask 7.8）。
 * @rule E-22 topic=v1/devices/{deviceId}/events、QoS1、clientId 为 deviceId 前缀
 * @rule E-11 发送完成后立即休眠，不等待任何下行指令
 *
 * @note 文件名刻意区别于 ESP-IDF esp-mqtt 组件的 mqtt_client.h，避免同名 include 冲突。
 */

#include <stddef.h>
#include <stdint.h>

#include "domain/error_codes.h"
#include "service/net_transport.h"

#define MQTT_TOPIC_MAX_BYTES 96u
#define MQTT_CLIENT_ID_MAX_BYTES 24u

typedef struct {
    net_transport_config_t transport;
    char topic[MQTT_TOPIC_MAX_BYTES];
    char client_id[MQTT_CLIENT_ID_MAX_BYTES];
    uint8_t qos;
} mqtt_client_t;

/** 构造 topic 与 clientId（deviceId 前缀 + "-fw"），并保存传输配置 */
error_code_t mqtt_client_init(mqtt_client_t *client, const net_transport_config_t *transport);

/** 当前发布 topic（v1/devices/{deviceId}/events） */
const char *mqtt_client_topic(const mqtt_client_t *client);

/**
 * @brief 短连接发布一条事件：connect -> publish(QoS1) -> close。
 * @note 成功后立即关闭连接并返回，不订阅、不等待服务端下行（E-11）。
 */
error_code_t mqtt_client_publish_event(mqtt_client_t *client,
                                       const uint8_t *json,
                                       size_t json_len);

