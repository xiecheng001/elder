/**
 * @file board_gpio.c
 * @brief 板级 GPIO 与电池采样实现（XIAO ESP32-S3 + 一体化音频板 + Y100E 4G）。
 * @rule E-10 4G 默认断电（本方案 DCDC 常开，无 EN），音频板常供
 * @rule E-01 按键低有效 + 内部上拉，按下为 0
 *
 * 引脚分配见 board_gpio.h；-1 的宏表示该功能本方案不接，相关操作空执行。
 */

#include "driver/board_gpio.h"

#include "esp_adc/adc_oneshot.h"
#include "esp_idf_version.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

#if BOARD_BATTERY_ADC_GPIO >= 0
static const char *k_tag = "board_gpio";
#endif
static adc_oneshot_unit_handle_t s_adc_handle = NULL;

error_code_t board_gpio_init(void)
{
    gpio_config_t button_cfg = {
        .pin_bit_mask = 1ULL << BOARD_BUTTON_GPIO,
        .mode = GPIO_MODE_INPUT,
        .pull_up_en = GPIO_PULLUP_ENABLE,
        .pull_down_en = GPIO_PULLDOWN_DISABLE,
        .intr_type = GPIO_INTR_DISABLE,
    };
    /* 输出控制脚：PWRKEY（本方案 -1，跳过）、SD、DTR、RST 未接线时不配置 */
    uint64_t out_mask = 0;
#if BOARD_MODEM_PWR_KEY_GPIO >= 0
    out_mask |= (1ULL << BOARD_MODEM_PWR_KEY_GPIO);
#endif
#if BOARD_SPK_SD_GPIO >= 0
    out_mask |= (1ULL << BOARD_SPK_SD_GPIO);
#endif
#if BOARD_MODEM_DTR_GPIO >= 0
    out_mask |= (1ULL << BOARD_MODEM_DTR_GPIO);
#endif
#if BOARD_MODEM_RST_GPIO >= 0
    out_mask |= (1ULL << BOARD_MODEM_RST_GPIO);
#endif
    gpio_config_t output_cfg = {
        .pin_bit_mask = out_mask,
        .mode = GPIO_MODE_OUTPUT,
        .pull_up_en = GPIO_PULLUP_DISABLE,
        .pull_down_en = GPIO_PULLDOWN_DISABLE,
        .intr_type = GPIO_INTR_DISABLE,
    };
#if BOARD_MODEM_RDY_GPIO >= 0
    gpio_config_t input_cfg = {
        .pin_bit_mask = 1ULL << BOARD_MODEM_RDY_GPIO,
        .mode = GPIO_MODE_INPUT,
        .pull_up_en = GPIO_PULLUP_DISABLE,
        .pull_down_en = GPIO_PULLDOWN_DISABLE,
        .intr_type = GPIO_INTR_DISABLE,
    };
#endif
#if BOARD_BATTERY_ADC_GPIO >= 0
    adc_oneshot_unit_init_cfg_t adc_unit_cfg = {
        .unit_id = ADC_UNIT_1,
    };
    adc_oneshot_chan_cfg_t adc_chan_cfg = {
#if ESP_IDF_VERSION_MAJOR >= 5
        .atten = ADC_ATTEN_DB_12,
#else
        .atten = ADC_ATTEN_DB_11,
#endif
        .bitwidth = ADC_BITWIDTH_DEFAULT,
    };
#endif

    if (gpio_config(&button_cfg) != ESP_OK || gpio_config(&output_cfg) != ESP_OK) {
        return ERROR_CODE_INTERNAL;
    }
#if BOARD_MODEM_RDY_GPIO >= 0
    if (gpio_config(&input_cfg) != ESP_OK) {
        return ERROR_CODE_INTERNAL;
    }
#endif
#if BOARD_MODEM_PWR_KEY_GPIO >= 0
    /* PWRKEY 低脉冲有效：空闲保持高，避免上电误触发开机（本方案未引出，跳过） */
    gpio_set_level(BOARD_MODEM_PWR_KEY_GPIO, 1);
#endif
#if BOARD_MODEM_RST_GPIO >= 0
    /* RST 空闲保持高（不复位） */
    gpio_set_level(BOARD_MODEM_RST_GPIO, 1);
#endif
#if BOARD_MODEM_DTR_GPIO >= 0
    /* DTR 低电平 = 保持唤醒，不允许模组休眠 */
    gpio_set_level(BOARD_MODEM_DTR_GPIO, 0);
#endif
#if BOARD_SPK_SD_GPIO >= 0
    /* 功放默认关闭，由 i2s_audio 在创建 TX 通道前拉高使能 */
    gpio_set_level(BOARD_SPK_SD_GPIO, 0);
#endif

#if BOARD_BATTERY_ADC_GPIO >= 0
    if (adc_oneshot_new_unit(&adc_unit_cfg, &s_adc_handle) == ESP_OK) {
        /* GPIO11 对应 ADC1_CHANNEL_7（如改接其它脚需同步改通道） */
        if (adc_oneshot_config_channel(s_adc_handle, ADC_CHANNEL_7, &adc_chan_cfg) != ESP_OK) {
            ESP_LOGW(k_tag, "battery adc channel config failed");
        }
    } else {
        ESP_LOGW(k_tag, "battery adc unit init failed");
    }
#endif
    return ERROR_CODE_NONE;
}

bool board_button_pressed(void)
{
    return gpio_get_level(BOARD_BUTTON_GPIO) == 0;
}

void board_speaker_enable(bool on)
{
#if BOARD_SPK_SD_GPIO >= 0
    /* MAX98357 SD_MODE 高有效：拉高使能功放，拉低进入 shutdown */
    gpio_set_level(BOARD_SPK_SD_GPIO, on ? 1 : 0);
#else
    (void)on;
#endif
}

void board_modem_power_enable(bool on)
{
#if BOARD_MODEM_PWR_KEY_GPIO >= 0
    /* PWRKEY 低有效：on=按下(拉低)，off=释放(拉高) */
    gpio_set_level(BOARD_MODEM_PWR_KEY_GPIO, on ? 0 : 1);
#else
    /* 核心板未引出 PWRKEY：上电自动开机，此处空操作 */
    (void)on;
#endif
}

void board_modem_reset(void)
{
#if BOARD_MODEM_RST_GPIO >= 0
    /* rst 低有效：拉低 200ms 后释放，模组重启 */
    gpio_set_level(BOARD_MODEM_RST_GPIO, 0);
    vTaskDelay(pdMS_TO_TICKS(200));
    gpio_set_level(BOARD_MODEM_RST_GPIO, 1);
#endif
}

void board_mic_power_enable(bool on)
{
    /* 音频板常供，无独立麦克风电源脚；保留接口兼容旧调用 */
    (void)on;
}

void board_nfc_power_enable(bool on)
{
    /* 实物无 NFC 读卡器；保留接口兼容旧调用 */
    (void)on;
}

uint16_t board_battery_read_mv(void)
{
    int raw = 0;

    if (s_adc_handle == NULL) {
        return 0;
    }
    if (adc_oneshot_read(s_adc_handle, ADC_CHANNEL_7, &raw) != ESP_OK) {
        return 0;
    }
    /* TODO: 使用 adc_cali 校准；此处按 12bit + 1/2 分压估算 */
    return (uint16_t)(((uint32_t)raw * BOARD_BATTERY_REF_MV * BOARD_BATTERY_DIVIDER_NUM) /
                      BOARD_BATTERY_ADC_MAX);
}
