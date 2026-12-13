/**
 * @file prompt_player.c
 * @brief 合成提示音播放（幂等、分块写 I2S TX）。
 * @rule E-31 固定提示音：不同提示用不同音高/重复次数区分
 *
 * 音量由 MAX98357 的 GAIN 引脚硬件决定，软件输出满幅 PCM（±12000）。
 * 每个「音」为固定频率方波/正弦，便于用耳朵区分请说/已取消/正在发送/电量低。
 */

#include "service/prompt_player.h"

#include <math.h>
#include <string.h>

#include "driver/board_gpio.h"
#include "driver/i2s_audio.h"
#include "freertos/FreeRTOS.h"

#define PROMPT_SAMPLE_RATE I2S_AUDIO_SAMPLE_RATE
#define PROMPT_CHUNK_SAMPLES 256
#define PROMPT_AMPLITUDE 12000

#ifndef M_PI
#define M_PI 3.14159265358979323846
#endif

error_code_t prompt_player_init(void)
{
    return ERROR_CODE_NONE;
}

/** 播放单音节：freq_hz 为 0 表示静音 */
static error_code_t play_tone(uint32_t freq_hz, uint32_t duration_ms)
{
    static int16_t buffer[PROMPT_CHUNK_SAMPLES];
    uint32_t total = (PROMPT_SAMPLE_RATE * duration_ms) / 1000u;
    uint32_t produced = 0;
    double phase = 0.0;
    double step = (freq_hz > 0)
                      ? (2.0 * M_PI * (double)freq_hz / (double)PROMPT_SAMPLE_RATE)
                      : 0.0;

    while (produced < total) {
        uint32_t count = total - produced;
        uint32_t i;

        if (count > PROMPT_CHUNK_SAMPLES) {
            count = PROMPT_CHUNK_SAMPLES;
        }
        for (i = 0; i < count; i++) {
            if (freq_hz == 0) {
                buffer[i] = 0;
            } else {
                buffer[i] = (int16_t)(sin(phase) * PROMPT_AMPLITUDE);
                phase += step;
                if (phase > 2.0 * M_PI) {
                    phase -= 2.0 * M_PI;
                }
            }
        }
        if (i2s_audio_write(buffer, count, 500) != ERROR_CODE_NONE) {
            return ERROR_CODE_AUDIO;
        }
        produced += count;
    }
    return ERROR_CODE_NONE;
}

error_code_t prompt_player_play(call_prompt_t prompt)
{
    error_code_t result = ERROR_CODE_NONE;

    board_speaker_enable(true);
    switch (prompt) {
    case CALL_PROMPT_PLEASE_SPEAK: /* 请说：上行三连音 */
        result |= play_tone(660, 120);
        result |= play_tone(0, 40);
        result |= play_tone(880, 120);
        result |= play_tone(0, 40);
        result |= play_tone(1046, 160);
        break;
    case CALL_PROMPT_CANCELLED: /* 已取消：下行两声 */
        result |= play_tone(880, 120);
        result |= play_tone(0, 40);
        result |= play_tone(660, 160);
        break;
    case CALL_PROMPT_RECORDED_SENDING: /* 已发送：上行两声 */
        result |= play_tone(660, 100);
        result |= play_tone(0, 30);
        result |= play_tone(990, 160);
        break;
    case CALL_PROMPT_LOW_BATTERY: /* 电量低：低频两短 */
        result |= play_tone(440, 100);
        result |= play_tone(0, 30);
        result |= play_tone(440, 100);
        break;
    case CALL_PROMPT_NETWORK_UNAVAILABLE: /* 网络不可用：下行三连 */
        result |= play_tone(600, 100);
        result |= play_tone(0, 30);
        result |= play_tone(500, 100);
        result |= play_tone(0, 30);
        result |= play_tone(400, 160);
        break;
    default:
        break;
    }
    /* 保持 TX 使能，SD 不关：静音后关闭 SD 由调用方在休眠前处理 */
    return result;
}

error_code_t prompt_player_post(void)
{
    char sweep_ok = 1;
    uint32_t freq;
    error_code_t result = ERROR_CODE_NONE;

    board_speaker_enable(true);
    for (freq = 500; freq <= 1500; freq += 100) {
        result |= play_tone(freq, 60);
        if (result != ERROR_CODE_NONE) {
            sweep_ok = 0;
            break;
        }
    }
    (void)sweep_ok;
    return result;
}
