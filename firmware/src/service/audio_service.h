/**
 * @file audio_service.h
 * @brief 音频服务：I2S 采集/放音与提示音的统一门面（服务层）。
 * @rule E-08 业务层不直接操作 I2S/功放，统一走本接口
 * @rule E-31 固定语音提示集由 prompt_player 提供
 */

#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "domain/call_flow.h"
#include "domain/error_codes.h"

/** 初始化 I2S 与提示音数据（幂等） */
error_code_t audio_service_init(void);

/** 关闭 I2S 通道（低功耗/测试用） */
void audio_service_deinit(void);

/** 功放 SD_MODE 控制（MAX98357 高有效） */
void audio_service_speaker_enable(bool on);

/** 同步播报固定提示音（阻塞至播完，约 400~800ms） */
error_code_t audio_service_prompt(call_prompt_t prompt);

/** 开始采集：先关闭功放，再创建 I2S RX 通道 */
error_code_t audio_service_capture_begin(void);

/** 结束采集：销毁 I2S RX 通道 */
error_code_t audio_service_capture_end(void);

/** 读取 PCM（16kHz/16bit/单声道），目标样本数 320（20ms） */
error_code_t audio_service_read(int16_t *dst,
                                size_t capacity_samples,
                                size_t *out_samples,
                                uint32_t timeout_ms);

/**
 * @brief 简易端点检测：归一化 RMS 是否超过人声阈值。
 *        仅用于「8s 静音自动结束」判定，不做 ASR。
 */
bool audio_service_has_voice(const int16_t *samples, size_t count);
