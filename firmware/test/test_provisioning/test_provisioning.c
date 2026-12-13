/**
 * @file test_provisioning.c
 * @brief 配网单测：NVS 空配置进入 CLI、写入可读回、日志脱敏（SubTask 8.5）。
 */

#include <stdio.h>
#include <string.h>

#include "service/provisioning.h"
#include "unity.h"

#define KV_MAX 12
#define CLI_LINE_MAX 4
#define LOG_MAX 1024

typedef struct {
    char key[32];
    char value[96];
    bool used;
} kv_entry_t;

typedef struct {
    kv_entry_t entries[KV_MAX];
    const char *cli_lines[CLI_LINE_MAX];
    int cli_count;
    int cli_index;
    int cli_calls;
    int reboots;
    char log[LOG_MAX];
} fake_ctx_t;

static fake_ctx_t fake;
static provisioning_config_t config;

static kv_entry_t *find_entry(const char *key)
{
    int i;

    for (i = 0; i < KV_MAX; i++) {
        if (fake.entries[i].used && strcmp(fake.entries[i].key, key) == 0) {
            return &fake.entries[i];
        }
    }
    return NULL;
}

static int fake_get(void *ctx, const char *key, char *out, size_t cap)
{
    kv_entry_t *entry = find_entry(key);

    (void)ctx;
    if (entry == NULL) {
        return 1;
    }
    (void)snprintf(out, cap, "%s", entry->value);
    return 0;
}

static int fake_set(void *ctx, const char *key, const char *value)
{
    kv_entry_t *entry = find_entry(key);
    int i;

    (void)ctx;
    if (entry == NULL) {
        for (i = 0; i < KV_MAX; i++) {
            if (!fake.entries[i].used) {
                entry = &fake.entries[i];
                entry->used = true;
                (void)snprintf(entry->key, sizeof(entry->key), "%s", key);
                break;
            }
        }
    }
    if (entry == NULL) {
        return -1;
    }
    (void)snprintf(entry->value, sizeof(entry->value), "%s", value);
    return 0;
}

static int fake_cli(void *ctx, char *out, size_t cap)
{
    (void)ctx;
    fake.cli_calls++;
    if (fake.cli_index >= fake.cli_count) {
        return 1;
    }
    (void)snprintf(out, cap, "%s", fake.cli_lines[fake.cli_index]);
    fake.cli_index++;
    return 0;
}

static void fake_reboot(void *ctx)
{
    (void)ctx;
    fake.reboots++;
}

static void fake_log(void *ctx, const char *message)
{
    (void)ctx;
    if (strlen(fake.log) + strlen(message) + 2 < sizeof(fake.log)) {
        strcat(fake.log, message);
        strcat(fake.log, "\n");
    }
}

static provisioning_ports_t make_ports(void)
{
    provisioning_ports_t ports = {
        .nvs_get = fake_get,
        .nvs_set = fake_set,
        .cli_read_line = fake_cli,
        .reboot = fake_reboot,
        .log = fake_log,
        .ctx = NULL,
    };
    return ports;
}

static void reset_fake(void)
{
    memset(&fake, 0, sizeof(fake));
    memset(&config, 0, sizeof(config));
}

static void test_empty_nvs_enters_cli_and_persists(void)
{
    provisioning_ports_t ports;
    bool entered_cli = false;
    error_code_t result;

    reset_fake();
    fake.cli_lines[0] = "HomeWiFi";
    fake.cli_lines[1] = "secret123";
    fake.cli_count = 2;
    ports = make_ports();

    result = provisioning_ensure_configured(&ports, &config, &entered_cli);
    TEST_ASSERT_EQUAL_INT(ERROR_CODE_NONE, result);
    TEST_ASSERT_TRUE(entered_cli);
    TEST_ASSERT_EQUAL_INT(1, fake.reboots);
    TEST_ASSERT_TRUE(config.from_cli);
    TEST_ASSERT_EQUAL_STRING("HomeWiFi", config.net.wifi_ssid);
    TEST_ASSERT_EQUAL_STRING("secret123", config.net.wifi_password);

    /* 写入后再次读取必须成功（NVS 持久化） */
    TEST_ASSERT_EQUAL_INT(ERROR_CODE_NONE, provisioning_load(&ports, &config));
    TEST_ASSERT_EQUAL_STRING("HomeWiFi", config.net.wifi_ssid);
    TEST_ASSERT_EQUAL_STRING("secret123", config.net.wifi_password);
    TEST_ASSERT_EQUAL_INT(NET_TRANSPORT_WIFI, (int)config.net.kind);
    TEST_ASSERT_EQUAL_UINT16(PROVISIONING_DEFAULT_MQTT_PORT, config.net.mqtt_port);

    /* 日志脱敏：完整密码不得出现，SSID 仅保留首字符 */
    TEST_ASSERT_NULL(strstr(fake.log, "secret123"));
    TEST_ASSERT_NOT_NULL(strstr(fake.log, "H*****"));
    TEST_ASSERT_NOT_NULL(strstr(fake.log, "请输入 Wi-Fi SSID"));
    /* 密码读取必须走注入的 stdin 桩（HOST_TEST 不依赖 termios），且提示明确不回显 */
    TEST_ASSERT_EQUAL_INT(2, fake.cli_calls);
    TEST_ASSERT_NOT_NULL(strstr(fake.log, "不回显"));
}

static void test_mqtt_credentials_loaded_not_logged(void)
{
    provisioning_ports_t ports;
    bool entered_cli = true;

    reset_fake();
    (void)fake_set(NULL, PROVISIONING_KEY_WIFI_SSID, "wifi");
    (void)fake_set(NULL, PROVISIONING_KEY_WIFI_PASSWORD, "wifipass");
    (void)fake_set(NULL, PROVISIONING_KEY_MODEM_APN, "ctnet");
    (void)fake_set(NULL, PROVISIONING_KEY_MQTT_URI, "mqtts://broker.local:8883");
    (void)fake_set(NULL, PROVISIONING_KEY_MQTT_USERNAME, "device-user");
    (void)fake_set(NULL, PROVISIONING_KEY_MQTT_PASSWORD, "mqtt-secret");
    (void)fake_set(NULL, PROVISIONING_KEY_NET_TRANSPORT, "MODEM_4G");
    (void)fake_set(NULL, PROVISIONING_KEY_DEVICE_ID, "dev-002");
    ports = make_ports();

    TEST_ASSERT_EQUAL_INT(ERROR_CODE_NONE,
                          provisioning_ensure_configured(&ports, &config, &entered_cli));
    TEST_ASSERT_FALSE(entered_cli);
    TEST_ASSERT_EQUAL_STRING("mqtts://broker.local:8883", config.net.mqtt_uri);
    TEST_ASSERT_EQUAL_STRING("device-user", config.net.mqtt_username);
    TEST_ASSERT_EQUAL_STRING("mqtt-secret", config.net.mqtt_password);
    /* 凭据只入内存，日志中不得出现明文 */
    TEST_ASSERT_NULL(strstr(fake.log, "mqtt-secret"));
    TEST_ASSERT_NULL(strstr(fake.log, "wifipass"));
}

static void test_full_modem_config_load(void)
{
    provisioning_ports_t ports;
    bool entered_cli = true;

    reset_fake();
    (void)fake_set(NULL, PROVISIONING_KEY_WIFI_SSID, "wifi");
    (void)fake_set(NULL, PROVISIONING_KEY_WIFI_PASSWORD, "pass");
    (void)fake_set(NULL, PROVISIONING_KEY_MODEM_APN, "ctnet");
    (void)fake_set(NULL, PROVISIONING_KEY_MQTT_HOST, "broker.local");
    (void)fake_set(NULL, PROVISIONING_KEY_MQTT_PORT, "8883");
    (void)fake_set(NULL, PROVISIONING_KEY_NET_TRANSPORT, "MODEM_4G");
    (void)fake_set(NULL, PROVISIONING_KEY_DEVICE_ID, "dev-001");
    (void)fake_set(NULL, PROVISIONING_KEY_FIRMWARE_VERSION, "2.0.0");
    ports = make_ports();

    TEST_ASSERT_EQUAL_INT(ERROR_CODE_NONE, provisioning_ensure_configured(&ports, &config,
                                                                         &entered_cli));
    TEST_ASSERT_FALSE(entered_cli);
    TEST_ASSERT_EQUAL_INT(NET_TRANSPORT_MODEM_4G, (int)config.net.kind);
    TEST_ASSERT_EQUAL_STRING("ctnet", config.net.apn);
    TEST_ASSERT_EQUAL_STRING("broker.local", config.net.mqtt_host);
    TEST_ASSERT_EQUAL_UINT16(8883, config.net.mqtt_port);
    TEST_ASSERT_EQUAL_STRING("dev-001", config.net.device_id);
    TEST_ASSERT_EQUAL_STRING("2.0.0", config.firmware_version);
}

static void test_modem_missing_apn_rejected(void)
{
    provisioning_ports_t ports;

    reset_fake();
    (void)fake_set(NULL, PROVISIONING_KEY_WIFI_SSID, "wifi");
    (void)fake_set(NULL, PROVISIONING_KEY_WIFI_PASSWORD, "pass");
    (void)fake_set(NULL, PROVISIONING_KEY_NET_TRANSPORT, "MODEM_4G");
    ports = make_ports();

    TEST_ASSERT_EQUAL_INT(ERROR_CODE_INVALID_PARAM, provisioning_load(&ports, &config));
}

static void test_invalid_port_rejected(void)
{
    provisioning_ports_t ports;

    reset_fake();
    (void)fake_set(NULL, PROVISIONING_KEY_WIFI_SSID, "wifi");
    (void)fake_set(NULL, PROVISIONING_KEY_WIFI_PASSWORD, "pass");
    (void)fake_set(NULL, PROVISIONING_KEY_MQTT_PORT, "70000");
    ports = make_ports();

    TEST_ASSERT_EQUAL_INT(ERROR_CODE_INVALID_PARAM, provisioning_load(&ports, &config));
}

static void test_mask_secret(void)
{
    char masked[16];

    provisioning_mask_secret("secret123", masked, sizeof(masked));
    TEST_ASSERT_EQUAL_STRING("s*****", masked);
    provisioning_mask_secret("x", masked, sizeof(masked));
    TEST_ASSERT_EQUAL_STRING("x*****", masked);
    provisioning_mask_secret("", masked, sizeof(masked));
    TEST_ASSERT_EQUAL_STRING("<empty>", masked);
}

static void test_cli_empty_ssid_rejected(void)
{
    provisioning_ports_t ports;

    reset_fake();
    fake.cli_lines[0] = "";
    fake.cli_count = 1;
    ports = make_ports();

    TEST_ASSERT_EQUAL_INT(ERROR_CODE_INVALID_PARAM,
                          provisioning_ensure_configured(&ports, &config, NULL));
    TEST_ASSERT_EQUAL_INT(0, fake.reboots);
}

int main(void)
{
    UNITY_BEGIN();
    RUN_TEST(test_empty_nvs_enters_cli_and_persists);
    RUN_TEST(test_mqtt_credentials_loaded_not_logged);
    RUN_TEST(test_full_modem_config_load);
    RUN_TEST(test_modem_missing_apn_rejected);
    RUN_TEST(test_invalid_port_rejected);
    RUN_TEST(test_mask_secret);
    RUN_TEST(test_cli_empty_ssid_rejected);
    return UNITY_END();
}
