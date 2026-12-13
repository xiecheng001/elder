/**
 * @file ble_prov.c
 * @brief BLE 配网实现：protocomm + protocomm_ble（NimBLE transport）。
 * @rule G-12 密码只写 NVS，日志只打印 SSID
 *
 * 端点（protocomm）：
 *   proto-ver     : 版本协商，返回 "ElderCall-prov-v1"
 *   wifi-config   : 接收 JSON {"ssid":"...","password":"..."}，保存 NVS 并 1s 后重启
 *
 * GATT（由 protocomm_ble 生成）：128 位服务 UUID 的字节 [12..13] 被替换为
 * 对应端点的 16 位 UUID（0xFEFF / 0xFF01），特征同一 UUID 支持读写。
 *
 * 安全：不启用 protocomm 明文安全级别，而是开启 BLE 链路加密
 * （ble_link_encryption = 1，LE Secure Connections Just Works），
 * 所有特征均为 READ_ENC | WRITE_ENC，未配对加密的链路无法写入 SSID/密码。
 */

#include "comm/ble_prov.h"

#include <stdlib.h>
#include <string.h>

#include "comm/wifi_setup.h"
#include "esp_event.h"
#include "esp_log.h"
#include "protocomm.h"
#include "protocomm_ble.h"

static const char *k_tag = "ble_prov";

#define BLE_PROV_EP_VERSION "proto-ver"
#define BLE_PROV_EP_WIFI "wifi-config"
#define BLE_PROV_VERSION "ElderCall-prov-v1"

/** 128 位服务 UUID 基址（低 2 字节由各端点的 16 位 UUID 覆盖） */
static const uint8_t k_service_uuid[16] = {
    0xb4, 0xdf, 0x5a, 0x1c, 0x3f, 0x6b, 0xf3, 0x4f,
    0xa2, 0x8a, 0x69, 0x69, 0x00, 0x00, 0x00, 0x00,
};

static protocomm_ble_name_uuid_t s_nu_lookup[] = {
    {BLE_PROV_EP_WIFI, 0xFF01},
    {BLE_PROV_EP_VERSION, 0xFEFF},
};

static protocomm_t *s_pc;
static bool s_active;

/** protocomm 要求 handler 自行 malloc 响应缓冲，由协议层释放。 */
static esp_err_t respond_json(uint8_t **outbuf, ssize_t *outlen, const char *json)
{
    size_t len = strlen(json);

    *outbuf = malloc(len);
    if (*outbuf == NULL) {
        return ESP_ERR_NO_MEM;
    }
    memcpy(*outbuf, json, len);
    *outlen = (ssize_t)len;
    return ESP_OK;
}

/** wifi-config 端点：解析 SSID/密码 -> 写 NVS -> 1s 后重启。 */
static esp_err_t wifi_config_handler(uint32_t session_id,
                                     const uint8_t *inbuf,
                                     ssize_t inlen,
                                     uint8_t **outbuf,
                                     ssize_t *outlen,
                                     void *priv_data)
{
    char request[256];
    char ssid[33];
    char password[65];

    (void)session_id;
    (void)priv_data;
    if (inbuf == NULL || inlen <= 0 || inlen >= (ssize_t)sizeof(request)) {
        return respond_json(outbuf, outlen, "{\"ok\":false,\"error\":\"bad request\"}");
    }
    memcpy(request, inbuf, (size_t)inlen);
    request[inlen] = '\0';

    if (!wifi_setup_json_string(request, "ssid", ssid, sizeof(ssid))) {
        ESP_LOGW(k_tag, "配网请求缺少 ssid");
        return respond_json(outbuf, outlen, "{\"ok\":false,\"error\":\"ssid required\"}");
    }
    if (!wifi_setup_json_string(request, "password", password, sizeof(password))) {
        password[0] = '\0'; /* 开放网络 */
    }
    if (!wifi_setup_save_credentials(ssid, password)) {
        ESP_LOGE(k_tag, "NVS 写入失败");
        return respond_json(outbuf, outlen, "{\"ok\":false,\"error\":\"nvs\"}");
    }
    /* Rule G-12：只记录 SSID，不打印密码 */
    ESP_LOGI(k_tag, "已保存 Wi-Fi 配置: ssid=%s，1s 后重启", ssid);
    wifi_setup_schedule_restart();
    return respond_json(outbuf, outlen, "{\"ok\":true}");
}

error_code_t ble_prov_start(const char *device_id)
{
    protocomm_ble_config_t ble_cfg;
    const char *suffix;
    size_t id_len;

    if (device_id == NULL || device_id[0] == '\0') {
        return ERROR_CODE_INVALID_PARAM;
    }
    if (s_active) {
        return ERROR_CODE_NONE;
    }

    /* protocomm BLE transport 通过默认事件循环上报连接/断开，先确保其存在 */
    (void)esp_event_loop_create_default();

    s_pc = protocomm_new();
    if (s_pc == NULL) {
        ESP_LOGE(k_tag, "protocomm_new 失败");
        return ERROR_CODE_INTERNAL;
    }
    if (protocomm_set_version(s_pc, BLE_PROV_EP_VERSION, BLE_PROV_VERSION) != ESP_OK ||
        protocomm_add_endpoint(s_pc, BLE_PROV_EP_WIFI, wifi_config_handler, NULL) != ESP_OK) {
        ESP_LOGE(k_tag, "端点注册失败");
        protocomm_delete(s_pc);
        s_pc = NULL;
        return ERROR_CODE_INTERNAL;
    }

    id_len = strlen(device_id);
    suffix = (id_len > 4u) ? device_id + id_len - 4u : device_id;
    memset(&ble_cfg, 0, sizeof(ble_cfg));
    (void)snprintf(ble_cfg.device_name, sizeof(ble_cfg.device_name), "ElderCall-%s", suffix);
    memcpy(ble_cfg.service_uuid, k_service_uuid, sizeof(ble_cfg.service_uuid));
    ble_cfg.nu_lookup = s_nu_lookup;
    ble_cfg.nu_lookup_count = (ssize_t)(sizeof(s_nu_lookup) / sizeof(s_nu_lookup[0]));
    /* 特征强制 READ_ENC | WRITE_ENC：必须先完成 LE Secure Connections 配对加密 */
    ble_cfg.ble_link_encryption = 1;
    ble_cfg.ble_sm_sc = 1;
    ble_cfg.ble_bonding = 0;

    if (protocomm_ble_start(s_pc, &ble_cfg) != ESP_OK) {
        ESP_LOGE(k_tag, "protocomm_ble_start 失败");
        protocomm_delete(s_pc);
        s_pc = NULL;
        return ERROR_CODE_INTERNAL;
    }

    s_active = true;
    ESP_LOGI(k_tag, "BLE 配网广播中: %s，加密连接后写入 %s 特征提交 SSID/密码",
             ble_cfg.device_name, BLE_PROV_EP_WIFI);
    return ERROR_CODE_NONE;
}

void ble_prov_stop(void)
{
    if (!s_active || s_pc == NULL) {
        return;
    }
    (void)protocomm_ble_stop(s_pc);
    protocomm_delete(s_pc);
    s_pc = NULL;
    s_active = false;
    ESP_LOGI(k_tag, "BLE 配网已停止");
}

bool ble_prov_active(void)
{
    return s_active;
}
