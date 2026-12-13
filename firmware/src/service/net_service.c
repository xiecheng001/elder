/**
 * @file net_service.c
 * @brief 网络服务实现（4G MQTT + Wi-Fi OSS 上传 + LittleFS 离线队列 + 指数退避）。
 * @rule E-12 失败事件落盘，下次以 OFFLINE_BACKFILL 补传
 * @rule E-22 topic = v1/devices/{deviceId}/events
 *
 * 4G 重试策略（彻底禁止死循环拨号）：
 *   - 拨号只在独立的 net_worker 任务中执行，不阻塞 app 状态机与按键；
 *   - 失败即标记 NET_MODEM_OFFLINE，并按指数退避安排下一次尝试：
 *     第 1 次 5 分钟、第 2 次 15 分钟、第 3 次 30 分钟、之后固定 60 分钟；
 *   - 退避窗口内 net_service_warmup() 直接返回，绝不发送任何 4G AT 指令；
 *   - 每次尝试使用一个 APN，失败后轮换到 NVS 备用 APN（缺省 3GNET/CTNET）。
 */

#include "service/net_service.h"

#include <stdio.h>
#include <string.h>

#include "driver/modem_4g.h"
#include "domain/event_serializer.h"
#include "domain/offline_queue.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
#include "nvs.h"
#include "service/offline_queue_littlefs.h"
#include "service/oss_client.h"
#include "service/provisioning.h"

#define NET_QUEUE_DIR "/littlefs/q"
#define NET_TOPIC_MAX_BYTES 96u
#define NET_DEFAULT_APN "CMNET"
#define NET_APN_MAX 4u
#define NET_APN_LEN 33u
#define NET_WORKER_STACK 8192u
#define NET_WORKER_PRIORITY 4
/** 网络任务轮询周期：退避窗口内只做一次无 AT 的判断 */
#define NET_WORKER_IDLE_MS 60000u
/** 指数退避：5 -> 15 -> 30 -> 60 分钟（封顶） */
#define NET_BACKOFF_FIRST_MS (5u * 60u * 1000u)
#define NET_BACKOFF_SECOND_MS (15u * 60u * 1000u)
#define NET_BACKOFF_THIRD_MS (30u * 60u * 1000u)
#define NET_BACKOFF_MAX_MS (60u * 60u * 1000u)

static const char *k_tag = "net_service";

static struct {
    char device_id[33];
    char firmware_version[16];
    char topic[NET_TOPIC_MAX_BYTES];
    offline_queue_t queue;
    bool queue_ready;
    bool wifi_online;
    bool modem_inited;
    bool modem_online;
    bool worker_started;
    modem_4g_t modem;
    char apn_list[NET_APN_MAX][NET_APN_LEN];
    size_t apn_count;
    size_t apn_index;
    uint8_t backoff_step;
    uint32_t backoff_ms;
    int64_t next_attempt_ms;
    SemaphoreHandle_t modem_lock;
    char json[DEVICE_EVENT_JSON_MAX_BYTES + 1];
} s_net;

static int64_t net_now_ms(void)
{
    return (int64_t)(esp_timer_get_time() / 1000);
}

/** 追加 APN（去重，忽略空串） */
static void apn_add(const char *apn)
{
    size_t i;

    if (apn == NULL || apn[0] == '\0' || s_net.apn_count >= NET_APN_MAX) {
        return;
    }
    for (i = 0; i < s_net.apn_count; i++) {
        if (strcmp(s_net.apn_list[i], apn) == 0) {
            return;
        }
    }
    (void)snprintf(s_net.apn_list[s_net.apn_count], NET_APN_LEN, "%s", apn);
    s_net.apn_count++;
}

/**
 * @brief 读取主用/备用 APN。
 * 主用：NVS netcfg/apn（兼容旧键 modem_apn），缺省 CMNET。
 * 备用：NVS netcfg/apn2；未配置时依次兜底 3GNET / CTNET（联通/电信）。
 */
static void load_apns(void)
{
    char primary[NET_APN_LEN] = {0};
    char fallback[NET_APN_LEN] = {0};
    nvs_handle_t handle;

    s_net.apn_count = 0;
    s_net.apn_index = 0;
    if (nvs_open("netcfg", NVS_READONLY, &handle) == ESP_OK) {
        size_t length = sizeof(primary);

        if (nvs_get_str(handle, PROVISIONING_KEY_MODEM_APN, primary, &length) != ESP_OK) {
            length = sizeof(primary);
            if (nvs_get_str(handle, PROVISIONING_KEY_MODEM_APN_LEGACY, primary, &length) != ESP_OK) {
                primary[0] = '\0';
            }
        }
        length = sizeof(fallback);
        if (nvs_get_str(handle, PROVISIONING_KEY_MODEM_APN_FALLBACK, fallback, &length) != ESP_OK) {
            fallback[0] = '\0';
        }
        nvs_close(handle);
    }
    if (primary[0] == '\0') {
        (void)snprintf(primary, sizeof(primary), "%s", NET_DEFAULT_APN);
    }
    apn_add(primary);
    if (fallback[0] != '\0') {
        apn_add(fallback);
    } else {
        ESP_LOGI(k_tag, "未配置备用 APN（NVS apn2），失败后依次尝试 3GNET / CTNET");
        apn_add("3GNET");
        apn_add("CTNET");
    }
}

/** 记录一次失败并安排指数退避；退避窗口内不再发起任何 AT */
static void schedule_retry(const char *reason, const char *apn)
{
    uint32_t delay;

    switch (s_net.backoff_step) {
    case 0:
        delay = NET_BACKOFF_FIRST_MS;
        break;
    case 1:
        delay = NET_BACKOFF_SECOND_MS;
        break;
    case 2:
        delay = NET_BACKOFF_THIRD_MS;
        break;
    default:
        delay = NET_BACKOFF_MAX_MS;
        break;
    }
    if (s_net.backoff_step < 3u) {
        s_net.backoff_step++;
    }
    s_net.backoff_ms = delay;
    s_net.next_attempt_ms = net_now_ms() + (int64_t)delay;
    s_net.modem_online = false;
    ESP_LOGW(k_tag, "4G 离线：%s；%lu 分钟后重试（连续失败 %u 次，APN=%s）", (reason != NULL) ? reason : "",
             (unsigned long)(delay / 60000u), (unsigned)s_net.backoff_step, apn);
}

/** 无锁版本：调用方需已持有 modem_lock（或明确单线程） */
static error_code_t warmup_locked(void)
{
    int64_t now;

    if (!s_net.modem_inited) {
        return ERROR_CODE_NETWORK;
    }
    if (s_net.modem_online) {
        return ERROR_CODE_NONE;
    }
    now = net_now_ms();
    if (s_net.next_attempt_ms > now) {
        /* 退避窗口：绝不发送任何 AT 指令 */
        return ERROR_CODE_NETWORK;
    }
    if (s_net.next_attempt_ms != 0) {
        ESP_LOGI(k_tag, "退避结束，重新尝试 4G 联网（APN=%s）", s_net.apn_list[s_net.apn_index]);
    }

    /* 每次尝试只用一个 APN：失败后轮换，避免单次上电内反复拨号 */
    (void)snprintf(s_net.modem.config.apn, sizeof(s_net.modem.config.apn), "%s",
                   s_net.apn_list[s_net.apn_index]);
    if (modem_4g_power_on(&s_net.modem) != ERROR_CODE_NONE) {
        schedule_retry("模组上电/AT 握手失败", s_net.apn_list[s_net.apn_index]);
        return ERROR_CODE_NETWORK;
    }
    if (modem_connect_network(&s_net.modem) != ERROR_CODE_NONE) {
        const char *failed_apn = s_net.apn_list[s_net.apn_index];

        if (s_net.apn_count > 1u) {
            s_net.apn_index = (s_net.apn_index + 1u) % s_net.apn_count;
            ESP_LOGW(k_tag, "下次重试改用 APN: %s", s_net.apn_list[s_net.apn_index]);
        }
        schedule_retry("拨号失败（SIM 欠费 / APN 不匹配 / 信号弱）", failed_apn);
        return ERROR_CODE_NETWORK;
    }
    s_net.modem_online = true;
    s_net.backoff_step = 0;
    s_net.backoff_ms = 0;
    s_net.next_attempt_ms = 0;
    ESP_LOGI(k_tag, "4G 已联网（APN=%s）", s_net.apn_list[s_net.apn_index]);
    return ERROR_CODE_NONE;
}

/** 无锁发布：成功返回 NONE；失败标记离线并进入退避 */
static error_code_t publish_locked(const char *json)
{
    if (!s_net.modem_online && warmup_locked() != ERROR_CODE_NONE) {
        return ERROR_CODE_NETWORK;
    }
    if (modem_mqtt_publish(s_net.topic, json) != ERROR_CODE_NONE) {
        /* PDP 可能已掉线：按退避重拨，避免连续失败时每条事件都触发拨号 */
        schedule_retry("MQTT 发布失败（PDP 可能已掉线）", s_net.apn_list[s_net.apn_index]);
        return ERROR_CODE_NETWORK;
    }
    return ERROR_CODE_NONE;
}

error_code_t net_service_init(const char *device_id,
                              const char *firmware_version,
                              bool wifi_online)
{
    modem_4g_config_t config;

    if (device_id == NULL || device_id[0] == '\0') {
        return ERROR_CODE_INVALID_PARAM;
    }
    memset(&s_net, 0, sizeof(s_net));
    (void)snprintf(s_net.device_id, sizeof(s_net.device_id), "%s", device_id);
    (void)snprintf(s_net.firmware_version, sizeof(s_net.firmware_version), "%s",
                   (firmware_version != NULL) ? firmware_version : "0.0.0");
    (void)snprintf(s_net.topic, sizeof(s_net.topic), "v1/devices/%s/events", s_net.device_id);
    s_net.wifi_online = wifi_online;

    s_net.modem_lock = xSemaphoreCreateMutex();
    if (s_net.modem_lock == NULL) {
        ESP_LOGE(k_tag, "网络互斥量创建失败");
        return ERROR_CODE_INTERNAL;
    }

    if (offline_queue_init(&s_net.queue, offline_queue_littlefs_backend(), NET_QUEUE_DIR,
                           OFFLINE_QUEUE_DEFAULT_MAX_BYTES) == ERROR_CODE_NONE) {
        s_net.queue_ready = true;
    } else {
        ESP_LOGW(k_tag, "离线队列初始化失败，离线事件将无法落盘");
    }

    /* 4G 配置：引脚/波特率为 0 时由驱动回落到板级默认值 */
    load_apns();
    memset(&config, 0, sizeof(config));
    (void)snprintf(config.apn, sizeof(config.apn), "%s", s_net.apn_list[0]);
    config.pdp_context_id = 1;
    if (modem_4g_init(&s_net.modem, &config, NULL) == ERROR_CODE_NONE) {
        s_net.modem_inited = true;
    } else {
        ESP_LOGW(k_tag, "4G 配置无效，事件只能走离线队列");
    }
    ESP_LOGI(k_tag, "deviceId=%s topic=%s apn=%s（备用 %u 个）", s_net.device_id, s_net.topic,
             s_net.apn_list[0], (unsigned)(s_net.apn_count - 1u));
    return ERROR_CODE_NONE;
}

error_code_t net_service_warmup(void)
{
    error_code_t result;

    if (s_net.modem_lock == NULL) {
        return warmup_locked();
    }
    if (xSemaphoreTake(s_net.modem_lock, portMAX_DELAY) != pdTRUE) {
        return ERROR_CODE_INTERNAL;
    }
    result = warmup_locked();
    (void)xSemaphoreGive(s_net.modem_lock);
    return result;
}

/** 后台网络任务：按退避节奏拨号与补传，永不阻塞业务状态机 */
static void net_worker_task(void *arg)
{
    (void)arg;
    for (;;) {
        if (!s_net.modem_online) {
            (void)net_service_warmup();
        }
        if (s_net.modem_online && net_service_pending_count() > 0u) {
            (void)net_service_flush_offline();
        }
        vTaskDelay(pdMS_TO_TICKS(NET_WORKER_IDLE_MS));
    }
}

error_code_t net_service_start(void)
{
    if (!s_net.modem_inited) {
        return ERROR_CODE_NETWORK;
    }
    if (s_net.worker_started) {
        return ERROR_CODE_NONE;
    }
    if (xTaskCreate(net_worker_task, "net_worker", NET_WORKER_STACK, NULL, NET_WORKER_PRIORITY,
                    NULL) != pdPASS) {
        ESP_LOGE(k_tag, "网络任务创建失败，4G 保持离线");
        return ERROR_CODE_INTERNAL;
    }
    s_net.worker_started = true;
    ESP_LOGI(k_tag, "网络任务已启动（失败退避 5/15/30/60 分钟）");
    return ERROR_CODE_NONE;
}

bool net_service_is_online(void)
{
    return s_net.wifi_online || s_net.modem_online;
}

bool net_service_wifi_online(void)
{
    return s_net.wifi_online;
}

net_modem_state_t net_service_modem_state(void)
{
    if (s_net.modem_online) {
        return NET_MODEM_ONLINE;
    }
    if (!s_net.worker_started) {
        return NET_MODEM_OFFLINE;
    }
    if (s_net.next_attempt_ms > net_now_ms()) {
        return NET_MODEM_BACKOFF;
    }
    return NET_MODEM_DIALING;
}

uint32_t net_service_backoff_remaining_ms(void)
{
    int64_t now = net_now_ms();

    if (s_net.next_attempt_ms <= now) {
        return 0;
    }
    return (uint32_t)(s_net.next_attempt_ms - now);
}

static error_code_t publish_json(const char *json)
{
    error_code_t result;

    if (s_net.modem_lock == NULL) {
        return publish_locked(json);
    }
    if (xSemaphoreTake(s_net.modem_lock, portMAX_DELAY) != pdTRUE) {
        return ERROR_CODE_INTERNAL;
    }
    result = publish_locked(json);
    (void)xSemaphoreGive(s_net.modem_lock);
    return result;
}

error_code_t net_service_store_offline(const device_event_v1_t *event)
{
    size_t length = 0;
    error_code_t result;
    int queued;

    if (event == NULL || !s_net.queue_ready) {
        return ERROR_CODE_STORAGE;
    }
    result = event_serialize(event, s_net.json, sizeof(s_net.json), &length);
    if (result != ERROR_CODE_NONE) {
        return result;
    }
    queued = offline_queue_enqueue(&s_net.queue, event->event_id, event->type, s_net.json, length);
    if (queued < 0) {
        ESP_LOGE(k_tag, "离线入队失败: %d", queued);
        return ERROR_CODE_STORAGE;
    }
    ESP_LOGW(k_tag, "事件已离线保存: %s（积压 %u 条）", event->event_id,
             (unsigned)offline_queue_count(&s_net.queue));
    return ERROR_CODE_NONE;
}

error_code_t net_service_deliver(device_event_v1_t *event, const char *chunk_dir)
{
    char audio_ref[sizeof(event->audio_ref)] = {0};
    size_t length = 0;
    error_code_t result;

    if (event == NULL) {
        return ERROR_CODE_INVALID_PARAM;
    }

    /* 1) 音频：只有 Wi-Fi 在线才能走 HTTP/OSS；失败则整条事件转离线 */
    if (chunk_dir != NULL && chunk_dir[0] != '\0') {
        if (!s_net.wifi_online) {
            ESP_LOGW(k_tag, "Wi-Fi 不在线，音频与事件转入离线队列");
            (void)net_service_store_offline(event);
            return ERROR_CODE_NETWORK;
        }
        if (oss_upload_audio(s_net.device_id, event->event_id, chunk_dir, audio_ref,
                             sizeof(audio_ref)) != ERROR_CODE_NONE) {
            ESP_LOGW(k_tag, "音频上传失败，转入离线队列");
            (void)net_service_store_offline(event);
            return ERROR_CODE_NETWORK;
        }
        (void)snprintf(event->audio_ref, sizeof(event->audio_ref), "%s", audio_ref);
    }

    /* 2) 事件：4G AT MQTT 短连接发布（失败自动进入退避） */
    result = event_serialize(event, s_net.json, sizeof(s_net.json), &length);
    if (result != ERROR_CODE_NONE) {
        return result;
    }
    if (publish_json(s_net.json) != ERROR_CODE_NONE) {
        ESP_LOGW(k_tag, "MQTT 发布失败，事件转入离线队列");
        (void)net_service_store_offline(event);
        return ERROR_CODE_NETWORK;
    }
    ESP_LOGI(k_tag, "事件已上报: %s", event->event_id);
    return ERROR_CODE_NONE;
}

int net_service_flush_offline(void)
{
    int flushed = 0;
    char event_id[OFFLINE_QUEUE_EVENT_ID_MAX + 1];
    char payload[OFFLINE_QUEUE_PAYLOAD_MAX];
    char backfill[DEVICE_EVENT_JSON_MAX_BYTES + 1];
    device_event_type_t original_type;
    size_t payload_len = 0;
    size_t backfill_len = 0;
    int taken;

    if (!s_net.queue_ready || offline_queue_count(&s_net.queue) == 0) {
        return 0;
    }
    if (s_net.modem_lock == NULL) {
        return 0;
    }
    if (xSemaphoreTake(s_net.modem_lock, portMAX_DELAY) != pdTRUE) {
        return 0;
    }
    if (!s_net.modem_online && warmup_locked() != ERROR_CODE_NONE) {
        (void)xSemaphoreGive(s_net.modem_lock);
        return 0;
    }
    while ((taken = offline_queue_dequeue(&s_net.queue, event_id, sizeof(event_id), &original_type,
                                          payload, sizeof(payload), &payload_len)) == 1) {
        if (offline_queue_make_backfill_payload(payload, payload_len, backfill, sizeof(backfill),
                                                &backfill_len) != ERROR_CODE_NONE) {
            break;
        }
        if (publish_locked(backfill) != ERROR_CODE_NONE) {
            break; /* 保留队首，下个周期再试 */
        }
        (void)offline_queue_ack(&s_net.queue, event_id);
        flushed++;
        ESP_LOGI(k_tag, "补传成功: %s（原类型 %d）", event_id, (int)original_type);
    }
    (void)xSemaphoreGive(s_net.modem_lock);
    return flushed;
}

size_t net_service_pending_count(void)
{
    if (!s_net.queue_ready) {
        return 0;
    }
    return offline_queue_count(&s_net.queue);
}

const char *net_service_device_id(void)
{
    return s_net.device_id;
}
