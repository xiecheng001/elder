#pragma once

/**
 * @file recorder.h
 * @brief ICS-43434 PCM -> libopus 实时编码 -> LittleFS 分片（SubTask 7.4/7.5）。
 * @rule E-27 20ms 帧、24kbps、complexity=3、VBR 关闭、丢包率 5%
 * @rule E-29 每 30s 或 1500 packet 切分片
 * @rule C-09 分片为 [uint16 length][packet] 流，manifest.json 记录清单
 * @rule E-07 编码器录音期创建/销毁，热路径零 malloc
 *
 * 仅设备编译（依赖 PSRAM、LittleFS、libopus），不参与 host 单元测试。
 */

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "domain/error_codes.h"

#define RECORDER_PSRAM_RING_BYTES (256u * 1024u)
#define RECORDER_SAMPLE_RATE 16000u
#define RECORDER_CHANNELS 1u
#define RECORDER_FRAME_SAMPLES 320u
#define RECORDER_BITRATE 24000u
#define RECORDER_COMPLEXITY 3u
#define RECORDER_PACKET_LOSS_PERC 5u
#define RECORDER_CHUNK_PACKETS 1500u
#define RECORDER_CHUNK_MS 30000u
#define RECORDER_MAX_CHUNKS 32u
#define RECORDER_MAX_PACKET_BYTES 512u
#define RECORDER_MANIFEST_MAX_BYTES 1024u
/* 攒够 10 帧（200ms）再落盘一次，避免每 20ms 触发一次 LittleFS/Flash 写 */
#define RECORDER_FLUSH_FRAMES 10u
#define RECORDER_STAGING_BYTES (RECORDER_FLUSH_FRAMES * (RECORDER_MAX_PACKET_BYTES + 2u))
/*
 * 录音期间把带 2 字节长度头的 Opus 包先写入 PSRAM，停止录音后再一次性落盘。
 * 为什么：真机上录音期间写 LittleFS 会在 SPI Flash 编程时关闭 cache/中断并做跨核
 * IPC，与 I2S DMA/PSRAM 活动叠加后触发 IPC 任务 TCB 损坏（StoreProhibited 0x68）。
 * 2MB 足够 600s @24kbps（约 1.8MB）。
 */
#define RECORDER_SPOOL_BYTES (2u * 1024u * 1024u)

/** 录音器状态（无动态内存；ring/encoder/file 在 init/start 时绑定） */
typedef struct {
    void *encoder; /**< OpusEncoder*，录音开始时创建 */
    void *chunk_file; /**< FILE*，当前分片 */
    int16_t *ring; /**< PSRAM 预分配环形缓冲 */
    size_t ring_samples;
    size_t ring_head;
    size_t ring_tail;
    size_t ring_count;
    char fs_root[32]; /**< 例如 "/littlefs/rec" */
    char event_id[37];
    char event_dir[96];
    char manifest_path[128];
    char chunk_path[128];
    uint8_t staging[RECORDER_STAGING_BYTES]; /**< 编码包暂存区，攒批落盘 */
    uint8_t *spool;                          /**< PSRAM 录音暂存，非 NULL 时录音期不写 Flash */
    uint32_t spool_bytes;
    uint32_t spool_capacity;
    uint32_t staged_bytes;
    uint32_t staged_frames;
    uint32_t chunk_index;
    uint32_t chunk_packets;
    uint32_t total_packets;
    uint32_t total_bytes;
    int64_t chunk_start_ms;
    int64_t record_start_ms;
    bool active;
    bool overflow;
} recorder_t;

/** 一次性分配 256KB PSRAM 环形缓冲（热路径不再 malloc） */
error_code_t recorder_init(recorder_t *recorder, const char *fs_root);

/** 录音开始：创建 Opus 编码器、创建目录、打开 chunk_0.opus */
error_code_t recorder_start(recorder_t *recorder, const char *event_id, int64_t now_ms);

/** I2S 任务写入 PCM（16kHz/16bit/单声道），缓冲满时丢弃并置 overflow */
error_code_t recorder_push_pcm(recorder_t *recorder, const int16_t *samples, size_t sample_count);

/** 每 20ms 调用：从环形缓冲取 320 样本编码并写盘，必要时轮转分片 */
error_code_t recorder_process(recorder_t *recorder, int64_t now_ms);

/** 录音结束：关闭分片、写 manifest.json、销毁编码器 */
error_code_t recorder_stop(recorder_t *recorder);

/** 取消：删除该 eventId 的全部分片与 manifest（G-25），不上传 */
error_code_t recorder_discard(recorder_t *recorder, const char *event_id);

bool recorder_is_active(const recorder_t *recorder);

/** 已录 packet 时长（毫秒），每 packet 固定 20ms */
uint32_t recorder_duration_ms(const recorder_t *recorder);
