/**
 * @file recorder.c
 * @brief 录音落盘实现（默认 PCM 直存；USE_OPUS 时走 libopus 编码）。
 * @rule E-27 16kHz/单声道/20ms 帧；Opus 模式 24kbps/complexity=3/VBR off/loss 5%
 * @rule E-29 30s 或 1500 packet 轮转分片
 * @rule C-09 [uint16 length][packet] 流 + manifest.json
 * @rule E-07 环形缓冲在录音期复用，逐帧零 malloc
 *
 * 编译期开关：
 *   -DUSE_OPUS ：启用 libopus 编码，分片为 chunk_N.opus，manifest.codec=opus（契约 C-09）
 *   默认（未定义）：PCM 直存，分片为 chunk_N.pcm，manifest.codec=pcm（硬件联调临时方案）
 */

#include "service/recorder.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_task_wdt.h"

#ifdef USE_OPUS
#include "opus.h"
#endif

static const char *k_tag = "recorder";

#ifdef USE_OPUS
#define RECORDER_CHUNK_EXT "opus"
#define RECORDER_CODEC_NAME "opus"
#else
#define RECORDER_CHUNK_EXT "pcm"
#define RECORDER_CODEC_NAME "pcm"
#endif

static void ring_reset(recorder_t *recorder)
{
    recorder->ring_head = 0;
    recorder->ring_tail = 0;
    recorder->ring_count = 0;
    recorder->overflow = false;
}

static void ring_push(recorder_t *recorder, const int16_t *samples, size_t count)
{
    size_t i;

    for (i = 0; i < count; i++) {
        if (recorder->ring_count >= recorder->ring_samples) {
            // Rule E-07: 缓冲满说明编码任务落后，丢弃新样本而不是阻塞 I2S 热路径
            recorder->overflow = true;
            continue;
        }
        recorder->ring[recorder->ring_head] = samples[i];
        recorder->ring_head = (recorder->ring_head + 1) % recorder->ring_samples;
        recorder->ring_count++;
    }
}

static void ring_pop_frame(recorder_t *recorder, int16_t *dst, size_t count)
{
    size_t i;

    for (i = 0; i < count; i++) {
        dst[i] = recorder->ring[recorder->ring_tail];
        recorder->ring_tail = (recorder->ring_tail + 1) % recorder->ring_samples;
        recorder->ring_count--;
    }
}

static void spool_init(recorder_t *recorder);

error_code_t recorder_init(recorder_t *recorder, const char *fs_root)
{
    if (recorder == NULL || fs_root == NULL || fs_root[0] == '\0' ||
        strlen(fs_root) >= sizeof(recorder->fs_root)) {
        return ERROR_CODE_INVALID_PARAM;
    }
    memset(recorder, 0, sizeof(*recorder));
    (void)snprintf(recorder->fs_root, sizeof(recorder->fs_root), "%s", fs_root);
    recorder->ring = (int16_t *)heap_caps_malloc(RECORDER_PSRAM_RING_BYTES,
                                                  MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
    if (recorder->ring == NULL) {
        /* 无 PSRAM 时退化为内部 RAM；256KB 可能失败，此时降级为 32KB */
        recorder->ring = (int16_t *)malloc(32u * 1024u);
        if (recorder->ring == NULL) {
            ESP_LOGE(k_tag, "ring alloc failed");
            return ERROR_CODE_STORAGE;
        }
        recorder->ring_samples = (32u * 1024u) / sizeof(int16_t);
        ESP_LOGW(k_tag, "PSRAM ring unavailable, fallback 32KB internal RAM");
    } else {
        recorder->ring_samples = RECORDER_PSRAM_RING_BYTES / sizeof(int16_t);
    }
    ring_reset(recorder);
    spool_init(recorder);
    return ERROR_CODE_NONE;
}

/**
 * @brief 分配 PSRAM 录音暂存区（2MB）。
 *
 * 分配失败不致命：退回“边录边写 Flash”的旧路径，只是实时性风险更高。
 */
static void spool_init(recorder_t *recorder)
{
    recorder->spool = (uint8_t *)heap_caps_malloc(RECORDER_SPOOL_BYTES,
                                                  MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
    recorder->spool_capacity = (recorder->spool != NULL) ? RECORDER_SPOOL_BYTES : 0u;
    recorder->spool_bytes = 0;
    if (recorder->spool != NULL) {
        ESP_LOGD(k_tag, "spool mode: %u KB PSRAM (no flash access while recording)",
                 (unsigned)(RECORDER_SPOOL_BYTES / 1024u));
    } else {
        ESP_LOGW(k_tag, "PSRAM spool unavailable, fallback to streaming flash writes");
    }
}

static void build_paths(recorder_t *recorder, const char *event_id)
{
    (void)snprintf(recorder->event_id, sizeof(recorder->event_id), "%s", event_id);
    (void)snprintf(recorder->event_dir, sizeof(recorder->event_dir), "%s/%s",
                   recorder->fs_root, event_id);
    (void)snprintf(recorder->manifest_path, sizeof(recorder->manifest_path), "%s/manifest.json",
                   recorder->event_dir);
}

static char s_chunk_stdio_buf[4096];

static error_code_t open_chunk(recorder_t *recorder, uint32_t index, int64_t now_ms)
{
    FILE *file;

    (void)snprintf(recorder->chunk_path, sizeof(recorder->chunk_path), "%s/chunk_%u.%s",
                   recorder->event_dir, (unsigned)index, RECORDER_CHUNK_EXT);
    file = fopen(recorder->chunk_path, "wb");
    if (file == NULL) {
        ESP_LOGE(k_tag, "open chunk failed: %s", recorder->chunk_path);
        return ERROR_CODE_STORAGE;
    }
    /*
     * 为什么显式给 stdio 缓冲区：picolibc 在首次 fwrite 且缓冲区为 NULL 时会调用
     * fstat 查询块大小，这条路径会进入 LittleFS/SPI Flash（真机上曾在此触发
     * Interrupt WDT）。改用静态 4KB 全缓冲，既跳过 fstat，也把小块写合并成大块。
     */
    (void)setvbuf(file, s_chunk_stdio_buf, _IOFBF, sizeof(s_chunk_stdio_buf));
    recorder->chunk_file = file;
    recorder->chunk_index = index;
    recorder->chunk_packets = 0;
    recorder->staged_bytes = 0;
    recorder->staged_frames = 0;
    recorder->chunk_start_ms = now_ms;
    return ERROR_CODE_NONE;
}

static void close_chunk(recorder_t *recorder)
{
    if (recorder->chunk_file != NULL) {
        fclose((FILE *)recorder->chunk_file);
        recorder->chunk_file = NULL;
    }
}

/**
 * @rule C-09 manifest 字段固定：codec/sampleRate/channels/bitrate/chunks/durationMs/totalBytes
 */
static error_code_t write_manifest(recorder_t *recorder)
{
    char buffer[RECORDER_MANIFEST_MAX_BYTES];
    size_t used;
    uint32_t i;
    uint32_t duration_ms;
    FILE *file;
    int written;

    duration_ms = recorder->total_packets * 20u;
    written = snprintf(buffer, sizeof(buffer),
                       "{\"codec\":\"%s\",\"sampleRate\":%u,\"channels\":%u,\"bitrate\":%u,"
                       "\"chunks\":[",
                       RECORDER_CODEC_NAME, (unsigned)RECORDER_SAMPLE_RATE,
                       (unsigned)RECORDER_CHANNELS, (unsigned)RECORDER_BITRATE);
    if (written < 0 || (size_t)written >= sizeof(buffer)) {
        return ERROR_CODE_STORAGE;
    }
    used = (size_t)written;

    for (i = 0; i <= recorder->chunk_index && i < RECORDER_MAX_CHUNKS; i++) {
        written = snprintf(buffer + used, sizeof(buffer) - used, "%s\"chunk_%u.%s\"",
                           (i == 0) ? "" : ",", (unsigned)i, RECORDER_CHUNK_EXT);
        if (written < 0 || (size_t)written >= sizeof(buffer) - used) {
            return ERROR_CODE_STORAGE;
        }
        used += (size_t)written;
    }
    written = snprintf(buffer + used, sizeof(buffer) - used,
                       "],\"durationMs\":%u,\"totalBytes\":%u}",
                       (unsigned)duration_ms, (unsigned)recorder->total_bytes);
    if (written < 0 || (size_t)written >= sizeof(buffer) - used) {
        return ERROR_CODE_STORAGE;
    }

    file = fopen(recorder->manifest_path, "wb");
    if (file == NULL) {
        return ERROR_CODE_STORAGE;
    }
    if (fwrite(buffer, 1, (size_t)written + used, file) != (size_t)written + used) {
        fclose(file);
        return ERROR_CODE_STORAGE;
    }
    fclose(file);
    return ERROR_CODE_NONE;
}

error_code_t recorder_start(recorder_t *recorder, const char *event_id, int64_t now_ms)
{
    int result;

    if (recorder == NULL || recorder->ring == NULL || event_id == NULL || event_id[0] == '\0') {
        return ERROR_CODE_INVALID_PARAM;
    }
    if (recorder->active) {
        return ERROR_CODE_INTERNAL;
    }
    build_paths(recorder, event_id);
    if (mkdir(recorder->fs_root, 0775) != 0) {
        /* 已存在时 errno=EEXIST，视为成功 */
    }
    if (mkdir(recorder->event_dir, 0775) != 0) {
        ESP_LOGW(k_tag, "mkdir event dir failed: %s", recorder->event_dir);
    }

#ifdef USE_OPUS
    {
        OpusEncoder *encoder;
        int opus_error = OPUS_OK;

        encoder = opus_encoder_create((opus_int32)RECORDER_SAMPLE_RATE, (int)RECORDER_CHANNELS,
                                      OPUS_APPLICATION_VOIP, &opus_error);
        if (encoder == NULL || opus_error != OPUS_OK) {
            ESP_LOGE(k_tag, "opus_encoder_create failed: %d", opus_error);
            return ERROR_CODE_AUDIO;
        }
        (void)opus_encoder_ctl(encoder, OPUS_SET_BITRATE((opus_int32)RECORDER_BITRATE));
        (void)opus_encoder_ctl(encoder, OPUS_SET_COMPLEXITY((opus_int32)RECORDER_COMPLEXITY));
        (void)opus_encoder_ctl(encoder, OPUS_SET_VBR(0));
        (void)opus_encoder_ctl(encoder,
                               OPUS_SET_PACKET_LOSS_PERC((opus_int32)RECORDER_PACKET_LOSS_PERC));
        (void)opus_encoder_ctl(encoder, OPUS_SET_SIGNAL(OPUS_SIGNAL_VOICE));
        recorder->encoder = encoder;
        ESP_LOGD(k_tag, "opus encoder ready: %uHz mono %ubps complexity=%u",
                 (unsigned)RECORDER_SAMPLE_RATE, (unsigned)RECORDER_BITRATE,
                 (unsigned)RECORDER_COMPLEXITY);
    }
#else
    recorder->encoder = NULL;
#endif

    recorder->total_packets = 0;
    recorder->total_bytes = 0;
    recorder->chunk_index = 0;
    recorder->spool_bytes = 0;
    recorder->staged_bytes = 0;
    recorder->staged_frames = 0;
    recorder->record_start_ms = now_ms;
    ring_reset(recorder);
    result = open_chunk(recorder, 0, now_ms);
    if (result != ERROR_CODE_NONE) {
#ifdef USE_OPUS
        if (recorder->encoder != NULL) {
            opus_encoder_destroy((OpusEncoder *)recorder->encoder);
            recorder->encoder = NULL;
        }
#endif
        return result;
    }
    recorder->active = true;
    ESP_LOGD(k_tag, "chunk opened: %s", recorder->chunk_path);
    return ERROR_CODE_NONE;
}

error_code_t recorder_push_pcm(recorder_t *recorder, const int16_t *samples, size_t sample_count)
{
    if (recorder == NULL || !recorder->active || samples == NULL || sample_count == 0) {
        return ERROR_CODE_INVALID_PARAM;
    }
    ring_push(recorder, samples, sample_count);
    return ERROR_CODE_NONE;
}

#ifdef USE_OPUS
/**
 * @brief 把暂存区的编码包一次性写入 LittleFS。
 *
 * 为什么要攒批：每 20ms 一次 fwrite 会让 Flash 长期处于频繁写状态；攒到 200ms
 * 再写，Flash 操作次数降低 10 倍，减少与 Wi-Fi/NVS 争抢 SPI Flash 锁的概率。
 * 写盘前后喂任务看门狗：单次大块写可能超过 TWDT 超时，避免误复位。
 */
static error_code_t flush_staged(recorder_t *recorder)
{
    FILE *file = (FILE *)recorder->chunk_file;
    uint32_t pending = recorder->staged_bytes;

    if (pending == 0) {
        return ERROR_CODE_NONE;
    }
    if (file == NULL) {
        recorder->staged_bytes = 0;
        recorder->staged_frames = 0;
        return ERROR_CODE_STORAGE;
    }
    (void)esp_task_wdt_reset();
    if (fwrite(recorder->staging, 1, pending, file) != pending) {
        recorder->staged_bytes = 0;
        recorder->staged_frames = 0;
        return ERROR_CODE_STORAGE;
    }
    if (fflush(file) != 0) {
        recorder->staged_bytes = 0;
        recorder->staged_frames = 0;
        return ERROR_CODE_STORAGE;
    }
    (void)esp_task_wdt_reset();
    recorder->total_bytes += pending;
    recorder->staged_bytes = 0;
    recorder->staged_frames = 0;
    return ERROR_CODE_NONE;
}

static error_code_t spool_append(recorder_t *recorder, const uint8_t *packet, uint16_t length)
{
    uint32_t need = (uint32_t)length + 2u;
    uint8_t *dst;

    if (recorder->spool_bytes + need > recorder->spool_capacity) {
        /* 2MB 可覆盖 600s@24kbps；触顶说明时长/码率异常，标记溢出并由调用方收尾 */
        recorder->overflow = true;
        return ERROR_CODE_STORAGE;
    }
    dst = &recorder->spool[recorder->spool_bytes];
    dst[0] = (uint8_t)(length & 0xFFu);
    dst[1] = (uint8_t)((length >> 8) & 0xFFu);
    memcpy(&dst[2], packet, length);
    recorder->spool_bytes += need;
    recorder->total_bytes += need;
    return ERROR_CODE_NONE;
}

/**
 * @brief 停止录音后把 PSRAM 暂存按 30s/1500 packet 切分写入 LittleFS。
 *
 * 数据源在 PSRAM：先由 picolibc 复制到内部 RAM 的 4KB stdio 缓冲，再触发 Flash 编程，
 * 因此 Flash 关闭 cache 期间不会访问 PSRAM。
 */
static error_code_t flush_spool(recorder_t *recorder)
{
    uint32_t pos = 0;
    uint32_t frames = 0;
    uint32_t index = recorder->chunk_index;
    error_code_t result = ERROR_CODE_NONE;

    if (recorder->spool == NULL || recorder->spool_bytes == 0u) {
        return ERROR_CODE_NONE;
    }
    if (recorder->chunk_file == NULL) {
        result = open_chunk(recorder, index, 0);
        if (result != ERROR_CODE_NONE) {
            return result;
        }
    }
    while (pos + 2u <= recorder->spool_bytes) {
        uint16_t length = (uint16_t)(recorder->spool[pos] |
                                     ((uint16_t)recorder->spool[pos + 1u] << 8));
        uint32_t need = (uint32_t)length + 2u;

        if (pos + need > recorder->spool_bytes) {
            result = ERROR_CODE_STORAGE;
            break;
        }
        if (frames >= RECORDER_CHUNK_PACKETS) {
            close_chunk(recorder);
            index++;
            if (open_chunk(recorder, index, 0) != ERROR_CODE_NONE) {
                result = ERROR_CODE_STORAGE;
                break;
            }
            frames = 0;
            ESP_LOGD(k_tag, "chunk rotated: %s", recorder->chunk_path);
        }
        if (fwrite(&recorder->spool[pos], 1, need, (FILE *)recorder->chunk_file) != need) {
            result = ERROR_CODE_STORAGE;
            break;
        }
        frames++;
        pos += need;
    }
    recorder->chunk_index = index;
    ESP_LOGD(k_tag, "spool flushed: %u bytes, %u chunks", (unsigned)recorder->spool_bytes,
             (unsigned)(index + 1u));
    return result;
}

static error_code_t write_packet(recorder_t *recorder, const uint8_t *packet, uint16_t length)
{
    uint32_t need = (uint32_t)length + 2u;

    if (recorder->chunk_file == NULL) {
        return ERROR_CODE_STORAGE;
    }
    if (recorder->spool != NULL) {
        return spool_append(recorder, packet, length);
    }
    if (need > sizeof(recorder->staging)) {
        return ERROR_CODE_INVALID_PARAM;
    }
    if (recorder->staged_bytes + need > sizeof(recorder->staging)) {
        error_code_t flush_result = flush_staged(recorder);
        if (flush_result != ERROR_CODE_NONE) {
            return flush_result;
        }
    }
    /* Rule E-27/C-09: 2 字节小端长度前缀 + packet 原始字节 */
    recorder->staging[recorder->staged_bytes] = (uint8_t)(length & 0xFFu);
    recorder->staging[recorder->staged_bytes + 1u] = (uint8_t)((length >> 8) & 0xFFu);
    memcpy(&recorder->staging[recorder->staged_bytes + 2u], packet, length);
    recorder->staged_bytes += need;
    recorder->staged_frames++;
    if (recorder->staged_frames >= RECORDER_FLUSH_FRAMES) {
        return flush_staged(recorder);
    }
    return ERROR_CODE_NONE;
}
#else
/* PCM 直存：每帧 320 样本 * 2 字节 = 640 字节，直接 fwrite */
static error_code_t write_pcm_frame(recorder_t *recorder, const int16_t *frame, size_t count)
{
    size_t bytes = count * sizeof(int16_t);
    FILE *file = (FILE *)recorder->chunk_file;

    if (file == NULL) {
        return ERROR_CODE_STORAGE;
    }
    if (fwrite(frame, 1, bytes, file) != bytes) {
        return ERROR_CODE_STORAGE;
    }
    recorder->total_bytes += (uint32_t)bytes;
    return ERROR_CODE_NONE;
}
#endif

/**
 * @rule E-27 每次固定 320 样本（20ms），编码器/缓冲复用，无逐帧 malloc。
 * @rule E-29 写满 1500 packet 或 30s 后轮转分片。
 */
error_code_t recorder_process(recorder_t *recorder, int64_t now_ms)
{
    /* 为什么用 static：Opus 内部本身占栈，帧缓冲再放栈上会放大主任务栈压力 */
    static int16_t frame[RECORDER_FRAME_SAMPLES];

    if (recorder == NULL || !recorder->active) {
        return ERROR_CODE_INVALID_PARAM;
    }
#ifdef USE_OPUS
    if (recorder->encoder == NULL) {
        return ERROR_CODE_INVALID_PARAM;
    }
#endif

    while (recorder->ring_count >= RECORDER_FRAME_SAMPLES) {
        ring_pop_frame(recorder, frame, RECORDER_FRAME_SAMPLES);
#ifdef USE_OPUS
        {
            static uint8_t packet[RECORDER_MAX_PACKET_BYTES];
            opus_int32 encoded = opus_encode((OpusEncoder *)recorder->encoder, frame,
                                             (int)RECORDER_FRAME_SAMPLES, packet, sizeof(packet));
            if (encoded < 0) {
                ESP_LOGE(k_tag, "opus_encode failed: %ld", (long)encoded);
                return ERROR_CODE_AUDIO;
            }
            if (encoded == 0) {
                continue;
            }
            if (write_packet(recorder, packet, (uint16_t)encoded) != ERROR_CODE_NONE) {
                return ERROR_CODE_STORAGE;
            }
        }
#else
        if (write_pcm_frame(recorder, frame, RECORDER_FRAME_SAMPLES) != ERROR_CODE_NONE) {
            return ERROR_CODE_STORAGE;
        }
#endif
        recorder->chunk_packets++;
        recorder->total_packets++;

        if (recorder->spool == NULL &&
            (recorder->chunk_packets >= RECORDER_CHUNK_PACKETS ||
             (now_ms - recorder->chunk_start_ms) >= RECORDER_CHUNK_MS)) {
            if (recorder->chunk_index + 1 >= RECORDER_MAX_CHUNKS) {
                /* 600s 会话最多 32 片；触顶说明时长控制失效，强制收尾 */
                return ERROR_CODE_STORAGE;
            }
            if (flush_staged(recorder) != ERROR_CODE_NONE) {
                return ERROR_CODE_STORAGE;
            }
            close_chunk(recorder);
            if (open_chunk(recorder, recorder->chunk_index + 1, now_ms) != ERROR_CODE_NONE) {
                return ERROR_CODE_STORAGE;
            }
            ESP_LOGD(k_tag, "chunk rotated: %s", recorder->chunk_path);
        }
    }
    return ERROR_CODE_NONE;
}

error_code_t recorder_stop(recorder_t *recorder)
{
    error_code_t result;

    if (recorder == NULL || !recorder->active) {
        return ERROR_CODE_INVALID_PARAM;
    }
    /*
     * spool 模式：录音期间只写 PSRAM，此刻 I2S 已停、无 DMA 活动，才真正写 Flash。
     * 这条路径避免在音频热路径上进入 SPI Flash 编程（关 cache/跨核 IPC）。
     */
    if (recorder->spool != NULL && recorder->spool_bytes > 0u) {
        result = flush_spool(recorder);
    } else {
        /* 直写模式：先把不足 10 帧的尾巴刷盘，避免最后 ~200ms 音频丢失 */
        result = flush_staged(recorder);
    }
    close_chunk(recorder);
    if (result == ERROR_CODE_NONE) {
        result = write_manifest(recorder);
    }
#ifdef USE_OPUS
    if (recorder->encoder != NULL) {
        opus_encoder_destroy((OpusEncoder *)recorder->encoder);
        recorder->encoder = NULL;
    }
#endif
    recorder->active = false;
    if (result == ERROR_CODE_NONE) {
        ESP_LOGI(k_tag, "manifest written: %s (chunks=%u, packets=%u, bytes=%u)",
                 recorder->manifest_path, (unsigned)(recorder->chunk_index + 1u),
                 (unsigned)recorder->total_packets, (unsigned)recorder->total_bytes);
    }
    if (recorder->overflow) {
        ESP_LOGW(k_tag, "ring overflow detected, samples dropped");
    }
    return result;
}

error_code_t recorder_discard(recorder_t *recorder, const char *event_id)
{
    char dir[96];
    char path[128];
    uint32_t i;

    if (recorder == NULL || event_id == NULL || event_id[0] == '\0') {
        return ERROR_CODE_INVALID_PARAM;
    }
    if (recorder->active) {
        close_chunk(recorder);
        /* 取消路径直接删除文件，无需把暂存区落盘 */
        recorder->staged_bytes = 0;
        recorder->staged_frames = 0;
        recorder->spool_bytes = 0;
#ifdef USE_OPUS
        if (recorder->encoder != NULL) {
            opus_encoder_destroy((OpusEncoder *)recorder->encoder);
            recorder->encoder = NULL;
        }
#endif
        recorder->active = false;
    }
    (void)snprintf(dir, sizeof(dir), "%s/%s", recorder->fs_root, event_id);
    /* Rule G-25: 取消后删除该 eventId 的全部分片与 manifest，不留下任何音频 */
    for (i = 0; i < RECORDER_MAX_CHUNKS; i++) {
        (void)snprintf(path, sizeof(path), "%s/chunk_%u.%s", dir, (unsigned)i,
                       RECORDER_CHUNK_EXT);
        (void)remove(path);
    }
    (void)snprintf(path, sizeof(path), "%s/manifest.json", dir);
    (void)remove(path);
    (void)rmdir(dir);
    return ERROR_CODE_NONE;
}

bool recorder_is_active(const recorder_t *recorder)
{
    return recorder != NULL && recorder->active;
}

uint32_t recorder_duration_ms(const recorder_t *recorder)
{
    return (recorder != NULL) ? recorder->total_packets * 20u : 0;
}
