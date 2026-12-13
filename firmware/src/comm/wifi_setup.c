/**
 * @file wifi_setup.c
 * @brief STA 优先 + AP Captive Portal 兜底配网实现。
 *
 * 流程：
 *   1) NVS(netcfg) 有 wifi_ssid/wifi_password -> STA 连接，15s 超时；
 *   2) 无凭据或超时 -> AP 模式（ElderCall-XXXX，无密码，192.168.4.1）；
 *   3) UDP 53 DNS 劫持所有域名到 192.168.4.1，手机自动弹门户；
 *   4) HTTP :80 返回配网页，POST /configure 保存 NVS 并 1s 后重启。
 *
 * @rule G-12 密码只写 NVS，日志不打印明文
 */

#include "comm/wifi_setup.h"

#include <errno.h>
#include <stdio.h>
#include <string.h>
#include <sys/socket.h>

#include "comm/provisioning.h"
#include "esp_event.h"
#include "esp_http_server.h"
#include "esp_log.h"
#include "esp_netif.h"
#include "esp_timer.h"
#include "esp_wifi.h"
#include "freertos/FreeRTOS.h"
#include "freertos/event_groups.h"
#include "freertos/task.h"
#include "lwip/inet.h"
#include "nvs.h"
#include "nvs_flash.h"

static const char *k_tag = "wifi_setup";

#define WIFI_SETUP_NVS_NAMESPACE "netcfg"
#define WIFI_STA_TIMEOUT_MS 15000u
#define WIFI_PORTAL_SSID_PREFIX "ElderCall-"
#define WIFI_PORTAL_IP "192.168.4.1"
#define WIFI_PORTAL_HTML_MAX 6144u
#define WIFI_SCAN_MAX 12u

#define STA_CONNECTED_BIT BIT0

static EventGroupHandle_t s_wifi_events = NULL;
static bool s_wifi_inited = false;
static httpd_handle_t s_httpd = NULL;
static char s_portal_html[WIFI_PORTAL_HTML_MAX];

static bool read_nvs_text(const char *key, char *out, size_t cap)
{
    nvs_handle_t handle;
    size_t length = cap;
    esp_err_t err;

    out[0] = '\0';
    if (nvs_open(WIFI_SETUP_NVS_NAMESPACE, NVS_READONLY, &handle) != ESP_OK) {
        return false;
    }
    err = nvs_get_str(handle, key, out, &length);
    nvs_close(handle);
    return err == ESP_OK && out[0] != '\0';
}

static bool write_nvs_text(const char *key, const char *value)
{
    nvs_handle_t handle;
    esp_err_t err;

    if (nvs_open(WIFI_SETUP_NVS_NAMESPACE, NVS_READWRITE, &handle) != ESP_OK) {
        return false;
    }
    err = nvs_set_str(handle, key, value);
    if (err == ESP_OK) {
        err = nvs_commit(handle);
    }
    nvs_close(handle);
    return err == ESP_OK;
}

bool wifi_setup_has_credentials(void)
{
    char ssid[33];

    /* 以 SSID 为判据：开放网络允许空密码，此时密码键可能为空串 */
    return read_nvs_text(PROVISIONING_KEY_WIFI_SSID, ssid, sizeof(ssid));
}

static void wifi_event_handler(void *arg, esp_event_base_t base, int32_t id, void *data)
{
    (void)arg;
    (void)data;
    if (base == WIFI_EVENT && id == WIFI_EVENT_STA_START) {
        (void)esp_wifi_connect();
    } else if (base == WIFI_EVENT && id == WIFI_EVENT_STA_DISCONNECTED) {
        if (s_wifi_events != NULL) {
            xEventGroupClearBits(s_wifi_events, STA_CONNECTED_BIT);
        }
    } else if (base == IP_EVENT && id == IP_EVENT_STA_GOT_IP) {
        if (s_wifi_events != NULL) {
            xEventGroupSetBits(s_wifi_events, STA_CONNECTED_BIT);
        }
    }
}

static bool wifi_core_init(void)
{
    wifi_init_config_t init_cfg = WIFI_INIT_CONFIG_DEFAULT();

    if (s_wifi_inited) {
        return true;
    }
    if (esp_netif_init() != ESP_OK) {
        return false;
    }
    (void)esp_event_loop_create_default();
    s_wifi_events = xEventGroupCreate();
    if (s_wifi_events == NULL) {
        return false;
    }
    if (esp_wifi_init(&init_cfg) != ESP_OK) {
        return false;
    }
    (void)esp_event_handler_instance_register(WIFI_EVENT, ESP_EVENT_ANY_ID, wifi_event_handler,
                                              NULL, NULL);
    (void)esp_event_handler_instance_register(IP_EVENT, IP_EVENT_STA_GOT_IP,
                                              wifi_event_handler, NULL, NULL);
    s_wifi_inited = true;
    return true;
}

/** 尝试 STA 连接；返回 true 表示 15s 内拿到 IP。 */
static bool wifi_try_sta(const char *ssid, const char *password)
{
    wifi_config_t cfg;
    EventBits_t bits;

    if (!wifi_core_init()) {
        return false;
    }
    (void)esp_netif_create_default_wifi_sta();
    memset(&cfg, 0, sizeof(cfg));
    (void)strncpy((char *)cfg.sta.ssid, ssid, sizeof(cfg.sta.ssid) - 1u);
    (void)strncpy((char *)cfg.sta.password, password, sizeof(cfg.sta.password) - 1u);
    cfg.sta.threshold.authmode = WIFI_AUTH_OPEN;

    (void)esp_wifi_set_mode(WIFI_MODE_STA);
    (void)esp_wifi_set_config(WIFI_IF_STA, &cfg);
    if (esp_wifi_start() != ESP_OK) {
        return false;
    }
    xEventGroupClearBits(s_wifi_events, STA_CONNECTED_BIT);
    (void)esp_wifi_connect();
    ESP_LOGI(k_tag, "STA 连接中: %s（最长 %us）", ssid, (unsigned)(WIFI_STA_TIMEOUT_MS / 1000u));

    bits = xEventGroupWaitBits(s_wifi_events, STA_CONNECTED_BIT, pdFALSE, pdTRUE,
                               pdMS_TO_TICKS(WIFI_STA_TIMEOUT_MS));
    if ((bits & STA_CONNECTED_BIT) == 0) {
        ESP_LOGW(k_tag, "STA 连接超时，降级 AP 配网");
        (void)esp_wifi_disconnect();
        (void)esp_wifi_stop();
        return false;
    }
    ESP_LOGI(k_tag, "STA 已连接，可进入业务主循环");
    return true;
}

bool wifi_setup_connect_sta(void)
{
    char ssid[33];
    char password[65];

    if (!read_nvs_text(PROVISIONING_KEY_WIFI_SSID, ssid, sizeof(ssid))) {
        ESP_LOGW(k_tag, "NVS 无 Wi-Fi 凭据，跳过 STA");
        return false;
    }
    if (!read_nvs_text(PROVISIONING_KEY_WIFI_PASSWORD, password, sizeof(password))) {
        password[0] = '\0'; /* 开放网络允许空密码 */
    }
    return wifi_try_sta(ssid, password);
}

bool wifi_setup_save_credentials(const char *ssid, const char *password)
{
    if (ssid == NULL || ssid[0] == '\0') {
        return false;
    }
    if (!write_nvs_text(PROVISIONING_KEY_WIFI_SSID, ssid)) {
        return false;
    }
    /* 空密码也写入：避免旧密码残留导致重连失败 */
    return write_nvs_text(PROVISIONING_KEY_WIFI_PASSWORD, (password != NULL) ? password : "");
}

/* ---------------- DNS 劫持：所有 A 记录指向 192.168.4.1 ---------------- */

static void dns_hijack_task(void *arg)
{
    int sock = socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP);
    struct sockaddr_in addr;
    uint8_t request[512];
    uint8_t response[576];

    (void)arg;
    if (sock < 0) {
        ESP_LOGE(k_tag, "DNS socket 创建失败: %d", errno);
        vTaskDelete(NULL);
        return;
    }
    memset(&addr, 0, sizeof(addr));
    addr.sin_family = AF_INET;
    addr.sin_port = htons(53);
    addr.sin_addr.s_addr = htonl(INADDR_ANY);
    if (bind(sock, (struct sockaddr *)&addr, sizeof(addr)) < 0) {
        ESP_LOGE(k_tag, "DNS bind 53 失败: %d", errno);
        close(sock);
        vTaskDelete(NULL);
        return;
    }
    ESP_LOGI(k_tag, "DNS 劫持已启动（UDP 53 -> %s）", WIFI_PORTAL_IP);

    while (true) {
        struct sockaddr_in from;
        socklen_t from_len = sizeof(from);
        int len = recvfrom(sock, request, sizeof(request), 0, (struct sockaddr *)&from, &from_len);
        size_t question_end;
        size_t cursor;
        static const uint8_t answer_ip[4] = {192, 168, 4, 1};

        if (len < 12) {
            continue;
        }
        /* 跳过 question（假设仅 1 条）：12 + QNAME + QTYPE/QCLASS */
        question_end = 12u;
        while (question_end < (size_t)len && request[question_end] != 0u) {
            question_end += (size_t)request[question_end] + 1u;
        }
        question_end += 5u; /* 终止 0 + QTYPE(2) + QCLASS(2) */
        if (question_end > (size_t)len) {
            question_end = (size_t)len;
        }

        memcpy(response, request, question_end);
        response[2] = 0x81; /* QR=1, RD=1 */
        response[3] = 0x80; /* RA=1, RCODE=0 */
        response[6] = 0x00;
        response[7] = 0x01; /* ANCOUNT=1 */
        response[8] = 0x00;
        response[9] = 0x00;
        response[10] = 0x00;
        response[11] = 0x00;

        cursor = question_end;
        response[cursor++] = 0xC0; /* 指向偏移 12 的 QNAME */
        response[cursor++] = 0x0C;
        response[cursor++] = 0x00;
        response[cursor++] = 0x01; /* TYPE A */
        response[cursor++] = 0x00;
        response[cursor++] = 0x01; /* CLASS IN */
        response[cursor++] = 0x00;
        response[cursor++] = 0x00;
        response[cursor++] = 0x00;
        response[cursor++] = 0x3C; /* TTL 60s */
        response[cursor++] = 0x00;
        response[cursor++] = 0x04; /* RDLENGTH */
        memcpy(&response[cursor], answer_ip, 4);
        cursor += 4u;

        (void)sendto(sock, response, cursor, 0, (struct sockaddr *)&from, from_len);
    }
}

/* ---------------- 配网页面 ---------------- */

static void html_escape(const char *src, char *dst, size_t cap)
{
    size_t used = 0;

    while (*src != '\0' && used + 6u < cap) {
        if (*src == '<' || *src == '>' || *src == '&' || *src == '"') {
            const char *entity = (*src == '<')   ? "&lt;"
                                 : (*src == '>') ? "&gt;"
                                 : (*src == '&') ? "&amp;"
                                                 : "&quot;";
            size_t n = strlen(entity);
            memcpy(dst + used, entity, n);
            used += n;
            src++;
        } else {
            dst[used++] = *src++;
        }
    }
    dst[used] = '\0';
}

static void build_portal_html(const char *device_id)
{
    wifi_scan_config_t scan_cfg;
    wifi_ap_record_t records[WIFI_SCAN_MAX];
    uint16_t count = WIFI_SCAN_MAX;
    size_t used;
    uint16_t i;

    memset(&scan_cfg, 0, sizeof(scan_cfg));
    (void)esp_wifi_scan_start(&scan_cfg, true);
    (void)esp_wifi_scan_get_ap_records(&count, records);

    used = (size_t)snprintf(
        s_portal_html, sizeof(s_portal_html),
        "<!doctype html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\">"
        "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">"
        "<title>ElderCall 配网</title><style>"
        "body{font-family:-apple-system,Segoe UI,Roboto,sans-serif;margin:0;background:#f5f7fb}"
        ".card{max-width:420px;margin:24px auto;background:#fff;border-radius:12px;padding:20px;"
        "box-shadow:0 4px 18px rgba(0,0,0,.08)}h1{font-size:20px;margin:0 0 6px}"
        "p{color:#666;font-size:13px;margin:0 0 16px}label{font-size:13px;color:#333}"
        "select,input{width:100%%;box-sizing:border-box;margin:6px 0 14px;padding:12px;"
        "border:1px solid #d9dee7;border-radius:8px;font-size:15px;background:#fafbfe}"
        "button{width:100%%;padding:13px;border:0;border-radius:8px;background:#2f6fed;color:#fff;"
        "font-size:16px;font-weight:600}small{color:#8a94a6;display:block;margin-top:12px;"
        "font-size:12px;line-height:1.5}</style></head><body><div class=\"card\">"
        "<h1>老人手环 Wi-Fi 配网</h1>"
        "<p>设备 %s · 选择家庭 Wi-Fi 并输入密码</p>"
        "<form id=\"f\"><label>Wi-Fi 名称</label>"
        "<select id=\"ssid\">",
        device_id);
    if (used >= sizeof(s_portal_html)) {
        used = sizeof(s_portal_html) - 1u;
    }
    for (i = 0; i < count; i++) {
        char ssid_escaped[72];
        html_escape((const char *)records[i].ssid, ssid_escaped, sizeof(ssid_escaped));
        if (used + 256u >= sizeof(s_portal_html)) {
            break;
        }
        used += (size_t)snprintf(s_portal_html + used, sizeof(s_portal_html) - used,
                                 "<option value=\"%s\">%s</option>", ssid_escaped, ssid_escaped);
        if (used >= sizeof(s_portal_html) - 900u) {
            used = sizeof(s_portal_html) - 900u; /* 预留收尾 HTML（表单/脚本）的空间 */
            break;
        }
    }
    used += (size_t)snprintf(
        s_portal_html + used, sizeof(s_portal_html) - used,
        "</select><label>Wi-Fi 密码</label>"
        "<input id=\"pwd\" type=\"password\" autocomplete=\"current-password\" "
        "placeholder=\"输入密码\">"
        "<button type=\"submit\">保存并重启</button></form>"
        "<small>保存后设备将在 1 秒内重启并连接该 Wi-Fi。若连接失败，重新上电会再次进入配网模式。</small>"
        "</div><script>"
        "document.getElementById('f').addEventListener('submit',async function(e){"
        "e.preventDefault();var s=document.getElementById('ssid').value;"
        "var p=document.getElementById('pwd').value;"
        "var r=await fetch('/configure',{method:'POST',headers:{'Content-Type':'application/json'},"
        "body:JSON.stringify({ssid:s,password:p})});"
        "alert(r.ok?'已保存，设备正在重启':'保存失败，请重试');"
        "});</script></body></html>");
}

static esp_err_t portal_root_handler(httpd_req_t *req)
{
    (void)req;
    httpd_resp_set_type(req, "text/html; charset=utf-8");
    return httpd_resp_send(req, s_portal_html, HTTPD_RESP_USE_STRLEN);
}

/** 从 JSON 中提取字符串字段（无第三方库的最小解析）。 */
bool wifi_setup_json_string(const char *json, const char *field, char *out, size_t cap)
{
    char pattern[32];
    const char *p;
    size_t used = 0;

    (void)snprintf(pattern, sizeof(pattern), "\"%s\"", field);
    p = strstr(json, pattern);
    if (p == NULL) {
        return false;
    }
    p = strchr(p + strlen(pattern), ':');
    if (p == NULL) {
        return false;
    }
    p = strchr(p, '"');
    if (p == NULL) {
        return false;
    }
    p++;
    while (*p != '\0' && *p != '"' && used + 1u < cap) {
        if (*p == '\\' && (p[1] == '"' || p[1] == '\\')) {
            p++;
        }
        out[used++] = *p++;
    }
    out[used] = '\0';
    return used > 0u;
}

static void restart_timer_cb(void *arg)
{
    (void)arg;
    ESP_LOGW(k_tag, "配网完成，重启设备");
    esp_restart();
}

void wifi_setup_schedule_restart(void)
{
    esp_timer_handle_t timer = NULL;
    const esp_timer_create_args_t args = {
        .callback = restart_timer_cb,
        .name = "prov_restart",
    };

    if (esp_timer_create(&args, &timer) == ESP_OK) {
        (void)esp_timer_start_once(timer, 1000000);
    }
}

static esp_err_t portal_configure_handler(httpd_req_t *req)
{
    char body[512];
    char ssid[33];
    char password[65];
    int received = httpd_req_recv(req, body, sizeof(body) - 1u);

    if (received <= 0) {
        (void)httpd_resp_send_err(req, HTTPD_400_BAD_REQUEST, "empty body");
        return ESP_FAIL;
    }
    body[received] = '\0';
    if (!wifi_setup_json_string(body, "ssid", ssid, sizeof(ssid))) {
        (void)httpd_resp_send_err(req, HTTPD_400_BAD_REQUEST, "ssid required");
        return ESP_FAIL;
    }
    if (!wifi_setup_json_string(body, "password", password, sizeof(password))) {
        password[0] = '\0';
    }
    if (!wifi_setup_save_credentials(ssid, password)) {
        (void)httpd_resp_send_err(req, HTTPD_500_INTERNAL_SERVER_ERROR, "nvs write failed");
        return ESP_FAIL;
    }
    ESP_LOGI(k_tag, "已保存 Wi-Fi 配置: ssid=%s", ssid);

    wifi_setup_schedule_restart();
    (void)httpd_resp_set_type(req, "application/json");
    return httpd_resp_sendstr(req, "{\"ok\":true}");
}

static esp_err_t portal_wildcard_handler(httpd_req_t *req)
{
    /* Captive Portal 探测（/generate_204 等）统一返回配网页 */
    return portal_root_handler(req);
}

static bool portal_start_http(void)
{
    httpd_config_t config = HTTPD_DEFAULT_CONFIG();
    httpd_uri_t root = {.uri = "/", .method = HTTP_GET, .handler = portal_root_handler};
    httpd_uri_t configure = {
        .uri = "/configure", .method = HTTP_POST, .handler = portal_configure_handler};
    httpd_uri_t wildcard = {.uri = "/*", .method = HTTP_GET, .handler = portal_wildcard_handler};

    config.uri_match_fn = httpd_uri_match_wildcard;
    config.max_uri_handlers = 6;
    if (httpd_start(&s_httpd, &config) != ESP_OK) {
        ESP_LOGE(k_tag, "HTTP 服务启动失败");
        return false;
    }
    (void)httpd_register_uri_handler(s_httpd, &configure);
    (void)httpd_register_uri_handler(s_httpd, &root);
    (void)httpd_register_uri_handler(s_httpd, &wildcard);
    return true;
}

/** 启动 AP + DNS 劫持 + HTTP 配网页。 */
wifi_setup_result_t wifi_setup_start_portal(const char *device_id)
{
    wifi_config_t ap_cfg;
    const char *suffix;
    size_t id_len = strlen(device_id);
    char ssid[33];

    suffix = (id_len > 4u) ? device_id + id_len - 4u : device_id;
    (void)snprintf(ssid, sizeof(ssid), WIFI_PORTAL_SSID_PREFIX "%s", suffix);

    /* 无凭据时 STA 分支未执行过，这里补做 esp_netif/esp_wifi 初始化 */
    if (!wifi_core_init()) {
        ESP_LOGE(k_tag, "Wi-Fi 初始化失败，无法启动 AP 配网");
        return WIFI_SETUP_ERROR;
    }
    (void)esp_wifi_stop();
    (void)esp_netif_create_default_wifi_sta();
    (void)esp_netif_create_default_wifi_ap();
    memset(&ap_cfg, 0, sizeof(ap_cfg));
    (void)strncpy((char *)ap_cfg.ap.ssid, ssid, sizeof(ap_cfg.ap.ssid) - 1u);
    ap_cfg.ap.ssid_len = (uint8_t)strlen(ssid);
    ap_cfg.ap.channel = 1;
    ap_cfg.ap.max_connection = 4;
    ap_cfg.ap.authmode = WIFI_AUTH_OPEN;

    /* APSTA：AP 供手机连接，STA 接口仅用于扫描附近 Wi-Fi，不发起连接 */
    (void)esp_wifi_set_mode(WIFI_MODE_APSTA);
    (void)esp_wifi_set_config(WIFI_IF_AP, &ap_cfg);
    if (esp_wifi_start() != ESP_OK) {
        ESP_LOGE(k_tag, "AP 启动失败");
        return WIFI_SETUP_ERROR;
    }
    ESP_LOGI(k_tag, "AP 配网已启动: SSID=%s, IP=%s, 打开浏览器访问 http://%s", ssid,
             WIFI_PORTAL_IP, WIFI_PORTAL_IP);

    build_portal_html(device_id);
    if (!portal_start_http()) {
        return WIFI_SETUP_ERROR;
    }
    if (xTaskCreate(dns_hijack_task, "dns_hijack", 3072, NULL, 4, NULL) != pdPASS) {
        ESP_LOGE(k_tag, "DNS 任务创建失败");
    }
    return WIFI_SETUP_PORTAL;
}

wifi_setup_result_t wifi_setup_boot(const char *device_id)
{
    if (device_id == NULL || device_id[0] == '\0') {
        return WIFI_SETUP_ERROR;
    }
    if (wifi_setup_connect_sta()) {
        return WIFI_SETUP_CONNECTED;
    }
    return wifi_setup_start_portal(device_id);
}
