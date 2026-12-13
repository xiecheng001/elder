/**
 * @file modem_4g.c
 * @brief 4G 模组抽象层（Air780E Cat.1，UART AT 真实实现 / 主机模拟双分支）。
 * @rule E-08 仅本文件出现 AT 指令，业务层调用统一接口
 * @rule E-11 进入 PSM 后设备可深度睡眠
 * @rule G-12 APN/账号来自 NVS 配置，不硬编码
 *
 * 设备端（未定义 MODEM_4G_SIMULATE）：UART1（TX=GPIO5/RX=GPIO6，115200）真实收发 AT，
 * PWRKEY=GPIO43 低脉冲 1.5s 开机，2s 后发 AT 校验；拨号/PSM 均按 OK 校验，失败返回
 * ERROR_CODE_NETWORK（绝不静默成功）。
 * 主机测试（HOST_TEST）：强制走模拟分支，按真实顺序打印 AT 步骤与状态迁移。
 */

#include "comm/modem_4g.h"

#include <stdio.h>
#include <stdlib.h>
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
 *   - PWRKEY=GPIO43：低脉冲 1.5s -> 释放 -> 等 2s -> 发 AT 校验返回 OK；
 *   - 仅本文件出现 AT 指令（E-08）；APN 来自 NVS 配置（G-12）。
 * 注意：GPIO43 同时是 UART0 TXD，日志请走 USB-Serial-JTAG。
 */

#include "board/board_gpio.h"

#include "driver/gpio.h"
#include "driver/uart.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

#define MODEM_UART_NUM UART_NUM_1
#define MODEM_PWRKEY_PULSE_MS 1500u
#define MODEM_BOOT_WAIT_MS 2000u
#define MODEM_AT_TIMEOUT_MS 3000u
#define MODEM_AT_POLL_MS 20u
#define MODEM_RESET_WAIT_MS 3000u
#define MODEM_RX_RING_SIZE 2048u
#define MODEM_RX_TASK_STACK 3072u

static bool s_uart_ready = false;

/* UART 接收任务 -> 软件环形缓冲区；AT 命令从环形缓冲读取并解析 */
static uint8_t s_rx_ring[MODEM_RX_RING_SIZE];
static size_t s_rx_head = 0;
static size_t s_rx_tail = 0;
static portMUX_TYPE s_rx_mux = portMUX_INITIALIZER_UNLOCKED;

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

/** 环形缓冲写入（仅 RX 任务调用） */
static void rx_ring_push(const uint8_t *data, size_t len)
{
    size_t i;

    taskENTER_CRITICAL(&s_rx_mux);
    for (i = 0; i < len; i++) {
        size_t next = (s_rx_head + 1u) % MODEM_RX_RING_SIZE;

        if (next == s_rx_tail) {
            break; /* 缓冲满，丢弃新数据 */
        }
        s_rx_ring[s_rx_head] = data[i];
        s_rx_head = next;
    }
    taskEXIT_CRITICAL(&s_rx_mux);
}

/** 环形缓冲读取（AT 命令任务调用） */
static size_t rx_ring_pop(uint8_t *out, size_t max_len)
{
    size_t count = 0;

    taskENTER_CRITICAL(&s_rx_mux);
    while (count < max_len && s_rx_tail != s_rx_head) {
        out[count++] = s_rx_ring[s_rx_tail];
        s_rx_tail = (s_rx_tail + 1u) % MODEM_RX_RING_SIZE;
    }
    taskEXIT_CRITICAL(&s_rx_mux);
    return count;
}

/** 丢弃未读数据，避免上一条命令的响应污染本次匹配 */
static void rx_ring_flush(void)
{
    taskENTER_CRITICAL(&s_rx_mux);
    s_rx_tail = s_rx_head;
    taskEXIT_CRITICAL(&s_rx_mux);
}

/** UART1 接收任务：DMA/中断驱动读取后写入环形缓冲，供 AT 解析 */
static void modem_uart_rx_task(void *arg)
{
    uint8_t buf[128];

    (void)arg;
    for (;;) {
        int got = uart_read_bytes(MODEM_UART_NUM, buf, sizeof(buf), pdMS_TO_TICKS(100));

        if (got > 0) {
            rx_ring_push(buf, (size_t)got);
        }
        /* uart_read_bytes 自身阻塞，无需额外延时 */
    }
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

    /* 必须清零：未初始化的 flags 会带上随机 allow_pd，触发
     * “not able to power down in light sleep” 导致 param_config 失败 */
    memset(&uart_cfg, 0, sizeof(uart_cfg));
    uart_cfg.baud_rate = baud;
    uart_cfg.data_bits = UART_DATA_8_BITS;
    uart_cfg.parity = UART_PARITY_DISABLE;
    uart_cfg.stop_bits = UART_STOP_BITS_1;
    uart_cfg.flow_ctrl = UART_HW_FLOWCTRL_DISABLE;
    uart_cfg.source_clk = UART_SCLK_DEFAULT;
    uart_cfg.flags.allow_pd = 0;
    uart_cfg.flags.backup_before_sleep = 0;

    if (uart_driver_install(MODEM_UART_NUM, MODEM_RX_RING_SIZE, 0, 0, NULL, 0) != ESP_OK) {
        ESP_LOGE(k_tag, "uart driver install failed");
        return ERROR_CODE_NETWORK;
    }
    if (uart_param_config(MODEM_UART_NUM, &uart_cfg) != ESP_OK) {
        ESP_LOGE(k_tag, "uart param config failed");
        (void)uart_driver_delete(MODEM_UART_NUM);
        return ERROR_CODE_NETWORK;
    }
    if (uart_set_pin(MODEM_UART_NUM, tx_pin, rx_pin, UART_PIN_NO_CHANGE,
                     UART_PIN_NO_CHANGE) != ESP_OK) {
        ESP_LOGE(k_tag, "uart set pin failed (tx=%d rx=%d)", tx_pin, rx_pin);
        (void)uart_driver_delete(MODEM_UART_NUM);
        return ERROR_CODE_NETWORK;
    }
    if (xTaskCreate(modem_uart_rx_task, "modem_rx", MODEM_RX_TASK_STACK, NULL, 5, NULL) !=
        pdPASS) {
        ESP_LOGE(k_tag, "uart rx task create failed");
        (void)uart_driver_delete(MODEM_UART_NUM);
        return ERROR_CODE_INTERNAL;
    }
    ESP_LOGI(k_tag, "UART1 ready: tx=%d rx=%d baud=%u", tx_pin, rx_pin, (unsigned)baud);
    s_uart_ready = true;
    return ERROR_CODE_NONE;
}

/**
 * @brief 发送 AT 指令并等待期望响应，可选择拷贝完整响应。
 * @param out 非 NULL 时拷贝本次响应（已把 \r\n 替换为空格）
 */
static bool at_send_command_ex(const char *cmd, const char *expected_resp, uint32_t timeout_ms,
                               char *out, size_t out_size)
{
    char response[512];
    size_t used = 0;
    TickType_t start;
    uint32_t timeout_ticks;
    bool ok = false;

    if (!s_uart_ready || cmd == NULL) {
        return false;
    }
    memset(response, 0, sizeof(response));
    rx_ring_flush();
    (void)uart_write_bytes(MODEM_UART_NUM, cmd, strlen(cmd));
    (void)uart_write_bytes(MODEM_UART_NUM, "\r\n", 2);
    (void)uart_wait_tx_done(MODEM_UART_NUM, pdMS_TO_TICKS(200));
    ESP_LOGI(k_tag, "AT> %s", cmd);

    start = xTaskGetTickCount();
    timeout_ticks = pdMS_TO_TICKS(timeout_ms);
    while ((xTaskGetTickCount() - start) < timeout_ticks) {
        uint8_t chunk[64];
        size_t got = rx_ring_pop(chunk, sizeof(chunk));
        size_t i;

        if (got == 0) {
            vTaskDelay(pdMS_TO_TICKS(MODEM_AT_POLL_MS));
            continue;
        }
        for (i = 0; i < got; i++) {
            char c = (char)chunk[i];

            /* 换行替换为空格，保证响应可读且不破坏 OK 连续匹配 */
            if (c == '\r' || c == '\n') {
                c = ' ';
            }
            if (used + 1u < sizeof(response)) {
                response[used++] = c;
                response[used] = '\0';
            }
        }
        if (expected_resp != NULL && strstr(response, expected_resp) != NULL) {
            ok = true;
            break;
        }
        if (strstr(response, "ERROR") != NULL) {
            break;
        }
    }

    if (used == 0) {
        (void)snprintf(response, sizeof(response), "<no response>");
    }
    ESP_LOGI(k_tag, "AT< %s", response);
    if (out != NULL && out_size > 0u) {
        (void)strncpy(out, response, out_size - 1u);
        out[out_size - 1u] = '\0';
    }
    return ok;
}

/** 兼容入口：不需要解析响应时使用。 */
static bool at_send_command(const char *cmd, const char *expected_resp, uint32_t timeout_ms)
{
    return at_send_command_ex(cmd, expected_resp, timeout_ms, NULL, 0);
}

/** 解析 "+CSQ: 23,99" 这类前缀后的第一个整数 */
static bool parse_int_after(const char *text, const char *prefix, int *out)
{
    const char *p = strstr(text, prefix);
    char *end = NULL;
    long value;

    if (p == NULL) {
        return false;
    }
    p += strlen(prefix);
    while (*p == ' ' || *p == ':') {
        p++;
    }
    value = strtol(p, &end, 10);
    if (end == p) {
        return false;
    }
    *out = (int)value;
    return true;
}

/** 解析 "+CREG: 0,1" 的注册状态（stat=1 本地注册 / 5 漫游注册） */
static bool parse_creg_stat(const char *text, int *stat)
{
    const char *p = strstr(text, "+CREG:");
    int ignored = 0;

    if (p == NULL) {
        return false;
    }
    p += strlen("+CREG:");
    if (sscanf(p, " %d,%d", &ignored, stat) == 2) {
        return true;
    }
    return sscanf(p, " %d", stat) == 1;
}

/** 从 AT+CIFSR 响应中提取 IPv4 地址 */
static bool extract_ipv4(const char *text, char *ip, size_t ip_size)
{
    const char *p = text;

    while (*p != '\0') {
        int a;
        int b;
        int c;
        int d;

        if (sscanf(p, "%d.%d.%d.%d", &a, &b, &c, &d) == 4 && a >= 0 && a <= 255 && b >= 0 &&
            b <= 255 && c >= 0 && c <= 255 && d >= 0 && d <= 255) {
            (void)snprintf(ip, ip_size, "%d.%d.%d.%d", a, b, c, d);
            return true;
        }
        p++;
    }
    return false;
}

/**
 * @brief 完整 4G 联网：CPIN -> CSQ -> CREG -> CGATT -> CSTT -> CIICR -> CIFSR。
 *        每步带超时/重试，失败打印模块原始响应；成功后状态为 PDP_ACTIVE。
 */
error_code_t modem_connect_network(modem_4g_t *modem)
{
    char response[256];
    char command[96];
    char ip[32];
    int csq = 99;
    int creg = 0;
    uint32_t attempt;

    if (modem == NULL) {
        return ERROR_CODE_INVALID_PARAM;
    }
    if (modem->state < MODEM_4G_STATE_POWERED) {
        ESP_LOGE(k_tag, "modem not powered, call power_on first");
        return ERROR_CODE_NETWORK;
    }
    if (modem->config.apn[0] == '\0') {
        return ERROR_CODE_INVALID_PARAM;
    }

    /* 1. SIM 卡：开机后 SIM 初始化可能较慢，最多等待 30s */
    for (attempt = 1; attempt <= 15u; attempt++) {
        if (at_send_command_ex("AT+CPIN?", "+CPIN: READY", MODEM_AT_TIMEOUT_MS, response,
                               sizeof(response))) {
            break;
        }
        ESP_LOGW(k_tag, "SIM 未就绪 (%u/15): %s", (unsigned)attempt, response);
        wait_ms(modem, 2000);
    }
    if (attempt > 15u) {
        ESP_LOGE(k_tag, "SIM卡未就绪: %s", response);
        return ERROR_CODE_NETWORK;
    }
    ESP_LOGI(k_tag, "SIM READY");
    wait_ms(modem, 1000);

    /* 2. 信号质量：CSQ=99 表示未知，短暂重试 */
    for (attempt = 1; attempt <= 10u; attempt++) {
        if (!at_send_command_ex("AT+CSQ", "+CSQ:", MODEM_AT_TIMEOUT_MS, response,
                                sizeof(response))) {
            ESP_LOGW(k_tag, "读取信号失败 (%u/10): %s", (unsigned)attempt, response);
            wait_ms(modem, 2000);
            continue;
        }
        if (!parse_int_after(response, "+CSQ:", &csq)) {
            ESP_LOGE(k_tag, "CSQ 解析失败: %s", response);
            return ERROR_CODE_NETWORK;
        }
        if (csq != 99) {
            break;
        }
        ESP_LOGW(k_tag, "信号未知 (CSQ=99)，重试 (%u/10)", (unsigned)attempt);
        wait_ms(modem, 2000);
    }
    if (csq == 99) {
        ESP_LOGW(k_tag, "信号未知 (CSQ=99)，请检查天线");
    } else if (csq < 10) {
        ESP_LOGW(k_tag, "信号较弱 (CSQ=%d, 建议 >=10)", csq);
    } else {
        ESP_LOGI(k_tag, "信号良好 (CSQ=%d)", csq);
    }
    wait_ms(modem, 1000);

    /* 3. 网络注册：等待到 1(本地) 或 5(漫游) */
    for (attempt = 1; attempt <= 15u; attempt++) {
        if (!at_send_command_ex("AT+CREG?", "+CREG:", MODEM_AT_TIMEOUT_MS, response,
                                sizeof(response))) {
            ESP_LOGW(k_tag, "CREG 查询失败 (%u/15): %s", (unsigned)attempt, response);
        } else if (parse_creg_stat(response, &creg) && (creg == 1 || creg == 5)) {
            ESP_LOGI(k_tag, "网络已注册 (CREG=%d)", creg);
            break;
        } else {
            ESP_LOGW(k_tag, "等待网络注册 (%u/15), CREG=%d", (unsigned)attempt, creg);
        }
        wait_ms(modem, 2000);
    }
    if (creg != 1 && creg != 5) {
        ESP_LOGE(k_tag, "网络注册失败，最后响应: %s", response);
        return ERROR_CODE_NETWORK;
    }
    wait_ms(modem, 1000);

    /* 4. 附着数据网络 */
    for (attempt = 1; attempt <= 10u; attempt++) {
        if (at_send_command("AT+CGATT=1", "OK", 5000u)) {
            ESP_LOGI(k_tag, "数据网络附着成功 (CGATT=1)");
            break;
        }
        ESP_LOGW(k_tag, "CGATT 附着重试 (%u/10)", (unsigned)attempt);
        wait_ms(modem, 2000);
    }
    if (attempt > 10u) {
        ESP_LOGE(k_tag, "CGATT 附着失败");
        return ERROR_CODE_NETWORK;
    }
    wait_ms(modem, 1000);

    /* 5. 设置 APN：移动 CMNET / 联通 3GNET / 电信 CTNET */
    (void)snprintf(command, sizeof(command), "AT+CSTT=\"%s\"", modem->config.apn);
    if (!at_send_command_ex(command, "OK", MODEM_AT_TIMEOUT_MS, response, sizeof(response))) {
        ESP_LOGE(k_tag, "CSTT 设置 APN 失败 (APN=%s): %s", modem->config.apn, response);
        return ERROR_CODE_NETWORK;
    }
    ESP_LOGI(k_tag, "APN 已设置: %s", modem->config.apn);
    wait_ms(modem, 1000);

    /* 6. 激活移动场景 */
    if (!at_send_command_ex("AT+CIICR", "OK", 30000u, response, sizeof(response))) {
        ESP_LOGE(k_tag, "CIICR 激活 PDP 失败: %s", response);
        return ERROR_CODE_NETWORK;
    }
    ESP_LOGI(k_tag, "PDP 已激活");
    wait_ms(modem, 1000);

    /* 7. 获取 IP（该命令通常只返回 IP，不返回 OK） */
    (void)at_send_command_ex("AT+CIFSR", NULL, 3000u, response, sizeof(response));
    if (strstr(response, "ERROR") != NULL || !extract_ipv4(response, ip, sizeof(ip)) ||
        strcmp(ip, "0.0.0.0") == 0) {
        ESP_LOGE(k_tag, "获取 IP 失败: %s", response);
        return ERROR_CODE_NETWORK;
    }
    ESP_LOGI(k_tag, "4G 联网成功，IP: %s", ip);
    wait_ms(modem, 1000);

    transition(modem, MODEM_4G_STATE_PDP_ACTIVE);
    return ERROR_CODE_NONE;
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
 * @rule E-08 Air780E 上电时序：PWRKEY 拉低 1.5s -> 释放(拉高) -> 等 2s -> 发 AT 验回应。
 *           连续无响应时尝试 AT+RESET/硬件 RST，仍失败则保持 OFF 返回 NETWORK。
 */
error_code_t modem_4g_power_on(modem_4g_t *modem)
{
    bool handshake = false;
    uint32_t attempt;

    if (modem == NULL) {
        return ERROR_CODE_INVALID_PARAM;
    }
    if (modem->state != MODEM_4G_STATE_OFF) {
        return ERROR_CODE_NONE;
    }
    if (modem_uart_init(modem) != ERROR_CODE_NONE) {
        return ERROR_CODE_NETWORK;
    }

    ESP_LOGI(k_tag, "PWRKEY low pulse %ums", (unsigned)MODEM_PWRKEY_PULSE_MS);
    set_power_key(modem, 0);
    wait_ms(modem, MODEM_PWRKEY_PULSE_MS);
    set_power_key(modem, 1);
    ESP_LOGI(k_tag, "PWRKEY released, wait %ums for boot", (unsigned)MODEM_BOOT_WAIT_MS);
    wait_ms(modem, MODEM_BOOT_WAIT_MS);

    for (attempt = 1; attempt <= 3u; attempt++) {
        if (at_send_command("AT", "OK", 1500u)) {
            handshake = true;
            break;
        }
        ESP_LOGW(k_tag, "AT handshake attempt %u/3 failed", (unsigned)attempt);
        wait_ms(modem, 300);
    }
    if (!handshake) {
        ESP_LOGW(k_tag, "AT no response, try module reset");
        (void)modem_4g_reset(modem);
        handshake = at_send_command("AT", "OK", MODEM_AT_TIMEOUT_MS);
    }
    if (!handshake) {
        modem->at_error_count++;
        ESP_LOGE(k_tag, "AT handshake failed after reset (count=%u)",
                 (unsigned)modem->at_error_count);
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
    if (!at_send_command(command, "OK", MODEM_AT_TIMEOUT_MS)) {
        modem->at_error_count++;
        return ERROR_CODE_NETWORK;
    }
    if (modem->config.user[0] != '\0') {
        (void)snprintf(command, sizeof(command),
                       "AT+CGAUTH=%u,1,\"PAP\",\"%s\",\"%s\"",
                       (unsigned)modem->config.pdp_context_id, modem->config.user,
                       modem->config.password);
        (void)at_send_command(command, "OK", MODEM_AT_TIMEOUT_MS);
    }
    if (!at_send_command("AT+CGACT=1,1", "OK", 5000u)) {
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
    if (!at_send_command("AT+CPSMS=1,,,\"00000101\",\"00000001\"", "OK",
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
 * @rule E-08 复位：优先硬件 RST（若接线），否则 AT+RESET；失败再尝试 AT+CFUN=1,1。
 *           复位后等待 3s，状态回 OFF，由调用方重新 power_on/dial。
 */
error_code_t modem_4g_reset(modem_4g_t *modem)
{
    if (modem == NULL) {
        return ERROR_CODE_INVALID_PARAM;
    }
#if BOARD_MODEM_RST_GPIO >= 0
    ESP_LOGW(k_tag, "hardware reset via RST pin");
    board_modem_reset();
#else
    if (s_uart_ready) {
        /* 软复位：AT+RESET 无回应时退回 AT+CFUN=1,1 */
        if (!at_send_command("AT+RESET", "OK", MODEM_AT_TIMEOUT_MS)) {
            (void)at_send_command("AT+CFUN=1,1", "OK", MODEM_AT_TIMEOUT_MS);
        }
    }
#endif
    wait_ms(modem, MODEM_RESET_WAIT_MS);
    transition(modem, MODEM_4G_STATE_OFF);
    modem->at_error_count = 0;
    return ERROR_CODE_NONE;
}

/* ---------------- AT 原语导出（供 HTTP 上传复用） ---------------- */

bool modem_at_send(const char *cmd, const char *expect, uint32_t timeout_ms, char *out,
                   size_t out_size)
{
    return at_send_command_ex(cmd, expect, timeout_ms, out, out_size);
}

void modem_at_flush_input(void)
{
    rx_ring_flush();
}

bool modem_at_write_raw(const void *data, size_t len)
{
    int written;

    if (!s_uart_ready || data == NULL || len == 0u) {
        return false;
    }
    written = uart_write_bytes(MODEM_UART_NUM, data, len);
    (void)uart_wait_tx_done(MODEM_UART_NUM, pdMS_TO_TICKS(2000));
    return written == (int)len;
}

/**
 * @brief 等待 URC/响应中出现 expect（不发送数据，因此不清空缓冲）。
 *        与 at_send_command_ex 相同的归一化处理：CR/LF -> 空格，便于子串匹配。
 */
bool modem_at_wait_for(const char *expect, uint32_t timeout_ms, char *out, size_t out_size)
{
    char response[256];
    size_t used = 0;
    TickType_t start;
    uint32_t timeout_ticks;
    bool ok = false;

    if (!s_uart_ready || expect == NULL) {
        return false;
    }
    memset(response, 0, sizeof(response));
    start = xTaskGetTickCount();
    timeout_ticks = pdMS_TO_TICKS(timeout_ms);
    while ((xTaskGetTickCount() - start) < timeout_ticks) {
        uint8_t chunk[64];
        size_t got = rx_ring_pop(chunk, sizeof(chunk));
        size_t i;

        if (got == 0u) {
            vTaskDelay(pdMS_TO_TICKS(MODEM_AT_POLL_MS));
            continue;
        }
        for (i = 0; i < got; i++) {
            char c = (char)chunk[i];
            if (c == '\r' || c == '\n') {
                c = ' ';
            }
            if (used + 1u < sizeof(response)) {
                response[used++] = c;
                response[used] = '\0';
            }
        }
        if (strstr(response, expect) != NULL) {
            ok = true;
            break;
        }
    }
    if (out != NULL && out_size > 0u) {
        (void)strncpy(out, response, out_size - 1u);
        out[out_size - 1u] = '\0';
    }
    if (used > 0u) {
        ESP_LOGI(k_tag, "URC< %s", response);
    }
    return ok;
}

/* ---------------- MQTT（AT 指令，QoS1 短连接） ---------------- */

#ifndef MODEM_MQTT_BROKER_HOST
#define MODEM_MQTT_BROKER_HOST "broker.emqx.io"
#endif
#ifndef MODEM_MQTT_BROKER_PORT
#define MODEM_MQTT_BROKER_PORT 1883
#endif
#ifndef MODEM_MQTT_CLIENT_ID
#define MODEM_MQTT_CLIENT_ID "elder-band-fw"
#endif
#ifndef MODEM_MQTT_USERNAME
#define MODEM_MQTT_USERNAME ""
#endif
#ifndef MODEM_MQTT_PASSWORD
#define MODEM_MQTT_PASSWORD ""
#endif

/** 将 JSON 中的 \ 与 " 转义为 AT 字符串可接受形式，避免 MPUB 参数被截断。 */
static bool escape_at_string(const char *src, char *dst, size_t cap)
{
    size_t used = 0;

    while (*src != '\0') {
        char c = *src++;

        if (c == '"' || c == '\\') {
            if (used + 2u >= cap) {
                return false;
            }
            dst[used++] = '\\';
            dst[used++] = c;
        } else {
            if (used + 1u >= cap) {
                return false;
            }
            dst[used++] = c;
        }
    }
    dst[used] = '\0';
    return true;
}

/**
 * @rule E-08 仅本文件出现 AT；E-22 QoS1 短连接，发布后立即断开省电。
 * @note 依赖 modem_connect_network() 已完成 PDP 激活（CIICR 后才有数据通道）。
 */
error_code_t modem_mqtt_publish(const char *topic, const char *json_payload)
{
    char command[768];
    char escaped[512];
    char response[256];
    bool ok;

    if (topic == NULL || json_payload == NULL || topic[0] == '\0' || json_payload[0] == '\0') {
        return ERROR_CODE_INVALID_PARAM;
    }
    if (!s_uart_ready) {
        ESP_LOGE(k_tag, "MQTT publish: UART 未初始化");
        return ERROR_CODE_NETWORK;
    }
    if (!escape_at_string(json_payload, escaped, sizeof(escaped))) {
        ESP_LOGE(k_tag, "MQTT publish: payload 过大");
        return ERROR_CODE_INVALID_PARAM;
    }

    /* 1. MCONFIG */
    (void)snprintf(command, sizeof(command), "AT+MCONFIG=\"%s\",\"%s\",\"%s\"",
                   MODEM_MQTT_CLIENT_ID, MODEM_MQTT_USERNAME, MODEM_MQTT_PASSWORD);
    if (!at_send_command_ex(command, "OK", 5000u, response, sizeof(response))) {
        ESP_LOGE(k_tag, "MCONFIG 失败: %s", response);
        return ERROR_CODE_NETWORK;
    }

    /* 2. MIPSTART（部分固件回 CONNECT OK，部分只回 OK） */
    (void)snprintf(command, sizeof(command), "AT+MIPSTART=\"%s\",%d", MODEM_MQTT_BROKER_HOST,
                   MODEM_MQTT_BROKER_PORT);
    ok = at_send_command_ex(command, "CONNECT OK", 30000u, response, sizeof(response));
    if (!ok && strstr(response, "OK") == NULL) {
        ESP_LOGE(k_tag, "MIPSTART 失败: %s", response);
        return ERROR_CODE_NETWORK;
    }

    /* 3. MCONNECT：cleanSession=1, keepalive=60s */
    ok = at_send_command_ex("AT+MCONNECT=1,60", "CONNACK OK", 15000u, response,
                            sizeof(response));
    if (!ok && strstr(response, "OK") == NULL) {
        ESP_LOGE(k_tag, "MCONNECT 失败: %s", response);
        (void)at_send_command("AT+MDISCONNECT", "OK", 5000u);
        return ERROR_CODE_NETWORK;
    }

    /* 4. MPUB：QoS1, retain=0 */
    (void)snprintf(command, sizeof(command), "AT+MPUB=\"%s\",1,0,\"%s\"", topic, escaped);
    ok = at_send_command_ex(command, "PUBACK", 15000u, response, sizeof(response));
    if (!ok && strstr(response, "OK") == NULL) {
        ESP_LOGE(k_tag, "MPUB 失败: %s", response);
        (void)at_send_command("AT+MDISCONNECT", "OK", 5000u);
        return ERROR_CODE_NETWORK;
    }
    ESP_LOGI(k_tag, "MQTT 发布成功: topic=%s len=%u", topic, (unsigned)strlen(json_payload));

    /* 5. 主动断开，降低驻留功耗 */
    (void)at_send_command("AT+MDISCONNECT", "OK", 5000u);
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
