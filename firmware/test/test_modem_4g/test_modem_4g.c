/**
 * @file test_modem_4g.c
 * @brief 4G 抽象模拟实现的状态迁移顺序单测（SubTask 8.5）。
 */

#include <stdio.h>
#include <string.h>

#include "driver/modem_4g.h"
#include "unity.h"

typedef struct {
    modem_4g_state_t states[16];
    int state_count;
    char commands[16][128];
    int command_count;
} modem_spy_t;

static modem_spy_t spy;
static modem_4g_t modem;

static void spy_log_at(void *ctx, const char *command, const char *response)
{
    (void)ctx;
    (void)response;
    if (spy.command_count < 16) {
        (void)snprintf(spy.commands[spy.command_count], sizeof(spy.commands[0]), "%s", command);
        spy.command_count++;
    }
}

static void spy_log_state(void *ctx, modem_4g_state_t from, modem_4g_state_t to)
{
    (void)ctx;
    (void)from;
    if (spy.state_count < 16) {
        spy.states[spy.state_count++] = to;
    }
}

static void noop_delay(void *ctx, uint32_t ms) { (void)ctx; (void)ms; }
static void noop_power(void *ctx, int level) { (void)ctx; (void)level; }

static void setup_modem(const char *apn)
{
    modem_4g_config_t config;
    modem_4g_hooks_t hooks = {
        .log_at = spy_log_at,
        .log_state = spy_log_state,
        .delay_ms = noop_delay,
        .power_key = noop_power,
        .ctx = NULL,
    };

    memset(&spy, 0, sizeof(spy));
    memset(&config, 0, sizeof(config));
    (void)snprintf(config.apn, sizeof(config.apn), "%s", apn);
    config.pdp_context_id = 1;
    TEST_ASSERT_EQUAL_INT(ERROR_CODE_NONE, modem_4g_init(&modem, &config, &hooks));
}

static void test_success_sequence(void)
{
    setup_modem("cmnet");
    TEST_ASSERT_EQUAL_INT(MODEM_4G_STATE_OFF, (int)modem_4g_get_status(&modem));

    TEST_ASSERT_EQUAL_INT(ERROR_CODE_NONE, modem_4g_power_on(&modem));
    TEST_ASSERT_EQUAL_INT(MODEM_4G_STATE_POWERED, (int)modem_4g_get_status(&modem));

    TEST_ASSERT_EQUAL_INT(ERROR_CODE_NONE, modem_4g_dial(&modem));
    TEST_ASSERT_EQUAL_INT(MODEM_4G_STATE_PDP_ACTIVE, (int)modem_4g_get_status(&modem));

    TEST_ASSERT_EQUAL_INT(ERROR_CODE_NONE, modem_4g_enter_psm(&modem));
    TEST_ASSERT_EQUAL_INT(MODEM_4G_STATE_PSM, (int)modem_4g_get_status(&modem));

    TEST_ASSERT_EQUAL_INT(4, spy.state_count);
    TEST_ASSERT_EQUAL_INT(MODEM_4G_STATE_POWERED, (int)spy.states[0]);
    TEST_ASSERT_EQUAL_INT(MODEM_4G_STATE_DIALED, (int)spy.states[1]);
    TEST_ASSERT_EQUAL_INT(MODEM_4G_STATE_PDP_ACTIVE, (int)spy.states[2]);
    TEST_ASSERT_EQUAL_INT(MODEM_4G_STATE_PSM, (int)spy.states[3]);

    TEST_ASSERT_EQUAL_INT(ERROR_CODE_NONE, modem_4g_reset(&modem));
    TEST_ASSERT_EQUAL_INT(MODEM_4G_STATE_OFF, (int)modem_4g_get_status(&modem));
}

static void test_at_commands_order(void)
{
    setup_modem("cmnet");
    TEST_ASSERT_EQUAL_INT(ERROR_CODE_NONE, modem_4g_power_on(&modem));
    TEST_ASSERT_EQUAL_INT(ERROR_CODE_NONE, modem_4g_dial(&modem));
    TEST_ASSERT_EQUAL_INT(ERROR_CODE_NONE, modem_4g_enter_psm(&modem));

    TEST_ASSERT_TRUE(spy.command_count >= 5);
    TEST_ASSERT_EQUAL_STRING("AT", spy.commands[0]);
    TEST_ASSERT_NOT_NULL(strstr(spy.commands[1], "AT+CGDCONT"));
    TEST_ASSERT_NOT_NULL(strstr(spy.commands[1], "cmnet"));
    TEST_ASSERT_NOT_NULL(strstr(spy.commands[2], "ATD*99"));
    TEST_ASSERT_NOT_NULL(strstr(spy.commands[3], "AT+CGACT"));
    TEST_ASSERT_NOT_NULL(strstr(spy.commands[4], "AT+CPSMS=1"));
}

static void test_invalid_order_rejected(void)
{
    setup_modem("cmnet");
    TEST_ASSERT_EQUAL_INT(ERROR_CODE_INTERNAL, modem_4g_dial(&modem));
    TEST_ASSERT_EQUAL_INT(ERROR_CODE_INTERNAL, modem_4g_enter_psm(&modem));
    TEST_ASSERT_EQUAL_INT(ERROR_CODE_NONE, modem_4g_power_on(&modem));
    TEST_ASSERT_EQUAL_INT(ERROR_CODE_INTERNAL, modem_4g_enter_psm(&modem));
}

static void test_empty_apn_rejected(void)
{
    modem_4g_config_t config;
    modem_4g_hooks_t hooks;

    memset(&spy, 0, sizeof(spy));
    memset(&config, 0, sizeof(config));
    memset(&hooks, 0, sizeof(hooks));
    hooks.log_at = spy_log_at;
    hooks.log_state = spy_log_state;
    TEST_ASSERT_EQUAL_INT(ERROR_CODE_INVALID_PARAM, modem_4g_init(&modem, &config, &hooks));
}

static void test_state_names(void)
{
    TEST_ASSERT_EQUAL_STRING("OFF", modem_4g_state_name(MODEM_4G_STATE_OFF));
    TEST_ASSERT_EQUAL_STRING("POWERED", modem_4g_state_name(MODEM_4G_STATE_POWERED));
    TEST_ASSERT_EQUAL_STRING("DIALED", modem_4g_state_name(MODEM_4G_STATE_DIALED));
    TEST_ASSERT_EQUAL_STRING("PDP_ACTIVE", modem_4g_state_name(MODEM_4G_STATE_PDP_ACTIVE));
    TEST_ASSERT_EQUAL_STRING("PSM", modem_4g_state_name(MODEM_4G_STATE_PSM));
}

int main(void)
{
    UNITY_BEGIN();
    RUN_TEST(test_success_sequence);
    RUN_TEST(test_at_commands_order);
    RUN_TEST(test_invalid_order_rejected);
    RUN_TEST(test_empty_apn_rejected);
    RUN_TEST(test_state_names);
    return UNITY_END();
}
