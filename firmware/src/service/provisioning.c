/**
 * @file provisioning.c
 * @brief NVS 配网读取与串口 CLI 分支实现。
 * @rule E-25 设备 ID/固件版本从 NVS 读取
 * @rule G-12 凭据不硬编码、日志脱敏
 * @rule E-12 仅保存网络配置
 */

#include "service/provisioning.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#ifndef HOST_TEST
/* 关闭终端回显所需：ESP-IDF 下 stdin 由 UART VFS 提供 */
#include <sys/termios.h>
#include <unistd.h>

#include "driver/uart.h"
#include "driver/uart_vfs.h"
#endif

#ifndef PROVISIONING_DEFAULT_MQTT_HOST
/* 非密钥配置缺省值，可通过构建参数 -DPROVISIONING_DEFAULT_MQTT_HOST="..." 覆盖 */
#define PROVISIONING_DEFAULT_MQTT_HOST "mqtt.local"
#endif

#ifndef PROVISIONING_DEFAULT_FIRMWARE_VERSION
#define PROVISIONING_DEFAULT_FIRMWARE_VERSION "0.1.0"
#endif

static bool read_text(const provisioning_ports_t *ports,
                      const char *key,
                      char *out,
                      size_t cap,
                      bool *found)
{
    int result;

    if (out == NULL || cap == 0) {
        return false;
    }
    out[0] = '\0';
    *found = false;
    if (ports->nvs_get == NULL) {
        return true;
    }
    result = ports->nvs_get(ports->ctx, key, out, cap);
    if (result == 0) {
        *found = out[0] != '\0';
        return true;
    }
    if (result > 0) {
        /* 键不存在是正常状态（首次配网） */
        return true;
    }
    return false;
}

/**
 * @brief 读取必填文本；键不存在时再尝试旧固件键名，保证 OTA 升级后配置不丢。
 */
static bool read_text_with_legacy(const provisioning_ports_t *ports,
                                  const char *key,
                                  const char *legacy_key,
                                  char *out,
                                  size_t cap,
                                  bool *found)
{
    if (!read_text(ports, key, out, cap, found)) {
        return false;
    }
    if (!*found && legacy_key != NULL) {
        return read_text(ports, legacy_key, out, cap, found);
    }
    return true;
}

void provisioning_mask_secret(const char *secret, char *out, size_t cap)
{
    if (out == NULL || cap == 0) {
        return;
    }
    if (secret == NULL || secret[0] == '\0') {
        (void)snprintf(out, cap, "<empty>");
        return;
    }
    /* 不泄露长度：固定 5 个星号，只保留首字符用于人工核对 */
    (void)snprintf(out, cap, "%c*****", secret[0]);
}

error_code_t provisioning_load(const provisioning_ports_t *ports, provisioning_config_t *config)
{
    bool found = false;
    char value[96];

    if (ports == NULL || config == NULL) {
        return ERROR_CODE_INVALID_PARAM;
    }
    memset(config, 0, sizeof(*config));
    config->net.mqtt_port = PROVISIONING_DEFAULT_MQTT_PORT;
    config->net.kind = NET_TRANSPORT_WIFI;

    if (!read_text(ports, PROVISIONING_KEY_WIFI_SSID, config->net.wifi_ssid,
                   sizeof(config->net.wifi_ssid), &found)) {
        return ERROR_CODE_STORAGE;
    }
    if (!read_text_with_legacy(ports, PROVISIONING_KEY_WIFI_PASSWORD,
                               PROVISIONING_KEY_WIFI_PASSWORD_LEGACY,
                               config->net.wifi_password,
                               sizeof(config->net.wifi_password), &found)) {
        return ERROR_CODE_STORAGE;
    }
    if (!read_text_with_legacy(ports, PROVISIONING_KEY_MODEM_APN,
                               PROVISIONING_KEY_MODEM_APN_LEGACY, config->net.apn,
                               sizeof(config->net.apn), &found)) {
        return ERROR_CODE_STORAGE;
    }
    if (!read_text(ports, PROVISIONING_KEY_MQTT_URI, config->net.mqtt_uri,
                   sizeof(config->net.mqtt_uri), &found)) {
        return ERROR_CODE_STORAGE;
    }
    if (!read_text(ports, PROVISIONING_KEY_MQTT_HOST, config->net.mqtt_host,
                   sizeof(config->net.mqtt_host), &found)) {
        return ERROR_CODE_STORAGE;
    }
    if (!found) {
        (void)snprintf(config->net.mqtt_host, sizeof(config->net.mqtt_host), "%s",
                       PROVISIONING_DEFAULT_MQTT_HOST);
    }
    if (!read_text(ports, PROVISIONING_KEY_MQTT_USERNAME, config->net.mqtt_username,
                   sizeof(config->net.mqtt_username), &found)) {
        return ERROR_CODE_STORAGE;
    }
    /* 为什么：MQTT 密码同样属于凭据，只读入内存供 esp-mqtt 使用，绝不写日志 */
    if (!read_text(ports, PROVISIONING_KEY_MQTT_PASSWORD, config->net.mqtt_password,
                   sizeof(config->net.mqtt_password), &found)) {
        return ERROR_CODE_STORAGE;
    }

    if (read_text(ports, PROVISIONING_KEY_MQTT_PORT, value, sizeof(value), &found) && found) {
        unsigned long port = strtoul(value, NULL, 10);
        if (port == 0 || port > 65535ul) {
            return ERROR_CODE_INVALID_PARAM;
        }
        config->net.mqtt_port = (uint16_t)port;
    }

    if (read_text(ports, PROVISIONING_KEY_NET_TRANSPORT, value, sizeof(value), &found) && found) {
        config->net.kind = (strcmp(value, "MODEM_4G") == 0) ? NET_TRANSPORT_MODEM_4G
                                                            : NET_TRANSPORT_WIFI;
    }

    if (!read_text(ports, PROVISIONING_KEY_DEVICE_ID, config->net.device_id,
                   sizeof(config->net.device_id), &found)) {
        return ERROR_CODE_STORAGE;
    }

    if (!read_text(ports, PROVISIONING_KEY_FIRMWARE_VERSION, config->firmware_version,
                   sizeof(config->firmware_version), &found)) {
        return ERROR_CODE_STORAGE;
    }
    if (!found) {
        (void)snprintf(config->firmware_version, sizeof(config->firmware_version), "%s",
                       PROVISIONING_DEFAULT_FIRMWARE_VERSION);
    }

    /* 首次配网判定：Wi-Fi 必填；4G 模式还要求 APN。MQTT host 有非密钥默认值。 */
    if (config->net.wifi_ssid[0] == '\0' || config->net.wifi_password[0] == '\0') {
        return ERROR_CODE_INVALID_PARAM;
    }
    if (config->net.kind == NET_TRANSPORT_MODEM_4G && config->net.apn[0] == '\0') {
        return ERROR_CODE_INVALID_PARAM;
    }
    return ERROR_CODE_NONE;
}

/**
 * @brief 读取一行敏感输入（密码）。
 *
 * 为什么关闭回显：串口终端默认把输入原样回显，密码会被旁人看到，也可能被
 * 串口日志采集工具记录；读取期间清掉 ECHO，读完后立刻恢复原属性。
 * HOST_TEST 下不依赖 termios，直接走注入的 cli_read_line 桩，便于单测。
 */
#ifndef HOST_TEST
/**
 * @brief 确保控制台 UART 驱动已安装并切到驱动模式。
 *
 * 为什么必须先装驱动：uart_vfs_dev_use_driver() 会把 stdout 切到 uart_write_bytes()；
 * 若 uart_driver_install() 未执行，uart_write_bytes() 内部会用 ESP_LOGE 报
 * "uart driver error"，再次进入日志→UART 写→日志的递归，持锁且关中断，
 * 最终触发 Interrupt WDT timeout 并无限重启（本问题已在真机复现）。
 *
 * @return true 表示 termios 可用；false 表示降级为普通读取（保持回显，不崩溃）。
 */
static bool console_driver_ensure(void)
{
    static bool s_ready = false;

    if (s_ready) {
        return true;
    }
#if defined(CONFIG_ESP_CONSOLE_UART_NUM) && (CONFIG_ESP_CONSOLE_UART_NUM == 0)
    /* RX 缓冲供行读取；TX 为 0 表示阻塞发送，避免日志被截断 */
    if (uart_driver_install(UART_NUM_0, 256, 0, 0, NULL, 0) != ESP_OK) {
        return false;
    }
    uart_vfs_dev_use_driver(UART_NUM_0);
    s_ready = true;
    return true;
#else
    /* 控制台不是 UART0（如 USB Serial/JTAG）时 termios 不适用，直接降级 */
    return false;
#endif
}
#endif

static int read_secret_line(const provisioning_ports_t *ports, char *out, size_t cap)
{
    if (ports->cli_read_line == NULL) {
        return -1;
    }
#ifdef HOST_TEST
    return ports->cli_read_line(ports->ctx, out, cap);
#else
    {
        struct termios old_attr;
        struct termios noecho_attr;
        bool echo_disabled = false;
        bool termios_ready = console_driver_ensure();
        int result;

        if (termios_ready && tcgetattr(STDIN_FILENO, &old_attr) == 0) {
            noecho_attr = old_attr;
            noecho_attr.c_lflag &= ~(tcflag_t)ECHO;
            if (tcsetattr(STDIN_FILENO, TCSANOW, &noecho_attr) == 0) {
                echo_disabled = true;
            }
        }
        result = ports->cli_read_line(ports->ctx, out, cap);
        if (echo_disabled) {
            (void)tcsetattr(STDIN_FILENO, TCSANOW, &old_attr);
            /* 无回显时终端不会换行，补一个回车保持提示排版 */
            (void)fputs("\r\n", stdout);
        }
        return result;
    }
#endif
}

/**
 * @rule G-12 串口提示只输出脱敏值；密码输入后仅写 NVS，不回显、不入日志。
 * @rule E-25 写入后重启，保证 Wi-Fi/4G 栈以新配置重新初始化。
 */
static error_code_t run_cli(const provisioning_ports_t *ports, provisioning_config_t *config)
{
    char ssid[sizeof(config->net.wifi_ssid)];
    char password[sizeof(config->net.wifi_password)];
    char masked[16];
    char message[96];

    if (ports->cli_read_line == NULL || ports->nvs_set == NULL) {
        return ERROR_CODE_INVALID_PARAM;
    }
    if (ports->log != NULL) {
        ports->log(ports->ctx, "未找到配网配置，进入串口配网模式");
        ports->log(ports->ctx, "请输入 Wi-Fi SSID:");
    }
    if (ports->cli_read_line(ports->ctx, ssid, sizeof(ssid)) != 0 || ssid[0] == '\0') {
        return ERROR_CODE_INVALID_PARAM;
    }
    if (ports->log != NULL) {
        ports->log(ports->ctx, "请输入 Wi-Fi 密码（输入不回显）:");
    }
    if (read_secret_line(ports, password, sizeof(password)) != 0 || password[0] == '\0') {
        return ERROR_CODE_INVALID_PARAM;
    }

    if (ports->nvs_set(ports->ctx, PROVISIONING_KEY_WIFI_SSID, ssid) != 0 ||
        ports->nvs_set(ports->ctx, PROVISIONING_KEY_WIFI_PASSWORD, password) != 0) {
        return ERROR_CODE_STORAGE;
    }
    if (ports->nvs_set(ports->ctx, PROVISIONING_KEY_NET_TRANSPORT, "WIFI") != 0) {
        return ERROR_CODE_STORAGE;
    }

    (void)snprintf(config->net.wifi_ssid, sizeof(config->net.wifi_ssid), "%s", ssid);
    (void)snprintf(config->net.wifi_password, sizeof(config->net.wifi_password), "%s", password);
    config->net.kind = NET_TRANSPORT_WIFI;
    config->from_cli = true;

    if (ports->log != NULL) {
        provisioning_mask_secret(ssid, masked, sizeof(masked));
        (void)snprintf(message, sizeof(message), "已写入 NVS: SSID=%s，重启中", masked);
        ports->log(ports->ctx, message);
    }
    if (ports->reboot != NULL) {
        ports->reboot(ports->ctx);
    }
    return ERROR_CODE_NONE;
}

error_code_t provisioning_ensure_configured(const provisioning_ports_t *ports,
                                            provisioning_config_t *config,
                                            bool *out_entered_cli)
{
    error_code_t result;

    if (out_entered_cli != NULL) {
        *out_entered_cli = false;
    }
    result = provisioning_load(ports, config);
    if (result == ERROR_CODE_NONE) {
        return ERROR_CODE_NONE;
    }
    if (out_entered_cli != NULL) {
        *out_entered_cli = true;
    }
    return run_cli(ports, config);
}
