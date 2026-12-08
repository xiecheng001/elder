/**
 * @file main.c
 * @brief 纯音频硬件自检固件（临时测试版本）——循环播放内嵌中文语音。
 *
 * 已屏蔽全部业务功能：按键、4G、NFC、MQTT、配网、LittleFS、正常录音上传流程均不初始化。
 * 每轮：
 *   1. 把 SD(GPIO4) 推挽拉高，使能功放；
 *   2. 从 DIN=GPIO3 播放内嵌的 16kHz 单声道语音 PCM；
 *   3. 间隔 3 秒后重复。
 *
 * 当前接线（仅接音频模块）：
 *   D0 (GPIO1) -> BCLK
 *   D1 (GPIO2) -> LRCLK / WS
 *   D2 (GPIO3) -> DIN（功放数据输入，MCU 输出）
 *   D3 (GPIO4) -> SD（功放使能，拉高有效）
 */

#include <stdbool.h>
#include <stdint.h>

#include "driver/gpio.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

#include "board/board_gpio.h"
#include "board/i2s_audio.h"
#include "voice_pcm.h"

#define TEST_GAP_MS 3000u
#define TEST_WRITE_CHUNK_SAMPLES 1024u

static const char *k_tag = "audio_test";

/** 推挽强驱动：用于给 SD 脚施加确定的高/低电平 */
static void pin_drive(int gpio_num, bool high)
{
    gpio_config_t cfg = {
        .pin_bit_mask = 1ULL << gpio_num,
        .mode = GPIO_MODE_OUTPUT,
        .pull_up_en = GPIO_PULLUP_DISABLE,
        .pull_down_en = GPIO_PULLDOWN_DISABLE,
        .intr_type = GPIO_INTR_DISABLE,
    };

    (void)gpio_config(&cfg);
    (void)gpio_set_level(gpio_num, high ? 1 : 0);
}

/**
 * @brief 通过指定 DOUT 引脚播放内嵌语音，播放完毕后销毁 TX 通道。
 */
static error_code_t test_play_voice(int dout_gpio)
{
    const uint32_t total = (uint32_t)kVoicePcmSamples;
    uint32_t offset = 0;

    i2s_audio_test_set_tx_dout(dout_gpio);
    ESP_LOGI(k_tag, "TEST: play voice, %u samples (%ums @%dHz)",
             (unsigned)total,
             (unsigned)((uint64_t)total * 1000u / (uint32_t)I2S_AUDIO_SAMPLE_RATE),
             (int)I2S_AUDIO_SAMPLE_RATE);

    while (offset < total) {
        uint32_t chunk = total - offset;
        error_code_t result;

        if (chunk > TEST_WRITE_CHUNK_SAMPLES) {
            chunk = TEST_WRITE_CHUNK_SAMPLES;
        }
        /* 首次调用会创建并使能 TX 通道（master, 16000Hz） */
        result = i2s_audio_write(&kVoicePcm[offset], chunk, 2000);
        if (result != ERROR_CODE_NONE) {
            ESP_LOGE(k_tag, "TEST: voice write failed: %d", (int)result);
            i2s_audio_deinit();
            return result;
        }
        offset += chunk;
    }

    /* 播放结束：禁用并销毁 TX 通道 */
    i2s_audio_deinit();
    ESP_LOGI(k_tag, "TEST: voice played");
    return ERROR_CODE_NONE;
}

void app_main(void)
{
    ESP_LOGI(k_tag, "==== pure audio test firmware (voice playback) ====");
    ESP_LOGI(k_tag, "wiring: D0/GPIO1=BCLK D1/GPIO2=WS D2/GPIO3=DIN D3/GPIO4=SD");

    if (i2s_audio_init() != ERROR_CODE_NONE) {
        ESP_LOGE(k_tag, "i2s audio init failed, halt");
        return;
    }

    while (true) {
        i2s_audio_deinit();
        pin_drive(BOARD_I2S_MIC_DIN_GPIO, true);
        ESP_LOGI(k_tag, "TEST: === voice playback: SD(GPIO4)=HIGH, DOUT=GPIO3 ===");
        (void)test_play_voice(BOARD_I2S_SPK_DOUT_GPIO);
        vTaskDelay(pdMS_TO_TICKS(TEST_GAP_MS));
    }
}
