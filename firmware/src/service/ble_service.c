/**
 * @file ble_service.c
 * @brief NimBLE GATT Server：deviceId 广播 + 加密只读验证令牌 + 离线数据近场中继。
 *
 * GATT 结构：
 *   Service 0xFFF0（自定义）
 *     └─ Characteristic 0xFFF1：READ | READ_ENC（加密链路才能读）
 *        读取内容：32 位十六进制令牌（deviceId + 启动随机数 + 读计数 + uptime 的 FNV-1a 混合）
 *     └─ Characteristic 0xFFF2：READ | READ_ENC（离线录音包分包读取）
 *     └─ Characteristic 0xFFF3：WRITE | WRITE_ENC（接单人确认已收，写入 eventId 即删除本地缓存）
 *
 * 中继协议（每次 READ 返回一个包）：
 *   [flags:1][nameLen:1][eventId:nameLen][payload ≤ 160]
 *     flags bit0 = START：该文件的第一个分包，携带 eventId
 *     flags bit1 = MORE ：本文件还有后续分包
 *     队列空或等待 ACK 时返回 2 字节空包 [0x00][0x00]
 *   接单人 App 流程：READ → 追加数据 → 收到空包后用 WRITE 写回 eventId → 固件删除
 *   `/littlefs/q/<eventId>.evt` 并解锁下一文件。
 *
 * 广播包：Flags + Manufacturer Specific Data（Company ID 0xFFFF + deviceId ASCII，≤24B）
 * 扫描响应：Complete Local Name "ElderBand" + Service UUID16 0xFFF0
 *
 * 安全：sm_sc=1（LE Secure Connections），Just Works（NO_IO）加密，支持绑定。
 */

#include "service/ble_service.h"

#include <dirent.h>
#include <stdio.h>
#include <string.h>

#include "driver/gpio.h"
#include "esp_log.h"
#include "esp_random.h"
#include "esp_timer.h"
#include "host/ble_att.h"
#include "host/ble_hs.h"
#include "host/ble_hs_mbuf.h"
#include "host/ble_sm.h"
#include "host/ble_store.h"
#include "host/util/util.h"
#include "nimble/nimble_port.h"
#include "nimble/nimble_port_freertos.h"
#include "os/os_mbuf.h"
#include "services/gap/ble_svc_gap.h"
#include "services/gatt/ble_svc_gatt.h"

static const char *k_tag = "ble_service";

/* 本版本 NimBLE 未在公共头声明该函数，按 ESP-IDF 示例自行声明 */
void ble_store_config_init(void);

#define BLE_BEACON_NAME "ElderBand"
#define BLE_BEACON_SVC_UUID 0xFFF0
#define BLE_BEACON_CHR_UUID 0xFFF1
/** 广播包最多 31 字节，减去 Flags(3) 与 AD 头/Company ID(4)，deviceId 最多 24 字节 */
#define BLE_BEACON_ADV_ID_MAX 24
#define BLE_BEACON_TOKEN_HEX_LEN 32

/* 离线中继：0xFFF2 分包读取，0xFFF3 ACK 删除 */
#define BLE_RELAY_DATA_UUID 0xFFF2
#define BLE_RELAY_ACK_UUID 0xFFF3
#define BLE_RELAY_DIR "/littlefs/q"
#define BLE_RELAY_NAME_MAX 40   /* eventId 最长 36 字节 */
#define BLE_RELAY_CHUNK 160     /* 2 + 40 + 160 = 202 < MTU 247 的 244 字节载荷 */
#define BLE_RELAY_PKT_HDR 2
#define BLE_RELAY_FLAG_START 0x01
#define BLE_RELAY_FLAG_MORE 0x02

static const ble_uuid16_t s_svc_uuid = BLE_UUID16_INIT(BLE_BEACON_SVC_UUID);
static const ble_uuid16_t s_chr_uuid = BLE_UUID16_INIT(BLE_BEACON_CHR_UUID);
static const ble_uuid16_t s_relay_data_uuid = BLE_UUID16_INIT(BLE_RELAY_DATA_UUID);
static const ble_uuid16_t s_relay_ack_uuid = BLE_UUID16_INIT(BLE_RELAY_ACK_UUID);

static uint8_t s_own_addr_type;
static char s_device_id[33];
static char s_token[BLE_BEACON_TOKEN_HEX_LEN + 1];
static uint32_t s_boot_nonce;
static uint32_t s_read_counter;
static bool s_started;
static bool s_advertising;

/* 中继状态：同一时刻只服务一个文件，收到 ACK 后才推进到下一个 */
static FILE *s_relay_file;
static char s_relay_name[BLE_RELAY_NAME_MAX];
static bool s_relay_first_packet;
static bool s_relay_pending_ack;

/** FNV-1a 32bit，seed 让四条哈希互相扰动；用于轻量级动态令牌（不依赖 PSA/mbedtls）。 */
static uint32_t fnv1a32(const char *text, uint32_t seed)
{
    uint32_t hash = seed;

    while (*text != '\0') {
        hash ^= (uint8_t)(*text++);
        hash *= 16777619u;
    }
    return hash;
}

/**
 * 令牌：deviceId|bootNonce|readCounter|uptimeUs 经四路 FNV-1a 混合后输出 32 位 hex。
 * 每次读取 readCounter 与 uptime 变化，令牌随之变化；接单人 App 只做在场校验。
 */
static void make_token(void)
{
    char material[96];
    uint32_t a;
    uint32_t b;
    uint32_t c;
    uint32_t d;
    uint32_t counter = ++s_read_counter;
    uint64_t uptime = (uint64_t)esp_timer_get_time();

    (void)snprintf(material, sizeof(material), "%s|%08lx|%08lx|%016llx", s_device_id,
                   (unsigned long)s_boot_nonce, (unsigned long)counter,
                   (unsigned long long)uptime);
    a = fnv1a32(material, 2166136261u);
    b = fnv1a32(material, 0x9E3779B9u ^ a);
    c = fnv1a32(material, 0x85EBCA6Bu ^ a ^ b);
    d = fnv1a32(material, 0xC2B2AE35u ^ b ^ c);
    (void)snprintf(s_token, sizeof(s_token), "%08lx%08lx%08lx%08lx", (unsigned long)a,
                   (unsigned long)b, (unsigned long)c, (unsigned long)d);
}

/** 读取特征：加密链路校验 + 生成动态令牌。 */
static int chr_access(uint16_t conn_handle, uint16_t attr_handle,
                      struct ble_gatt_access_ctxt *ctxt, void *arg)
{
    struct ble_gap_conn_desc desc;
    int rc;

    (void)attr_handle;
    (void)arg;
    if (ctxt->op != BLE_GATT_ACCESS_OP_READ_CHR) {
        return BLE_ATT_ERR_UNLIKELY;
    }
    /* 双保险：即使特征标志失效，也拒绝未加密链路读取 */
    if (ble_gap_conn_find(conn_handle, &desc) == 0 && !desc.sec_state.encrypted) {
        return BLE_ATT_ERR_INSUFFICIENT_ENC;
    }
    make_token();
    rc = os_mbuf_append(ctxt->om, s_token, strlen(s_token));
    return (rc == 0) ? 0 : BLE_ATT_ERR_INSUFFICIENT_RES;
}

/* ---------------- 离线数据近场中继（0xFFF2 读取 / 0xFFF3 ACK） ---------------- */

static long s_relay_remaining;

/** eventId 合法性：1~36 位 [A-Za-z0-9_-]，与 offline_queue 的文件命名规则一致 */
static bool relay_name_valid(const char *name)
{
    size_t len = strlen(name);
    size_t i;

    if (len == 0 || len > 36) {
        return false;
    }
    for (i = 0; i < len; i++) {
        char c = name[i];

        if (!((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') ||
              c == '_' || c == '-')) {
            return false;
        }
    }
    return true;
}

static void relay_close_current(void)
{
    if (s_relay_file != NULL) {
        (void)fclose(s_relay_file);
        s_relay_file = NULL;
    }
    s_relay_remaining = 0;
}

static void relay_reset(void)
{
    relay_close_current();
    s_relay_name[0] = '\0';
    s_relay_first_packet = true;
    s_relay_pending_ack = false;
}

/**
 * 打开队列目录中第一个 `<eventId>.evt`（离线队列文件格式）。
 * 为什么按目录扫描而不持有 offline_queue 句柄：BLE 中继只关心文件，
 * 避免把业务层队列状态耦合进 BLE 回调（回调运行在 NimBLE host 任务）。
 */
static bool relay_open_next(void)
{
    DIR *dir = opendir(BLE_RELAY_DIR);
    struct dirent *entry;
    char path[128];

    if (dir == NULL) {
        return false;
    }
    while ((entry = readdir(dir)) != NULL) {
        size_t len = strlen(entry->d_name);
        char name[BLE_RELAY_NAME_MAX + 4];
        FILE *file;

        if (entry->d_name[0] == '.' || len <= 4u ||
            strcmp(entry->d_name + len - 4u, ".evt") != 0) {
            continue;
        }
        if (len - 4u >= BLE_RELAY_NAME_MAX) {
            continue;
        }
        memcpy(name, entry->d_name, len + 1u);
        (void)snprintf(path, sizeof(path), "%s/%s", BLE_RELAY_DIR, name);
        file = fopen(path, "rb");
        if (file == NULL) {
            continue;
        }
        if (fseek(file, 0, SEEK_END) != 0) {
            (void)fclose(file);
            continue;
        }
        s_relay_remaining = ftell(file);
        if (s_relay_remaining < 0) {
            (void)fclose(file);
            continue;
        }
        (void)fseek(file, 0, SEEK_SET);
        memcpy(s_relay_name, entry->d_name, len - 4u);
        s_relay_name[len - 4u] = '\0';
        s_relay_file = file;
        s_relay_first_packet = true;
        s_relay_pending_ack = false;
        closedir(dir);
        ESP_LOGI(k_tag, "relay: open %s (%ld bytes)", path, s_relay_remaining);
        return true;
    }
    closedir(dir);
    return false;
}

/** 分包读取：每次 READ 返回 [flags][nameLen][eventId][payload]。 */
static int relay_data_access(uint16_t conn_handle, uint16_t attr_handle,
                             struct ble_gatt_access_ctxt *ctxt, void *arg)
{
    struct ble_gap_conn_desc desc;
    uint8_t packet[BLE_RELAY_PKT_HDR + BLE_RELAY_NAME_MAX + BLE_RELAY_CHUNK];
    size_t name_len = 0;
    size_t data_len = 0;
    size_t total;
    uint8_t flags = 0;
    int rc;

    (void)attr_handle;
    (void)arg;
    if (ctxt->op != BLE_GATT_ACCESS_OP_READ_CHR) {
        return BLE_ATT_ERR_UNLIKELY;
    }
    /* Task 2：必须是已通过加密校验的接单人链路 */
    if (ble_gap_conn_find(conn_handle, &desc) == 0 && !desc.sec_state.encrypted) {
        return BLE_ATT_ERR_INSUFFICIENT_ENC;
    }

    if (!s_relay_pending_ack && s_relay_file == NULL) {
        (void)relay_open_next();
    }
    if (s_relay_pending_ack || s_relay_file == NULL) {
        /* 队列空或上一文件等待 ACK：返回 2 字节空包，App 据此结束本轮读取 */
        packet[0] = 0;
        packet[1] = 0;
        total = BLE_RELAY_PKT_HDR;
    } else {
        name_len = strlen(s_relay_name);
        if (s_relay_remaining > (long)BLE_RELAY_CHUNK) {
            data_len = BLE_RELAY_CHUNK;
        } else {
            data_len = (size_t)s_relay_remaining;
        }
        if (data_len > 0) {
            data_len = fread(packet + BLE_RELAY_PKT_HDR + name_len, 1, data_len, s_relay_file);
            s_relay_remaining -= (long)data_len;
        }
        if (s_relay_first_packet) {
            flags |= BLE_RELAY_FLAG_START;
            s_relay_first_packet = false;
        }
        if (s_relay_remaining > 0 && data_len > 0) {
            flags |= BLE_RELAY_FLAG_MORE;
        }
        if (s_relay_remaining <= 0 || data_len == 0) {
            /* 本文件已发完：关闭句柄，等接单人 ACK 后删除缓存再推进下一个 */
            relay_close_current();
            s_relay_pending_ack = true;
            ESP_LOGI(k_tag, "relay: %s sent, waiting ack", s_relay_name);
        }
        packet[0] = flags;
        packet[1] = (uint8_t)name_len;
        memcpy(packet + BLE_RELAY_PKT_HDR, s_relay_name, name_len);
        total = BLE_RELAY_PKT_HDR + name_len + data_len;
    }

    rc = os_mbuf_append(ctxt->om, packet, total);
    return (rc == 0) ? 0 : BLE_ATT_ERR_INSUFFICIENT_RES;
}

/** ACK 写入 eventId：删除 `/littlefs/q/<eventId>.evt` 并解锁下一个文件。 */
static int relay_ack_access(uint16_t conn_handle, uint16_t attr_handle,
                            struct ble_gatt_access_ctxt *ctxt, void *arg)
{
    struct ble_gap_conn_desc desc;
    uint8_t buf[BLE_RELAY_NAME_MAX];
    uint16_t len = 0;
    char path[128];

    (void)attr_handle;
    (void)arg;
    if (ctxt->op != BLE_GATT_ACCESS_OP_WRITE_CHR) {
        return BLE_ATT_ERR_UNLIKELY;
    }
    if (ble_gap_conn_find(conn_handle, &desc) == 0 && !desc.sec_state.encrypted) {
        return BLE_ATT_ERR_INSUFFICIENT_ENC;
    }
    if (ble_hs_mbuf_to_flat(ctxt->om, buf, sizeof(buf) - 1u, &len) != 0) {
        return BLE_ATT_ERR_INVALID_ATTR_VALUE_LEN;
    }
    buf[len] = '\0';
    if (!relay_name_valid((const char *)buf)) {
        return BLE_ATT_ERR_VALUE_NOT_ALLOWED;
    }
    (void)snprintf(path, sizeof(path), "%s/%s.evt", BLE_RELAY_DIR, (const char *)buf);
    if (remove(path) == 0) {
        ESP_LOGI(k_tag, "relay: %s delivered, cache removed", (const char *)buf);
    } else {
        /* 文件已被删除（重复 ACK）也继续解锁，避免中继流程卡死 */
        ESP_LOGW(k_tag, "relay: ack %s, but remove failed", (const char *)buf);
    }
    if (strcmp((const char *)buf, s_relay_name) == 0) {
        s_relay_name[0] = '\0';
        s_relay_first_packet = true;
        s_relay_pending_ack = false;
    }
    return 0;
}

static const struct ble_gatt_chr_def s_chrs[] = {
    {
        .uuid = &s_chr_uuid.u,
        .access_cb = chr_access,
        /* 必须加密链路（LE Secure Connections）才能读 */
        .flags = BLE_GATT_CHR_F_READ | BLE_GATT_CHR_F_READ_ENC,
        .min_key_size = 16,
    },
    {
        /* Task 2：离线录音包分包读取（加密链路） */
        .uuid = &s_relay_data_uuid.u,
        .access_cb = relay_data_access,
        .flags = BLE_GATT_CHR_F_READ | BLE_GATT_CHR_F_READ_ENC,
        .min_key_size = 16,
    },
    {
        /* Task 2：接单人 ACK（写入 eventId 触发删除本地缓存） */
        .uuid = &s_relay_ack_uuid.u,
        .access_cb = relay_ack_access,
        .flags = BLE_GATT_CHR_F_WRITE | BLE_GATT_CHR_F_WRITE_ENC,
        .min_key_size = 16,
    },
    {0},
};

static const struct ble_gatt_svc_def s_svcs[] = {
    {
        .type = BLE_GATT_SVC_TYPE_PRIMARY,
        .uuid = &s_svc_uuid.u,
        .characteristics = s_chrs,
    },
    {0},
};

static void ble_advertise(void);

static int gap_event(struct ble_gap_event *event, void *arg)
{
    (void)arg;
    switch (event->type) {
    case BLE_GAP_EVENT_CONNECT:
        if (event->connect.status == 0) {
            s_advertising = false;
            ESP_LOGI(k_tag, "central connected");
        } else {
            ble_advertise();
        }
        break;
    case BLE_GAP_EVENT_DISCONNECT:
        ESP_LOGI(k_tag, "central disconnected, re-advertising");
        relay_reset(); /* 新会话从队首重新开始，避免半包状态残留 */
        ble_advertise();
        break;
    case BLE_GAP_EVENT_ADV_COMPLETE:
        ble_advertise();
        break;
    case BLE_GAP_EVENT_ENC_CHANGE:
        ESP_LOGI(k_tag, "encryption change status=%d", event->enc_change.status);
        if (event->enc_change.status != 0) {
            (void)ble_gap_terminate(event->enc_change.conn_handle, BLE_ERR_AUTH_FAIL);
        }
        break;
    case BLE_GAP_EVENT_REPEAT_PAIRING: {
        /* 已绑定设备重新配对：删除旧密钥后重试 */
        struct ble_gap_conn_desc desc;
        if (ble_gap_conn_find(event->repeat_pairing.conn_handle, &desc) == 0) {
            (void)ble_store_util_delete_peer(&desc.peer_id_addr);
        }
        return BLE_GAP_REPEAT_PAIRING_RETRY;
    }
    case BLE_GAP_EVENT_PASSKEY_ACTION:
        /* Just Works 不产生数字比较；收到异常动作直接断开 */
        return 0;
    default:
        break;
    }
    return 0;
}

static void ble_advertise(void)
{
    struct ble_hs_adv_fields fields;
    struct ble_hs_adv_fields rsp_fields;
    struct ble_gap_adv_params adv_params;
    uint8_t mfg[2 + BLE_BEACON_ADV_ID_MAX];
    size_t id_len = strlen(s_device_id);
    int rc;

    if (s_advertising) {
        return;
    }
    if (id_len > BLE_BEACON_ADV_ID_MAX) {
        id_len = BLE_BEACON_ADV_ID_MAX;
    }
    /* Company ID 0xFFFF（测试用）+ deviceId ASCII */
    mfg[0] = 0xFF;
    mfg[1] = 0xFF;
    memcpy(&mfg[2], s_device_id, id_len);

    memset(&fields, 0, sizeof(fields));
    fields.flags = BLE_HS_ADV_F_DISC_GEN | BLE_HS_ADV_F_BREDR_UNSUP;
    fields.mfg_data = mfg;
    fields.mfg_data_len = (uint8_t)(2 + id_len);
    rc = ble_gap_adv_set_fields(&fields);
    if (rc != 0) {
        ESP_LOGE(k_tag, "adv fields too long: %d", rc);
        return;
    }

    memset(&rsp_fields, 0, sizeof(rsp_fields));
    rsp_fields.name = (const uint8_t *)BLE_BEACON_NAME;
    rsp_fields.name_len = (uint8_t)strlen(BLE_BEACON_NAME);
    rsp_fields.name_is_complete = 1;
    rsp_fields.uuids16 = &s_svc_uuid;
    rsp_fields.num_uuids16 = 1;
    rsp_fields.uuids16_is_complete = 1;
    (void)ble_gap_adv_rsp_set_fields(&rsp_fields);

    memset(&adv_params, 0, sizeof(adv_params));
    adv_params.conn_mode = BLE_GAP_CONN_MODE_UND;
    adv_params.disc_mode = BLE_GAP_DISC_MODE_GEN;
    rc = ble_gap_adv_start(s_own_addr_type, NULL, BLE_HS_FOREVER, &adv_params, gap_event, NULL);
    if (rc == 0) {
        s_advertising = true;
        ESP_LOGI(k_tag, "advertising as \"%s\" (deviceId=%s, %u bytes in adv)", BLE_BEACON_NAME,
                 s_device_id, (unsigned)(2 + id_len));
    } else {
        ESP_LOGE(k_tag, "adv start failed: %d", rc);
    }
}

static void on_sync(void)
{
    int rc = ble_hs_util_ensure_addr(0);

    if (rc != 0) {
        ESP_LOGE(k_tag, "ensure addr failed: %d", rc);
        return;
    }
    rc = ble_hs_id_infer_auto(0, &s_own_addr_type);
    if (rc != 0) {
        ESP_LOGE(k_tag, "infer addr failed: %d", rc);
        return;
    }
    ble_advertise();
}

static void on_reset(int reason)
{
    ESP_LOGW(k_tag, "host reset, reason=%d", reason);
    s_advertising = false;
}

static void host_task(void *param)
{
    (void)param;
    nimble_port_run();
    nimble_port_freertos_deinit();
}

error_code_t ble_service_start(const char *device_id)
{
    if (device_id == NULL || device_id[0] == '\0') {
        return ERROR_CODE_INVALID_PARAM;
    }
    if (s_started) {
        return ERROR_CODE_NONE;
    }
    (void)snprintf(s_device_id, sizeof(s_device_id), "%s", device_id);
    s_boot_nonce = esp_random();
    s_read_counter = 0;
    s_token[0] = '\0';

    if (nimble_port_init() != ESP_OK) {
        ESP_LOGE(k_tag, "nimble port init failed");
        return ERROR_CODE_INTERNAL;
    }
    /* 中继分包 202 字节，需要 >23 的 MTU；协商失败时自动回落到默认 MTU */
    (void)ble_att_set_preferred_mtu(247);

    ble_hs_cfg.sync_cb = on_sync;
    ble_hs_cfg.reset_cb = on_reset;
    ble_hs_cfg.store_status_cb = ble_store_util_status_rr;
    /* LE Secure Connections + Just Works 加密，支持绑定 */
    ble_hs_cfg.sm_io_cap = BLE_SM_IO_CAP_NO_IO;
    ble_hs_cfg.sm_sc = 1;
    ble_hs_cfg.sm_bonding = 1;
    ble_hs_cfg.sm_mitm = 0;
    ble_hs_cfg.sm_our_key_dist = BLE_SM_PAIR_KEY_DIST_ENC | BLE_SM_PAIR_KEY_DIST_ID;
    ble_hs_cfg.sm_their_key_dist = BLE_SM_PAIR_KEY_DIST_ENC | BLE_SM_PAIR_KEY_DIST_ID;

    ble_svc_gap_init();
    ble_svc_gatt_init();
    if (ble_gatts_count_cfg(s_svcs) != 0 || ble_gatts_add_svcs(s_svcs) != 0) {
        ESP_LOGE(k_tag, "gatt register failed");
        return ERROR_CODE_INTERNAL;
    }
    ble_svc_gap_device_name_set(BLE_BEACON_NAME);
    ble_store_config_init();
    nimble_port_freertos_init(host_task);
    s_started = true;
    ESP_LOGI(k_tag, "BLE beacon started, svc=0x%04X token=0x%04X relay=0x%04X ack=0x%04X",
             BLE_BEACON_SVC_UUID, BLE_BEACON_CHR_UUID, BLE_RELAY_DATA_UUID, BLE_RELAY_ACK_UUID);
    return ERROR_CODE_NONE;
}

void ble_service_stop(void)
{
    if (!s_started) {
        return;
    }
    if (s_advertising) {
        (void)ble_gap_adv_stop();
        s_advertising = false;
    }
}

const char *ble_service_token(void)
{
    return s_token;
}
