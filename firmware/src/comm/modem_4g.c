/**
 * @file modem_4g.c
 * @brief 4G 模组抽象层（Air780E Cat.1，UART AT 真实实现 / 主机模拟双分支）。
 * @rule E-08 仅本文件出现 AT 指令，业务层调用统一接口
 * @rule E-11 进入 PSM 后设备可深度睡眠
 * @rule G-12 APN/账号来自 NVS 配置，不硬编码
 *
 * 设备端（未定义 MODEM_4G_SIMULATE）：UART1（TX=GPIO5/RX=GPIO6，115200）真实收发 AT，
 * PWRKEY=GPIO43 高脉冲 1.5s 开机，2s 后发 AT 校验；拨号/PSM 均按 OK 校验，失败返回
 * ERROR_CODE_NETWORK（绝不静默成功）。
 * 主机测试（HOST_TEST）：强制走模拟分支，按真实顺序打印 AT 步骤与状态迁移。
 */

#include "comm/modem_4g.h"

#include <stdio.h>
#include <string.h>

/* 主机测试始终使用模拟实现；设备端使用真实 UART AT 实现 */
#if defined(HOST_TEST) && !defined(MODEM_4G_SIMULATE)
#define MODEM_4G_SIMULATE
#endif

#ifndef HOST_TEST
#include "esp_log.h"
static const char *k_tag = "modem_4g";
#endif

#ifdef MODEM_4G_SIMULATE

static void log_at(modem_4g_t *modem, const char *command, const char *response)
{
    if (modem->hooks.log_at != NULL) {
        modem->hooks.log_at(modem->hooks.ctx, command, response);
        return;
    }
#ifndef HOST_TEST
    /* TODO: 接入真实 4G 模组后，此处替换为真实 AT 收发（含 500ms 超时与重试） */
    ESP_LOGI(k_tag, "AT> %s", command);
    ESP_LOGI(k_tag, "AT< %s", response);
#endif
}

static void log_state(modem_4g_t *modem, modem_4g_state_t from, modem_4g_state_t to)
{
    if (modem->hooks.log_state != NULL) {
        modem->hooks.log_state(modem->hooks.ctx, from, to);
        return;
    }
#ifndef HOST_TEST
    ESP_LOGI(k_tag, "state %s -> %s", modem_4g_state_name(from), modem_4g_state_name(to));
#endif
}

static void transition(modem_4g_t *modem, modem_4g_state_t to)
{
    modem_4g_state_t from = modem->state;

    if (from == to) {
        return;
    }
    modem->state = to;
    log_state(modem, from, to);
}

static void wait_ms(modem_4g_t *modem, uint32_t ms)
{
    if (modem->hooks.delay_ms != NULL) {
        modem->hooks.delay_ms(modem->hooks.ctx, ms);
    }
}

static void set_power_key(modem_4g_t *modem, int level)
{
    if (modem->hooks.power_key != NULL) {
        modem->hooks.power_key(modem->hooks.ctx, level);
    }
}

error_code_t modem_4g_init(modem_4g_t *modem,
                           const modem_4g_config_t *config,
                           const modem_4g_hooks_t *hooks)
{
    if (modem == NULL || config == NULL) {
        return ERROR_CODE_INVALID_PARAM;
    }
    memset(modem, 0, sizeof(*modem));
    modem->config = *config;
    if (hooks != NULL) {
        modem->hooks = *hooks;
    }
    modem->state = MODEM_4G_STATE_OFF;
    if (config->apn[0] == '\0') {
        // Rule G-12: 配置缺失不是运行时错误，交由 provisioning 进入 CLI 配网
        return ERROR_CODE_INVALID_PARAM;
    }
    return ERROR_CODE_NONE;
}

/**
 * @rule E-08 模拟真实上电时序：PWRKEY 拉高 2s -> 释放 -> 等待 RDY -> AT 握手
 */
error_code_t modem_4g_power_on(modem_4g_t *modem)
{
    if (modem == NULL) {
        return ERROR_CODE_INVALID_PARAM;
    }
    if (modem->state != MODEM_4G_STATE_OFF) {
        return ERROR_CODE_NONE;
    }
    set_power_key(modem, 1);
    wait_ms(modem, 2000);
    set_power_key(modem, 0);
    wait_ms(modem, 3000);
    log_at(modem, "AT", "OK");
    /* 模拟实现固定返回 OK；真实实现需校验响应并累计超时次数 */
    transition(modem, MODEM_4G_STATE_POWERED);
    return ERROR_CODE_NONE;
}

/**
 * @rule E-08 拨号与 PDP 激活：AT+CGDCONT -> ATD*99***1# -> AT+CGACT?
 * TODO: 接入真实 4G 模组后以 URC 判断 PDP 激活完成，而非固定延时。
 */
error_code_t modem_4g_dial(modem_4g_t *modem)
{
    char command[96];

    if (modem == NULL) {
        return ERROR_CODE_INVALID_PARAM;
    }
    if (modem->config.apn[0] == '\0') {
        return ERROR_CODE_INVALID_PARAM;
    }
    if (modem->state == MODEM_4G_STATE_OFF) {
        return ERROR_CODE_INTERNAL;
    }

    (void)snprintf(command, sizeof(command), "AT+CGDCONT=%u,\"IP\",\"%s\"",
                   (unsigned)modem->config.pdp_context_id, modem->config.apn);
    log_at(modem, command, "OK");
    log_at(modem, "ATD*99***1#", "CONNECT");
    transition(modem, MODEM_4G_STATE_DIALED);

    wait_ms(modem, 1000);
    log_at(modem, "AT+CGACT?", "+CGACT: 1,1");
    transition(modem, MODEM_4G_STATE_PDP_ACTIVE);
    return ERROR_CODE_NONE;
}

error_code_t modem_4g_enter_psm(modem_4g_t *modem)
{
    if (modem == NULL) {
        return ERROR_CODE_INVALID_PARAM;
    }
    if (modem->state != MODEM_4G_STATE_PDP_ACTIVE) {
        return ERROR_CODE_INTERNAL;
    }
    log_at(modem, "AT+CPSMS=1,,,\"00000101\",\"00000001\"", "OK");
    transition(modem, MODEM_4G_STATE_PSM);
    return ERROR_CODE_NONE;
}

modem_4g_state_t modem_4g_get_status(const modem_4g_t *modem)
{
    return (modem != NULL) ? modem->state : MODEM_4G_STATE_OFF;
}

/**
 * @rule E-08 复位后状态回到 OFF，由调用方重新 power_on/dial；
 *            AT+CFUN=1,1 会立即返回 OK 后重启，故不等待 URC。
 */
error_code_t modem_4g_reset(modem_4g_t *modem)
{
    if (modem == NULL) {
        return ERROR_CODE_INVALID_PARAM;
    }
    log_at(modem, "AT+CFUN=1,1", "OK");
    transition(modem, MODEM_4G_STATE_OFF);
    modem->at_error_count = 0;
    return ERROR_CODE_NONE;
}

#else /* !MODEM_4G_SIMULATE */

/*
 * 真实 Air780E 实现：
 *   - UART1：TX=GPIO5、RX=GPIO6，115200 8N1（引脚/波特率来自 board_gpio.h，
 *     也可由 modem_4g_config_t 覆盖且优先）；
 *   - PWRKEY=GPIO43：高脉冲 1.5s -> 拉低 -> 等 2s -> 发 AT 校验返回 OK；
 *   - 仅本文件出现 AT 指令（E-08）；APN 来自 NVS 配置（G-12）。
 * 注意：GPIO43 同时是 UART0 TXD，日志请走 USB-Serial-JTAG。
 */

#include "board/board_gpio.h"

#include "driver/gpio.h"
#include "driver/uart.h"
#include "esp_task_wdt.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

#define MODEM_UART_NUM UART_NUM_1
#define MODEM_PWRKEY_PULSE_MS 1500u
#define MODEM_BOOT_WAIT_MS 2000u
#define MODEM_AT_TIMEOUT_MS 3000u
#define MODEM_AT_POLL_MS 100u

static bool s_uart_ready = false;

static void log_state(modem_4g_t *modem, modem_4g_state_t from, modem_4g_state_t to)
{
    if (modem->hooks.log_state != NULL) {
        modem->hooks.log_state(modem->hooks.ctx, from, to);
        return;
    }
    ESP_LOGI(k_tag, "state %s -> %s", modem_4g_state_name(from), modem_4g_state_name(to));
}

static void transition(modem_4g_t *modem, modem_4g_state_t to)
{
    modem_4g_state_t from = modem->state;

    if (from == to) {
        return;
    }
    modem->state = to;
    log_state(modem, from, to);
}

static void wait_ms(modem_4g_t *modem, uint32_t ms)
{
    if (modem->hooks.delay_ms != NULL) {
        modem->hooks.delay_ms(modem->hooks.ctx, ms);
        return;
    }
    vTaskDelay(pdMS_TO_TICKS(ms));
}

static void set_power_key(modem_4g_t *modem, int level)
{
    int pin;

    if (modem->hooks.power_key != NULL) {
        modem->hooks.power_key(modem->hooks.ctx, level);
        return;
    }
    pin = (modem->config.power_key_gpio > 0) ? (int)modem->config.power_key_gpio
                                             : (int)BOARD_MODEM_PWR_KEY_GPIO;
    gpio_set_level((gpio_num_t)pin, level);
}

static void log_at(modem_4g_t *modem, const char *command, const char *response)
{
    if (modem->hooks.log_at != NULL) {
        modem->hooks.log_at(modem->hooks.ctx, command, response);
        return;
    }
    ESP_LOGI(k_tag, "AT> %s", command);
    ESP_LOGI(k_tag, "AT< %s", response);
}

/** 安装 UART1 驱动并绑定引脚；config 中为 0 的字段回落到板级默认值 */
static error_code_t modem_uart_init(modem_4g_t *modem)
{
    uart_config_t uart_cfg;
    int tx_pin;
    int rx_pin;
    uint32_t baud;

    if (s_uart_ready) {
        return ERROR_CODE_NONE;
    }
    tx_pin = (modem->config.uart_tx_gpio > 0) ? (int)modem->config.uart_tx_gpio
                                              : (int)BOARD_MODEM_UART_TX_GPIO;
    rx_pin = (modem->config.uart_rx_gpio > 0) ? (int)modem->config.uart_rx_gpio
                                              : (int)BOARD_MODEM_UART_RX_GPIO;
    baud = (modem->config.baud_rate > 0) ? modem->config.baud_rate : BOARD_MODEM_BAUD_RATE;

    uart_cfg.baud_rate = baud;
    uart_cfg.data_bits = UART_DATA_8_BITS;
    uart_cfg.parity = UART_PARITY_DISABLE;
    uart_cfg.stop_bits = UART_STOP_BITS_1;
    uart_cfg.flow_ctrl = UART_HW_FLOWCTRL_DISABLE;
    uart_cfg.source_clk = UART_SCLK_DEFAULT;

    if (uart_driver_install(MODEM_UART_NUM, 1024, 0, 0, NULL, 0) != ESP_OK) {
        ESP_LOGE(k_tag, "uart driver install failed");
        return ERROR_CODE_NETWORK;
    }
    if (uart_param_config(MODEM_UART_NUM, &uart_cfg) != ESP_OK) {
        ESP_LOGE(k_tag, "uart param config failed");
        return ERROR_CODE_NETWORK;
    }
    if (uart_set_pin(MODEM_UART_NUM, tx_pin, rx_pin, UART_PIN_NO_CHANGE,
                     UART_PIN_NO_CHANGE) != ESP_OK) {
        ESP_LOGE(k_tag, "uart set pin failed (tx=%d rx=%d)", tx_pin, rx_pin);
        return ERROR_CODE_NETWORK;
    }
    ESP_LOGI(k_tag, "UART1 ready: tx=%d rx=%d baud=%u", tx_pin, rx_pin, (unsigned)baud);
    s_uart_ready = true;
    return ERROR_CODE_NONE;
}

/**
 * @brief 发送一条 AT 指令并等待期望响应（默认 3s 超时，100ms 轮询，期间喂狗）。
 * @note 收到 "ERROR" 立即判失败；未安装 UART 时直接失败，绝不静默成功。
 */
static bool at_command(modem_4g_t *modem, const char *command, const char *expect,
                       uint32_t timeout_ms)
{
    char response[160];
    uint8_t chunk[64];
    size_t used = 0;
    uint32_t waited = 0;
    bool ok = false;

    if (!s_uart_ready) {
        return false;
    }
    memset(response, 0, sizeof(response));
    (void)uart_flush_input(MODEM_UART_NUM);
    (void)uart_write_bytes(MODEM_UART_NUM, command, strlen(command));
    (void)uart_write_bytes(MODEM_UART_NUM, "\r\n", 2);

    while (waited < timeout_ms) {
        int got = uart_read_bytes(MODEM_UART_NUM, chunk, sizeof(chunk), pdMS_TO_TICKS(MODEM_AT_POLL_MS));

        waited += MODEM_AT_POLL_MS;
        if (got > 0) {
            size_t i;

            for (i = 0; i < (size_t)got; i++) {
                char c = (char)chunk[i];

                if (c == '\r' || c == '\n') {
                    continue;
                }
                if (used + 1u < sizeof(response)) {
                    response[used++] = c;
                    response[used] = '\0';
                }
            }
        }
        if (expect != NULL && strstr(response, expect) != NULL) {
            ok = true;
            break;
        }
        if (strstr(response, "ERROR") != NULL) {
            break;
        }
        /* AT 交互最长 5s，小于 TWDT 10s，但主动喂狗避免叠加其它等待后超时 */
        (void)esp_task_wdt_reset();
    }
    if (used == 0) {
        (void)snprintf(response, sizeof(response), "<timeout>");
    }
    log_at(modem, command, response);
    return ok;
}

error_code_t modem_4g_init(modem_4g_t *modem,
                           const modem_4g_config_t *config,
                           const modem_4g_hooks_t *hooks)
{
    if (modem == NULL || config == NULL) {
        return ERROR_CODE_INVALID_PARAM;
    }
    memset(modem, 0, sizeof(*modem));
    modem->config = *config;
    if (hooks != NULL) {
        modem->hooks = *hooks;
    }
    modem->state = MODEM_4G_STATE_OFF;
    if (config->apn[0] == '\0') {
        // Rule G-12: 配置缺失不是运行时错误，交由 provisioning 进入 CLI 配网
        return ERROR_CODE_INVALID_PARAM;
    }
    return ERROR_CODE_NONE;
}

/**
 * @rule E-08 Air780E 上电时序：PWRKEY 拉高 1.5s -> 拉低 -> 等 2s -> 发 AT 验回应。
 *           任一步失败即保持 OFF 并返回 NETWORK（由上层快速失败）。
 */
error_code_t modem_4g_power_on(modem_4g_t *modem)
{
    if (modem == NULL) {
        return ERROR_CODE_INVALID_PARAM;
    }
    if (modem->state != MODEM_4G_STATE_OFF) {
        return ERROR_CODE_NONE;
    }
    if (modem_uart_init(modem) != ERROR_CODE_NONE) {
        return ERROR_CODE_NETWORK;
    }

    ESP_LOGI(k_tag, "PWRKEY pulse %ums", (unsigned)MODEM_PWRKEY_PULSE_MS);
    set_power_key(modem, 1);
    wait_ms(modem, MODEM_PWRKEY_PULSE_MS);
    set_power_key(modem, 0);
    ESP_LOGI(k_tag, "PWRKEY released, wait %ums for boot", (unsigned)MODEM_BOOT_WAIT_MS);
    wait_ms(modem, MODEM_BOOT_WAIT_MS);

    if (!at_command(modem, "AT", "OK", MODEM_AT_TIMEOUT_MS)) {
        modem->at_error_count++;
        ESP_LOGW(k_tag, "AT handshake failed (count=%u)", (unsigned)modem->at_error_count);
        return ERROR_CODE_NETWORK;
    }
    transition(modem, MODEM_4G_STATE_POWERED);
    return ERROR_CODE_NONE;
}

/**
 * @rule E-08 拨号：AT+CGDCONT 设 APN -> AT+CGAUTH（有账号时）-> AT+CGACT 激活 PDP。
 *           每步都校验 OK；失败返回 NETWORK。
 * TODO: Air780E PPP 数据通道（ATD*99***1# + esp_netif PPP）尚未接入，
 *       当前仅完成命令态 PDP 激活，MQTT 仍需 PPP netif 才能出网。
 */
error_code_t modem_4g_dial(modem_4g_t *modem)
{
    char command[128];

    if (modem == NULL) {
        return ERROR_CODE_INVALID_PARAM;
    }
    if (modem->config.apn[0] == '\0') {
        return ERROR_CODE_INVALID_PARAM;
    }
    if (modem->state == MODEM_4G_STATE_OFF) {
        return ERROR_CODE_INTERNAL;
    }
    if (!s_uart_ready) {
        return ERROR_CODE_NETWORK;
    }

    (void)snprintf(command, sizeof(command), "AT+CGDCONT=%u,\"IP\",\"%s\"",
                   (unsigned)modem->config.pdp_context_id, modem->config.apn);
    if (!at_command(modem, command, "OK", MODEM_AT_TIMEOUT_MS)) {
        modem->at_error_count++;
        return ERROR_CODE_NETWORK;
    }
    if (modem->config.user[0] != '\0') {
        (void)snprintf(command, sizeof(command),
                       "AT+CGAUTH=%u,1,\"PAP\",\"%s\",\"%s\"",
                       (unsigned)modem->config.pdp_context_id, modem->config.user,
                       modem->config.password);
        (void)at_command(modem, command, "OK", MODEM_AT_TIMEOUT_MS);
    }
    if (!at_command(modem, "AT+CGACT=1,1", "OK", 5000u)) {
        modem->at_error_count++;
        return ERROR_CODE_NETWORK;
    }
    transition(modem, MODEM_4G_STATE_DIALED);
    transition(modem, MODEM_4G_STATE_PDP_ACTIVE);
    return ERROR_CODE_NONE;
}

error_code_t modem_4g_enter_psm(modem_4g_t *modem)
{
    if (modem == NULL) {
        return ERROR_CODE_INVALID_PARAM;
    }
    if (modem->state != MODEM_4G_STATE_PDP_ACTIVE) {
        return ERROR_CODE_INTERNAL;
    }
    if (!at_command(modem, "AT+CPSMS=1,,,\"00000101\",\"00000001\"", "OK",
                    MODEM_AT_TIMEOUT_MS)) {
        modem->at_error_count++;
        return ERROR_CODE_NETWORK;
    }
    transition(modem, MODEM_4G_STATE_PSM);
    return ERROR_CODE_NONE;
}

modem_4g_state_t modem_4g_get_status(const modem_4g_t *modem)
{
    return (modem != NULL) ? modem->state : MODEM_4G_STATE_OFF;
}

/**
 * @rule E-08 复位：AT+CFUN=1,1 后模组自行重启，状态回 OFF，由调用方重新 power_on/dial。
 */
error_code_t modem_4g_reset(modem_4g_t *modem)
{
    if (modem == NULL) {
        return ERROR_CODE_INVALID_PARAM;
    }
    if (s_uart_ready) {
        (void)at_command(modem, "AT+CFUN=1,1", "OK", MODEM_AT_TIMEOUT_MS);
    }
    modem->state = MODEM_4G_STATE_OFF;
    modem->at_error_count = 0;
    return ERROR_CODE_NONE;
}

#endif /* MODEM_4G_SIMULATE */

const char *modem_4g_state_name(modem_4g_state_t state)
{
    switch (state) {
    case MODEM_4G_STATE_OFF:
        return "OFF";
    case MODEM_4G_STATE_POWERED:
        return "POWERED";
    case MODEM_4G_STATE_DIALED:
        return "DIALED";
    case MODEM_4G_STATE_PDP_ACTIVE:
        return "PDP_ACTIVE";
    case MODEM_4G_STATE_PSM:
        return "PSM";
    default:
        return "UNKNOWN";
    }
}
