#pragma once

/**
 * @file modem_4g.h
 * @brief 4G 模组抽象层（SubTask 7.11，E-08/E-11）。
 * @rule E-08 业务层不得直接拼接 AT 指令，AT 交互只在 comm/ 实现
 * @rule E-11 进入 PSM 后由模组维持网络，设备可深度睡眠
 * @rule G-12 凭据不硬编码，APN 从 NVS 配置读取
 *
 * 设备端为真实 Air780E 实现：UART1（TX=GPIO5/RX=GPIO6，115200）+ PWRKEY(GPIO43)
 * 高脉冲 1.5s 开机，2s 后发 AT 校验连通性。主机测试（HOST_TEST）强制走模拟分支，
 * 按真实流程打印 AT 步骤与状态迁移，可注入 log/delay 钩子。
 */

#include <stdint.h>

#include "app/error_codes.h"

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

/** 拉 PWRKEY 上电并等待 AT 就绪（模拟实现打印步骤） */
error_code_t modem_4g_power_on(modem_4g_t *modem);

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
