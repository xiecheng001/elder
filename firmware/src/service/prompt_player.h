#pragma once

/**
 * @file prompt_player.h
 * @brief 提示音播报：用合成音（不同频率/节奏的蜂鸣）映射固定提示集。
 * @rule E-31 固定语音提示集
 * @note 无外部音频资源时以蜂鸣音区分提示；后续接入 TTS 音频可替换 tone 表。
 */

#include <stdint.h>

#include "domain/call_flow.h"
#include "domain/error_codes.h"

/** 初始化（需先调用 i2s_audio_init） */
error_code_t prompt_player_init(void);

/** 播放一个提示（阻塞至播放完毕；不改变录音/上传流程的状态） */
error_code_t prompt_player_play(call_prompt_t prompt);

/** 自检：播放一段上行扫频，用于上电验证 MAX98357 与喇叭连通 */
error_code_t prompt_player_post(void);
