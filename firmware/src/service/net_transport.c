/**
 * @file net_transport.c
 * @brief Wi-Fi / 4G 统一传输实现。
 * @rule E-08 业务层只调用 connect/publish/close
 * @rule E-22 QoS1 短连接：publish 后立即 close，不等服务端下行
 *
 * 真实构建（非 HOST_TEST）下两条路径都通过 ESP-IDF esp-mqtt 组件发布：
 *   - WIFI     : esp_netif_create_default_wifi_sta() 提供 netif；
 *   - MODEM_4G : modem_4g 完成拨号后复用同一 MQTT 客户端（netif 由 PPP/模组拨号创建）。
 * 主机单测（HOST_TEST）使用下方可注入桩，避免依赖 esp-mqtt 与 FreeRTOS。
 */

#include "service/net_transport.h"

#include <stdio.h>
#include <string.h>

#ifdef HOST_TEST

/* ------------------------------------------------------------------ */
/* 主机单测桩：仅记录调用与可注入结果，不依赖 esp-mqtt / FreeRTOS      */
/* ------------------------------------------------------------------ */

static net_transport_kind_t s_stub_kind = NET_TRANSPORT_WIFI;
static net_transport_config_t s_stub_config;
static int s_stub_publish_count = 0;
static error_code_t s_stub_publish_result = ERROR_CODE_NONE;
static char s_stub_last_topic[96];

void net_transport_test_reset(void)
{
    memset(&s_stub_config, 0, sizeof(s_stub_config));
    s_stub_kind = NET_TRANSPORT_WIFI;
    s_stub_publish_count = 0;
    s_stub_publish_result = ERROR_CODE_NONE;
    s_stub_last_topic[0] = '\0';
}

void net_transport_test_set_publish_result(error_code_t result)
{
    s_stub_publish_result = result;
}

int net_transport_test_publish_count(void)
{
    return s_stub_publish_count;
}

const char *net_transport_test_last_topic(void)
{
    return s_stub_last_topic;
}

error_code_t net_transport_connect(const net_transport_config_t *config)
{
    if (config == NULL ||
        (config->mqtt_host[0] == '\0' && config->mqtt_uri[0] == '\0')) {
        return ERROR_CODE_INVALID_PARAM;
    }
    s_stub_config = *config;
    s_stub_kind = config->kind;
    return ERROR_CODE_NONE;
}

error_code_t net_transport_publish(const char *topic,
                                   const uint8_t *payload,
                                   size_t payload_len,
                                   uint8_t qos)
{
    (void)qos;
    if (topic == NULL || payload == NULL || payload_len == 0) {
        return ERROR_CODE_INVALID_PARAM;
    }
    s_stub_publish_count++;
    (void)snprintf(s_stub_last_topic, sizeof(s_stub_last_topic), "%s", topic);
    return s_stub_publish_result;
}

void net_transport_close(void)
{
    /* 主机桩无底层资源 */
}

net_transport_kind_t net_transport_kind(void)
{
    return s_stub_kind;
}

#else /* !HOST_TEST */

#include "driver/modem_4g.h"
#include "driver/board_gpio.h"
#include "esp_event.h"
#include "esp_log.h"
#include "esp_netif.h"
#include "esp_task_wdt.h"
#include "esp_wifi.h"
#include "freertos/FreeRTOS.h"
#include "freertos/event_groups.h"
/* ESP-IDF esp-mqtt 组件头文件；带组件前缀避免与 comm/mqtt_client.h 同名冲突 */
#include "mqtt_client.h"

static const char *k_tag = "net_transport";

#define WIFI_CONNECTED_BIT BIT0
#define MQTT_CONNECTED_BIT BIT1
#define MQTT_PUBLISHED_BIT BIT2
#define WIFI_CONNECT_TIMEOUT_MS 3000u
#define MQTT_CONNECT_TIMEOUT_MS 10000u
#define MQTT_PUBLISH_TIMEOUT_MS 5000u

static net_transport_kind_t s_kind = NET_TRANSPORT_WIFI;
static net_transport_config_t s_config;
static EventGroupHandle_t s_events = NULL;
static esp_netif_t *s_netif = NULL;
static esp_mqtt_client_handle_t s_mqtt = NULL;
static bool s_wifi_initialized = false;
static bool s_wifi_connected = false;
static int s_pending_msg_id = -1;
static modem_4g_t s_modem;
static bool s_modem_ready = false;

/**
 * @brief 等待事件组，同时每 1s 喂一次任务看门狗。
 *
 * 为什么必须切片：Wi-Fi 关联最长等待 15s，而 TWDT 超时为 10s。直接调用
 * xEventGroupWaitBits(15s) 会让 main 任务在整个等待期间不喂狗，真机上已复现
 * "task_wdt: main (CPU 0) did not reset the watchdog" 并复位。
 */
static EventBits_t wait_bits_feed_wdt(EventBits_t mask, uint32_t timeout_ms)
{
    uint32_t waited = 0;
    EventBits_t bits = 0;

    while (waited < timeout_ms) {
        bits = xEventGroupWaitBits(s_events, mask, pdFALSE, pdTRUE, pdMS_TO_TICKS(1000));
        if ((bits & mask) == mask) {
            return bits;
        }
        (void)esp_task_wdt_reset();
        waited += 1000u;
    }
    return bits;
}

static void wifi_event_handler(void *arg, esp_event_base_t base, int32_t id, void *data)
{
    (void)arg;
    (void)data;
    if (base == WIFI_EVENT && id == WIFI_EVENT_STA_START) {
        (void)esp_wifi_connect();
    } else if (base == WIFI_EVENT && id == WIFI_EVENT_STA_DISCONNECTED) {
        s_wifi_connected = false;
        if (s_events != NULL) {
            xEventGroupClearBits(s_events, WIFI_CONNECTED_BIT);
        }
    } else if (base == IP_EVENT && id == IP_EVENT_STA_GOT_IP) {
        s_wifi_connected = true;
        if (s_events != NULL) {
            xEventGroupSetBits(s_events, WIFI_CONNECTED_BIT);
        }
    }
}

static void mqtt_event_handler(void *arg, esp_event_base_t base, int32_t id, void *data)
{
    esp_mqtt_event_handle_t event = (esp_mqtt_event_handle_t)data;

    (void)arg;
    (void)base;
    if (s_events == NULL) {
        return;
    }
    switch ((esp_mqtt_event_id_t)id) {
    case MQTT_EVENT_CONNECTED:
        xEventGroupSetBits(s_events, MQTT_CONNECTED_BIT);
        break;
    case MQTT_EVENT_PUBLISHED:
        /* 只认本次 publish 的 msg_id；-1 表示 publish 尚未返回 msg_id（PUBACK 抢先到达） */
        if (event != NULL && (s_pending_msg_id < 0 || event->msg_id == s_pending_msg_id)) {
            xEventGroupSetBits(s_events, MQTT_PUBLISHED_BIT);
        }
        break;
    case MQTT_EVENT_DISCONNECTED:
    case MQTT_EVENT_ERROR:
        xEventGroupClearBits(s_events, MQTT_CONNECTED_BIT);
        break;
    default:
        break;
    }
}

static error_code_t ensure_event_group(void)
{
    if (s_events == NULL) {
        s_events = xEventGroupCreate();
        if (s_events == NULL) {
            return ERROR_CODE_INTERNAL;
        }
    }
    return ERROR_CODE_NONE;
}

static error_code_t wifi_start_once(void)
{
    wifi_init_config_t init_cfg = WIFI_INIT_CONFIG_DEFAULT();
    wifi_config_t wifi_cfg;
    esp_err_t err;

    if (s_wifi_initialized) {
        return ERROR_CODE_NONE;
    }
    if (esp_netif_init() != ESP_OK) {
        return ERROR_CODE_NETWORK;
    }
    /* 已创建时返回 ESP_ERR_INVALID_STATE，直接复用既有事件循环 */
    (void)esp_event_loop_create_default();
    if (s_netif == NULL) {
        s_netif = esp_netif_create_default_wifi_sta();
    }
    err = esp_wifi_init(&init_cfg);
    if (err != ESP_OK && err != ESP_ERR_INVALID_STATE) {
        return ERROR_CODE_NETWORK;
    }
    (void)esp_event_handler_instance_register(WIFI_EVENT, ESP_EVENT_ANY_ID, wifi_event_handler,
                                              NULL, NULL);
    (void)esp_event_handler_instance_register(IP_EVENT, IP_EVENT_STA_GOT_IP, wifi_event_handler,
                                              NULL, NULL);

    memset(&wifi_cfg, 0, sizeof(wifi_cfg));
    /* 定长字段拷贝：避免 snprintf("%s") 触发 format-truncation 告警升级为错误 */
    (void)strncpy((char *)wifi_cfg.sta.ssid, s_config.wifi_ssid,
                  sizeof(wifi_cfg.sta.ssid) - 1);
    (void)strncpy((char *)wifi_cfg.sta.password, s_config.wifi_password,
                  sizeof(wifi_cfg.sta.password) - 1);
    (void)esp_wifi_set_mode(WIFI_MODE_STA);
    (void)esp_wifi_set_config(WIFI_IF_STA, &wifi_cfg);
    s_wifi_initialized = true;
    return ERROR_CODE_NONE;
}

/**
 * @rule E-22 两条传输路径共用同一 esp-mqtt 客户端创建逻辑：
 *            broker uri / 账号 / clientId / keepalive / transport 全部来自 NVS 配置。
 */
static error_code_t mqtt_connect(const net_transport_config_t *config)
{
    EventBits_t bits;
    esp_mqtt_client_config_t mqtt_cfg;
    char uri[128];
    char client_id[24];
    const char *scheme;
    bool tls;

    if (s_mqtt != NULL && (xEventGroupGetBits(s_events) & MQTT_CONNECTED_BIT) != 0) {
        return ERROR_CODE_NONE;
    }

    if (config->mqtt_uri[0] != '\0') {
        (void)snprintf(uri, sizeof(uri), "%s", config->mqtt_uri);
        tls = (strncmp(config->mqtt_uri, "mqtts://", 8) == 0) ||
              (strncmp(config->mqtt_uri, "wss://", 6) == 0);
    } else {
        tls = (config->mqtt_port == 8883);
        scheme = tls ? "mqtts" : "mqtt";
        (void)snprintf(uri, sizeof(uri), "%s://%s:%u", scheme, config->mqtt_host,
                       (unsigned)config->mqtt_port);
    }

    /* MQTT 3.1.1 clientId 上限 23 字节，使用 deviceId 前缀 + "-fw" */
    (void)snprintf(client_id, sizeof(client_id), "%.20s-fw", config->device_id);
    memset(&mqtt_cfg, 0, sizeof(mqtt_cfg));
    mqtt_cfg.broker.address.uri = uri;
    /* esp-mqtt 1.x：transport 位于 broker.address 下；uri 优先，用于明确 TCP/TLS */
    mqtt_cfg.broker.address.transport = tls ? MQTT_TRANSPORT_OVER_SSL : MQTT_TRANSPORT_OVER_TCP;
    mqtt_cfg.credentials.client_id = client_id;
    if (config->mqtt_username[0] != '\0') {
        mqtt_cfg.credentials.username = config->mqtt_username;
    }
    if (config->mqtt_password[0] != '\0') {
        mqtt_cfg.credentials.authentication.password = config->mqtt_password;
    }
    mqtt_cfg.session.keepalive = 15;
    /* esp-mqtt 1.x：短连接由业务层 connect/close 控制，禁用客户端自动重连 */
    mqtt_cfg.network.disable_auto_reconnect = true;
    mqtt_cfg.network.timeout_ms = 5000;

    s_mqtt = esp_mqtt_client_init(&mqtt_cfg);
    if (s_mqtt == NULL) {
        return ERROR_CODE_NETWORK;
    }
    (void)esp_mqtt_client_register_event(s_mqtt, ESP_EVENT_ANY_ID, mqtt_event_handler, NULL);
    xEventGroupClearBits(s_events, MQTT_CONNECTED_BIT | MQTT_PUBLISHED_BIT);
    if (esp_mqtt_client_start(s_mqtt) != ESP_OK) {
        (void)esp_mqtt_client_destroy(s_mqtt);
        s_mqtt = NULL;
        return ERROR_CODE_NETWORK;
    }
    bits = wait_bits_feed_wdt(MQTT_CONNECTED_BIT, MQTT_CONNECT_TIMEOUT_MS);
    return ((bits & MQTT_CONNECTED_BIT) != 0) ? ERROR_CODE_NONE : ERROR_CODE_NETWORK;
}

static error_code_t wifi_connect(void)
{
    EventBits_t bits;
    esp_err_t err;
    error_code_t result;

    result = wifi_start_once();
    if (result != ERROR_CODE_NONE) {
        return result;
    }
    err = esp_wifi_start();
    if (err != ESP_OK && err != ESP_ERR_INVALID_STATE) {
        return ERROR_CODE_NETWORK;
    }
    if (!s_wifi_connected) {
        (void)esp_wifi_connect();
    }
    bits = wait_bits_feed_wdt(WIFI_CONNECTED_BIT, WIFI_CONNECT_TIMEOUT_MS);
    if ((bits & WIFI_CONNECTED_BIT) == 0) {
        /* 3s 内未拿到 IP：立即断开并停 WiFi，快速失败，绝不阻塞主循环 */
        ESP_LOGW(k_tag, "wifi connect timeout %ums, stop wifi", (unsigned)WIFI_CONNECT_TIMEOUT_MS);
        (void)esp_wifi_disconnect();
        (void)esp_wifi_stop();
        s_wifi_connected = false;
        return ERROR_CODE_NETWORK;
    }
    return mqtt_connect(&s_config);
}

/**
 * @rule E-08 4G 路径复用同一 MQTT 客户端，底层 netif 由 modem_4g 拨号提供。
 * TODO: 接入真实 4G 模组/OSS —— 真实实现需在 modem_4g 内用 esp_netif_new(
 *       ESP_NETIF_INHERENT_DEFAULT_PPP()) 创建 PPP netif 并完成 AT 拨号。
 */
static void modem_bind_netif(void)
{
    esp_netif_t *ppp = esp_netif_get_handle_from_ifkey("PPP");

    if (ppp != NULL) {
        (void)esp_netif_set_default_netif(ppp);
    } else {
        ESP_LOGW(k_tag, "PPP netif 尚未创建，MQTT 将在默认 netif 上尝试连接");
    }
}

static error_code_t modem_connect(const net_transport_config_t *config)
{
    modem_4g_config_t modem_cfg;
    modem_4g_hooks_t hooks;
    error_code_t result;

    if (!s_modem_ready) {
        memset(&modem_cfg, 0, sizeof(modem_cfg));
        memset(&hooks, 0, sizeof(hooks));
        (void)snprintf(modem_cfg.apn, sizeof(modem_cfg.apn), "%s", config->apn);
        modem_cfg.pdp_context_id = 1;
        /* Air780E 硬件引脚/波特率来自板级配置（board_gpio.h），业务层不硬编码 */
#if BOARD_MODEM_PWR_KEY_GPIO >= 0
        modem_cfg.power_key_gpio = (uint8_t)BOARD_MODEM_PWR_KEY_GPIO;
#endif
        modem_cfg.uart_tx_gpio = (int32_t)BOARD_MODEM_UART_TX_GPIO;
        modem_cfg.uart_rx_gpio = (int32_t)BOARD_MODEM_UART_RX_GPIO;
        modem_cfg.baud_rate = BOARD_MODEM_BAUD_RATE;
        result = modem_4g_init(&s_modem, &modem_cfg, &hooks);
        if (result != ERROR_CODE_NONE) {
            return result;
        }
        if (modem_4g_power_on(&s_modem) != ERROR_CODE_NONE ||
            modem_4g_dial(&s_modem) != ERROR_CODE_NONE ||
            modem_4g_enter_psm(&s_modem) != ERROR_CODE_NONE) {
            return ERROR_CODE_NETWORK;
        }
        s_modem_ready = true;
    }
    modem_bind_netif();
    return mqtt_connect(config);
}

error_code_t net_transport_connect(const net_transport_config_t *config)
{
    error_code_t result;

    if (config == NULL ||
        (config->mqtt_host[0] == '\0' && config->mqtt_uri[0] == '\0')) {
        return ERROR_CODE_INVALID_PARAM;
    }
    result = ensure_event_group();
    if (result != ERROR_CODE_NONE) {
        return result;
    }
    s_config = *config;
    s_kind = config->kind;
    if (s_kind == NET_TRANSPORT_MODEM_4G) {
        return modem_connect(config);
    }
    return wifi_connect();
}

error_code_t net_transport_publish(const char *topic,
                                   const uint8_t *payload,
                                   size_t payload_len,
                                   uint8_t qos)
{
    EventBits_t bits;
    int msg_id;

    if (topic == NULL || payload == NULL || payload_len == 0) {
        return ERROR_CODE_INVALID_PARAM;
    }
    if (s_mqtt == NULL) {
        return ERROR_CODE_NETWORK;
    }
    xEventGroupClearBits(s_events, MQTT_PUBLISHED_BIT);
    s_pending_msg_id = -1;
    msg_id = esp_mqtt_client_publish(s_mqtt, topic, (const char *)payload, (int)payload_len,
                                     (int)qos, 0);
    if (msg_id < 0) {
        return ERROR_CODE_NETWORK;
    }
    s_pending_msg_id = msg_id;
    if (qos > 0) {
        /* QoS1 需要 PUBACK；只等传输层确认，不等任何业务下行（E-11/E-22） */
        bits = wait_bits_feed_wdt(MQTT_PUBLISHED_BIT, MQTT_PUBLISH_TIMEOUT_MS);
        if ((bits & MQTT_PUBLISHED_BIT) == 0) {
            return ERROR_CODE_NETWORK;
        }
    }
    return ERROR_CODE_NONE;
}

void net_transport_close(void)
{
    if (s_mqtt != NULL) {
        (void)esp_mqtt_client_stop(s_mqtt);
        (void)esp_mqtt_client_destroy(s_mqtt);
        s_mqtt = NULL;
        s_pending_msg_id = -1;
    }
    if (s_kind == NET_TRANSPORT_WIFI && s_wifi_connected) {
        (void)esp_wifi_disconnect();
        (void)esp_wifi_stop();
        s_wifi_connected = false;
    }
    if (s_kind == NET_TRANSPORT_MODEM_4G) {
        /* 4G 模组进入 PSM 后保持注册，不在这里断电（下次触发直接复用） */
    }
}

net_transport_kind_t net_transport_kind(void)
{
    return s_kind;
}

#endif /* HOST_TEST */
