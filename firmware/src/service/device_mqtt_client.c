/**
 * @file device_mqtt_client.c
 * @brief MQTT 事件发布实现。
 * @rule E-22 topic 固定 v1/devices/{deviceId}/events，QoS1
 * @rule E-11 发布成功后立即 close，不等下行
 */

#include "service/device_mqtt_client.h"

#include <stdio.h>
#include <string.h>

error_code_t mqtt_client_init(mqtt_client_t *client, const net_transport_config_t *transport)
{
    if (client == NULL || transport == NULL || transport->device_id[0] == '\0') {
        return ERROR_CODE_INVALID_PARAM;
    }
    memset(client, 0, sizeof(*client));
    client->transport = *transport;
    client->qos = 1;
    (void)snprintf(client->topic, sizeof(client->topic), "v1/devices/%s/events",
                   transport->device_id);
    /* MQTT 3.1.1 clientId ≤23 字节：取 deviceId 前 20 字符 + "-fw" */
    (void)snprintf(client->client_id, sizeof(client->client_id), "%.20s-fw",
                   transport->device_id);
    return ERROR_CODE_NONE;
}

const char *mqtt_client_topic(const mqtt_client_t *client)
{
    return (client != NULL) ? client->topic : "";
}

/**
 * @rule E-11 每次事件使用短连接，publish 返回（QoS1 PUBACK）后立即 close，
 *           随后由调用方进入深度睡眠，不订阅命令 topic。
 */
error_code_t mqtt_client_publish_event(mqtt_client_t *client,
                                       const uint8_t *json,
                                       size_t json_len)
{
    error_code_t result;

    if (client == NULL || json == NULL || json_len == 0) {
        return ERROR_CODE_INVALID_PARAM;
    }
    result = net_transport_connect(&client->transport);
    if (result != ERROR_CODE_NONE) {
        net_transport_close();
        return result;
    }
    result = net_transport_publish(client->topic, json, json_len, client->qos);
    net_transport_close();
    return result;
}

