#pragma once

/**
 * @file modem_4g.h
 * @brief 4G 模组抽象层（SubTask 7.11，E-08/E-11）。
 * @rule E-08 业务层不得直接拼接 AT 指令，AT 交互只在 comm/ 实现
 * @rule E-11 进入 PSM 后由模组维持网络，设备可深度睡眠
 * @rule G-12 凭据不硬编码，APN 从 NVS 配置读取
 *
 * 设备端为真实 Air780E 实现：UART1（TX=GPIO5/RX=GPIO6，115200）。
 * 核心板未引出 PWRKEY，模组上电自动开机：初始化 UART 后静默等待 4s，
 * 再发一次 AT 校验，失败才尝试软复位/硬件 RST。主机测试（HOST_TEST）强制走模拟分支，
 * 按真实流程打印 AT 步骤与状态迁移，可注入 log/delay 钩子。
 */

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "domain/error_codes.h"

/** 模组状态迁移：OFF -> POWERED -> DIALED -> PDP_ACTIVE -> PSM */
typedef enum {
    MODEM_4G_STATE_OFF = 0,
    MODEM_4G_STATE_POWERED = 1,
    MODEM_4G_STATE_DIALED = 2,
    MODEM_4G_STATE_PDP_ACTIVE = 3,
    MODEM_4G_STATE_PSM = 4,
} modem_4g_state_t;

/** 模组配置（APN 来自 NVS，禁止硬编码） */
typedef struct {
    char apn[33];
    char user[33];
    char password[33];
    uint8_t pdp_context_id;
    uint8_t power_key_gpio;
    int32_t uart_tx_gpio;
    int32_t uart_rx_gpio;
    uint32_t baud_rate;
} modem_4g_config_t;

/** 日志与延时钩子；为 NULL 时使用 ESP_LOG（设备）/静默（主机测试） */
typedef struct {
    void (*log_at)(void *ctx, const char *command, const char *response);
    void (*log_state)(void *ctx, modem_4g_state_t from, modem_4g_state_t to);
    void (*delay_ms)(void *ctx, uint32_t ms);
    void (*power_key)(void *ctx, int level); /**< 控制模组 PWRKEY 电平 */
    void *ctx;
} modem_4g_hooks_t;

typedef struct {
    modem_4g_config_t config;
    modem_4g_hooks_t hooks;
    modem_4g_state_t state;
    uint32_t at_error_count;
} modem_4g_t;

/** 初始化抽象层并校验配置（不改变模组状态，状态保持 OFF） */
error_code_t modem_4g_init(modem_4g_t *modem, const modem_4g_config_t *config, const modem_4g_hooks_t *hooks);

/** 等待模组自动开机（3~5s）后发一次 AT 握手；无 PWRKEY 操作 */
error_code_t modem_4g_power_on(modem_4g_t *modem);

/**
 * @brief 完整 4G 联网：CPIN -> CSQ -> CREG -> CGATT -> CSTT -> CIICR -> CIFSR。
 *        成功后状态为 PDP_ACTIVE；失败打印模块原始响应并返回 NETWORK。
 */
error_code_t modem_connect_network(modem_4g_t *modem);

/** AT 拨号 + PDP 激活（AT+CGDCONT / ATD*99***1#）；APN 非法返回参数错误 */
error_code_t modem_4g_dial(modem_4g_t *modem);

/** 进入 PSM（AT+CPSMS=1），成功后状态为 MODEM_4G_STATE_PSM */
error_code_t modem_4g_enter_psm(modem_4g_t *modem);

/** 查询当前状态；未初始化返回 MODEM_4G_STATE_OFF */
modem_4g_state_t modem_4g_get_status(const modem_4g_t *modem);

/** 软复位（AT+CFUN=1,1），状态回到 OFF 并递增错误计数清零 */
error_code_t modem_4g_reset(modem_4g_t *modem);

/** 状态名，用于日志与测试断言 */
const char *modem_4g_state_name(modem_4g_state_t state);

/* ---------------- MQTT（AT 指令） ---------------- */

/**
 * @brief 通过模组 AT 指令发布一条 MQTT 消息（QoS1 短连接）。
 *
 * 流程：MCONFIG -> MIPSTART -> MCONNECT -> MPUB -> MDISCONNECT。
 * broker/账号默认使用编译期宏（comm/modem_4g.c 内），后端对接时替换宏或改配置。
 *
 * @param topic        MQTT 主题，如 v1/devices/<deviceId>/events
 * @param json_payload 事件 JSON（内部会做 AT 字符串转义）
 * @return ERROR_CODE_NONE 收到 PUBACK/OK；ERROR_CODE_NETWORK 任一步失败
 */
error_code_t modem_mqtt_publish(const char *topic, const char *json_payload);

/* ---------------- HTTP 上传所需的 AT 原语 ---------------- */

/**
 * @brief 发送一条 AT 指令并等待期望响应（自动追加 CRLF）。
 * @param out 非 NULL 时拷贝完整响应（CR/LF 已替换为空格）
 */
bool modem_at_send(const char *cmd, const char *expect, uint32_t timeout_ms, char *out,
                   size_t out_size);

/** @brief 等待响应中出现 expect（用于 HTTPACTION 等 URC），不发送任何数据。 */
bool modem_at_wait_for(const char *expect, uint32_t timeout_ms, char *out, size_t out_size);

/** @brief 丢弃接收环形缓冲中的残留数据。 */
void modem_at_flush_input(void);

/** @brief 原始字节写入 UART（HTTPDATA 的文件体阶段）。 */
bool modem_at_write_raw(const void *data, size_t len);
