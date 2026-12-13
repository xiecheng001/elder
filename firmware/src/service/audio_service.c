/**
 * @file audio_service.c
 * @brief 音频服务实现：委托 driver/i2s_audio 与 service/prompt_player。
 * @rule E-08 仅本文件（及 driver）出现 I2S 细节，app 层只调 audio_service_*
 */

#include "service/audio_service.h"

#include "driver/board_gpio.h"
#include "driver/i2s_audio.h"
#include "service/prompt_player.h"

/* 人声判定阈值：16bit PCM 归一化 RMS 约 -38dBFS，低于此视为静音 */
#define AUDIO_VOICE_RMS_THRESHOLD 400

error_code_t audio_service_init(void)
{
    error_code_t result = i2s_audio_init();

    if (result != ERROR_CODE_NONE) {
        return result;
    }
    return prompt_player_init();
}

void audio_service_deinit(void)
{
    i2s_audio_deinit();
}

void audio_service_speaker_enable(bool on)
{
    board_speaker_enable(on);
}

error_code_t audio_service_prompt(call_prompt_t prompt)
{
    return prompt_player_play(prompt);
}

error_code_t audio_service_capture_begin(void)
{
    /* 麦克风与功放共板：录音前必须先关功放，避免把提示音尾音录进去 */
    board_speaker_enable(false);
    return i2s_audio_rx_enable(true);
}

error_code_t audio_service_capture_end(void)
{
    return i2s_audio_rx_enable(false);
}

error_code_t audio_service_read(int16_t *dst,
                                size_t capacity_samples,
                                size_t *out_samples,
                                uint32_t timeout_ms)
{
    return i2s_audio_read(dst, capacity_samples, out_samples, timeout_ms);
}

bool audio_service_has_voice(const int16_t *samples, size_t count)
{
    int64_t sum = 0;
    size_t i;
    int64_t mean;
    int64_t rms;

    if (samples == NULL || count == 0) {
        return false;
    }
    for (i = 0; i < count; i++) {
        sum += samples[i];
    }
    mean = sum / (int64_t)count;
    sum = 0;
    for (i = 0; i < count; i++) {
        int64_t delta = (int64_t)samples[i] - mean;

        sum += delta * delta;
    }
    rms = (int64_t)(sum / (int64_t)count);
    /* 整数平方根（牛顿迭代），避免引入 libm */
    if (rms <= 0) {
        return false;
    }
    {
        int64_t root = rms;

        while (root * root > rms) {
            root = (root + rms / root) / 2;
        }
        return root >= AUDIO_VOICE_RMS_THRESHOLD;
    }
}
