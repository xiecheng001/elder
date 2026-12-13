#pragma once

/**
 * @file i2s_audio.h
 * @brief I2S 音频总线：ICS-43434 采集(RX) + MAX98357 放音(TX) 共用引脚、分时复用。
 * @rule E-27 采集/播放采样率固定 16kHz；I2S slot 为 32bit
 *            （ICS-43434 24bit 左对齐，读取时右移 16 位得到 int16 PCM）
 * @rule E-07 热路径零 malloc：DMA 与读取缓冲均静态/预分配
 *
 * 单条 I2S 总线（I2S_NUM_0）：
 *   BCLK/WS 由 ESP32-S3 输出，ICS-43434 与 MAX98357 均作从设备。
 *   RX 数据线：ICS-43434 SD  -> MCU DIN
 *   TX 数据线：MCU DOUT      -> MAX98357 DIN
 * 播报与录音不同时进行：谁使用谁创建通道并作为 master，避免 TX 被降级为 slave
 * 后因缺少 RX 时钟而写入失败。
 */

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "app/error_codes.h"

/** 20ms = 320 samples @16kHz */
#define I2S_AUDIO_FRAME_SAMPLES 320
#define I2S_AUDIO_DMA_DESC_NUM 4
#define I2S_AUDIO_DMA_FRAME_NUM I2S_AUDIO_FRAME_SAMPLES
#define I2S_AUDIO_SAMPLE_RATE 16000

/** 初始化全双工 I2S 总线（若不使用某方向，仅用对应接口即可） */
error_code_t i2s_audio_init(void);

/** 彻底释放 I2S 通道（深睡前调用） */
void i2s_audio_deinit(void);

/* ---------------- RX：ICS-43434 采集 ---------------- */

/** 使能/关闭 RX 通道（录音窗口内使能，其余关闭省电） */
error_code_t i2s_audio_rx_enable(bool on);

/**
 * @brief 测试专用：以立体声方式使能/关闭 RX，数据按 L/R 交错返回。
 * @note 用于判断麦克风数据实际落在左声道还是右声道；正常业务请用 i2s_audio_rx_enable()。
 */
error_code_t i2s_audio_rx_enable_stereo(bool on);

/** 测试专用：覆盖下一次创建 TX 通道时使用的 DOUT 引脚（传 -1 恢复默认 GPIO3） */
void i2s_audio_test_set_tx_dout(int gpio_num);

/** 测试专用：覆盖下一次创建 RX 通道时使用的 DIN 引脚（传 -1 恢复默认 GPIO4） */
void i2s_audio_test_set_rx_din(int gpio_num);

/**
 * @brief 读取 PCM 采样（内部按 32bit slot 读取，右移 16 位转成 int16）。
 * @param dst 目标缓冲（int16 单声道）
 * @param capacity_samples 目标容量（采样数）
 * @param out_samples 实际读取采样数
 * @param timeout_ms 等待 DMA 的超时
 */
error_code_t i2s_audio_read(int16_t *dst,
                            size_t capacity_samples,
                            size_t *out_samples,
                            uint32_t timeout_ms);

/* ---------------- TX：MAX98357 放音 ---------------- */

/** 直接写入一段 PCM（int16 单声道 16kHz），内部扩展为 32bit slot 后写入 */
error_code_t i2s_audio_write(const int16_t *samples,
                             size_t sample_count,
                             uint32_t timeout_ms);
