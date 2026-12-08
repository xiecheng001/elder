/**
 * @file i2s_audio.c
 * @brief I2S 音频：ICS-43434 采集(RX) 与 MAX98357 放音(TX) 分时复用。
 * @rule E-27 16kHz/16bit/单声道，DMA 4 desc × 320 frame
 * @rule E-10 仅在录音/播报窗口使能对应方向
 * @rule E-07 热路径零 malloc：DMA 缓冲由驱动按配置一次性分配
 *
 * 为什么不用全双工：同一控制器同时创建 TX+RX 时，IDF 会把 TX 自动降为 slave，
 * 而 TX 作为 slave 需要 RX 提供 BCLK/WS。播报「请说」时 RX 尚未使能，TX 没有时钟，
 * i2s_channel_write 直接超时（真机表现为 play failed: 4，随后状态异常）。
 * 因此改为分时复用：同一时刻只存在一个通道，且它始终是 master。
 */

#include "board/i2s_audio.h"

#include "board/board_gpio.h"
#include "driver/i2s_std.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"

/*
 * 纯音频测试接线强制校验（D0~D3）：
 *   D0=GPIO1 -> BCLK，D1=GPIO2 -> LRCLK/WS，
 *   D2=GPIO3 -> 功放 DIN（MCU 输出），D3=GPIO4 <- 麦克风 SD（MCU 输入）。
 * 任何引脚被改动都会在编译期报错，避免测试固件与实物接线不一致。
 */
_Static_assert(BOARD_I2S_BCLK_GPIO == GPIO_NUM_1, "BCLK must be GPIO1 (D0)");
_Static_assert(BOARD_I2S_WS_GPIO == GPIO_NUM_2, "LRCLK/WS must be GPIO2 (D1)");
_Static_assert(BOARD_I2S_SPK_DOUT_GPIO == GPIO_NUM_3, "amp DIN must be GPIO3 (D2)");
_Static_assert(BOARD_I2S_MIC_DIN_GPIO == GPIO_NUM_4, "mic SD must be GPIO4 (D3)");

static const char *k_tag = "i2s_audio";
static i2s_chan_handle_t s_rx = NULL;
static i2s_chan_handle_t s_tx = NULL;
static bool s_rx_enabled = false;
static bool s_tx_enabled = false;
/* RX 当前是否以立体声创建（仅测试诊断用；正常业务为单声道左槽） */
static bool s_rx_stereo = false;
/* 测试诊断：临时覆盖 TX DOUT / RX DIN 引脚，用于排查 D2/D3 是否接反 */
static int s_test_tx_dout = -1;
static int s_test_rx_din = -1;

void i2s_audio_test_set_tx_dout(int gpio_num)
{
    s_test_tx_dout = gpio_num;
}

void i2s_audio_test_set_rx_din(int gpio_num)
{
    s_test_rx_din = gpio_num;
}

static i2s_chan_config_t make_chan_config(void)
{
    i2s_chan_config_t chan_cfg = I2S_CHANNEL_DEFAULT_CONFIG(I2S_NUM_0, I2S_ROLE_MASTER);

    chan_cfg.dma_desc_num = I2S_AUDIO_DMA_DESC_NUM;
    chan_cfg.dma_frame_num = I2S_AUDIO_DMA_FRAME_NUM;
    chan_cfg.auto_clear = true;
    return chan_cfg;
}

/**
 * @brief 按方向生成标准模式配置。
 * @param is_tx true 只配置 TX 数据脚（DOUT->功放），false 只配置 RX 数据脚（DIN<-麦克风）。
 * @param stereo 仅 RX 诊断用；false 时单声道只取左槽，true 时左右槽交错读取。
 * BCLK/WS 两个方向共用，始终由当前通道作为 master 输出。
 */
static i2s_std_config_t make_std_config(bool is_tx, bool stereo)
{
    i2s_std_config_t std_cfg = {
        .clk_cfg = I2S_STD_CLK_DEFAULT_CONFIG(I2S_AUDIO_SAMPLE_RATE),
        .slot_cfg = I2S_STD_PHILIPS_SLOT_DEFAULT_CONFIG(
            I2S_DATA_BIT_WIDTH_16BIT,
            stereo ? I2S_SLOT_MODE_STEREO : I2S_SLOT_MODE_MONO),
        .gpio_cfg = {
            .mclk = I2S_GPIO_UNUSED,
            .bclk = BOARD_I2S_BCLK_GPIO,
            .ws = BOARD_I2S_WS_GPIO,
            .dout = is_tx ? (gpio_num_t)(s_test_tx_dout >= 0 ? s_test_tx_dout
                                                             : (int)BOARD_I2S_SPK_DOUT_GPIO)
                          : I2S_GPIO_UNUSED,
            .din = is_tx ? I2S_GPIO_UNUSED
                         : (gpio_num_t)(s_test_rx_din >= 0 ? s_test_rx_din
                                                           : (int)BOARD_I2S_MIC_DIN_GPIO),
            .invert_flags = {
                .mclk_inv = false,
                .bclk_inv = false,
                .ws_inv = false,
            },
        },
    };

    /* 单声道只取左槽；立体声诊断时需要两个槽都接收 */
    if (!stereo) {
        std_cfg.slot_cfg.slot_mask = I2S_STD_SLOT_LEFT;
    }
    return std_cfg;
}

static void tx_destroy(void)
{
    if (s_tx == NULL) {
        return;
    }
    if (s_tx_enabled) {
        (void)i2s_channel_disable(s_tx);
        s_tx_enabled = false;
    }
    (void)i2s_del_channel(s_tx);
    s_tx = NULL;
}

static void rx_destroy(void)
{
    if (s_rx == NULL) {
        return;
    }
    if (s_rx_enabled) {
        (void)i2s_channel_disable(s_rx);
        s_rx_enabled = false;
    }
    (void)i2s_del_channel(s_rx);
    s_rx = NULL;
    s_rx_stereo = false;
}

/** 确保 TX 存在且已使能；创建前释放 RX，保证 TX 独占控制器并作为 master。 */
static error_code_t tx_ensure(void)
{
    i2s_chan_config_t chan_cfg;
    i2s_std_config_t std_cfg;

    if (s_tx != NULL) {
        if (!s_tx_enabled && i2s_channel_enable(s_tx) != ESP_OK) {
            return ERROR_CODE_AUDIO;
        }
        s_tx_enabled = true;
        return ERROR_CODE_NONE;
    }
    rx_destroy();
    chan_cfg = make_chan_config();
    std_cfg = make_std_config(true, false);
    if (i2s_new_channel(&chan_cfg, &s_tx, NULL) != ESP_OK) {
        ESP_LOGE(k_tag, "tx channel create failed");
        s_tx = NULL;
        return ERROR_CODE_AUDIO;
    }
    if (i2s_channel_init_std_mode(s_tx, &std_cfg) != ESP_OK) {
        ESP_LOGE(k_tag, "tx std init failed");
        (void)i2s_del_channel(s_tx);
        s_tx = NULL;
        return ERROR_CODE_AUDIO;
    }
    if (i2s_channel_enable(s_tx) != ESP_OK) {
        ESP_LOGE(k_tag, "tx enable failed");
        (void)i2s_del_channel(s_tx);
        s_tx = NULL;
        return ERROR_CODE_AUDIO;
    }
    s_tx_enabled = true;
    ESP_LOGI(k_tag, "TX channel ready (master, %d Hz)", I2S_AUDIO_SAMPLE_RATE);
    return ERROR_CODE_NONE;
}

/** 确保 RX 存在且已使能；创建前释放 TX 并关闭功放，避免功放无数据时啸叫。 */
static error_code_t rx_ensure(bool stereo)
{
    i2s_chan_config_t chan_cfg;
    i2s_std_config_t std_cfg;

    /* 单声道/立体声需要不同的 DMA 帧长，模式变化时必须重建通道 */
    if (s_rx != NULL && s_rx_stereo != stereo) {
        rx_destroy();
    }
    if (s_rx != NULL) {
        if (!s_rx_enabled && i2s_channel_enable(s_rx) != ESP_OK) {
            return ERROR_CODE_AUDIO;
        }
        s_rx_enabled = true;
        return ERROR_CODE_NONE;
    }
    tx_destroy();
    board_speaker_enable(false);
    chan_cfg = make_chan_config();
    std_cfg = make_std_config(false, stereo);
    if (i2s_new_channel(&chan_cfg, NULL, &s_rx) != ESP_OK) {
        ESP_LOGE(k_tag, "rx channel create failed");
        s_rx = NULL;
        return ERROR_CODE_AUDIO;
    }
    if (i2s_channel_init_std_mode(s_rx, &std_cfg) != ESP_OK) {
        ESP_LOGE(k_tag, "rx std init failed");
        (void)i2s_del_channel(s_rx);
        s_rx = NULL;
        return ERROR_CODE_AUDIO;
    }
    if (i2s_channel_enable(s_rx) != ESP_OK) {
        ESP_LOGE(k_tag, "rx enable failed");
        (void)i2s_del_channel(s_rx);
        s_rx = NULL;
        return ERROR_CODE_AUDIO;
    }
    s_rx_enabled = true;
    s_rx_stereo = stereo;
    ESP_LOGI(k_tag, "RX channel ready (master, %d Hz, %s)", I2S_AUDIO_SAMPLE_RATE,
             stereo ? "stereo L/R" : "mono left");
    return ERROR_CODE_NONE;
}

error_code_t i2s_audio_init(void)
{
    /* 通道在首次使用时按方向创建：分时复用，避免 TX 被降级为 slave */
    ESP_LOGI(k_tag, "time-multiplexed driver init (TX/RX never coexist)");
    ESP_LOGI(k_tag, "pins: BCLK=GPIO%d WS=GPIO%d DOUT(amp)=GPIO%d DIN(mic)=GPIO%d",
             BOARD_I2S_BCLK_GPIO, BOARD_I2S_WS_GPIO, BOARD_I2S_SPK_DOUT_GPIO,
             BOARD_I2S_MIC_DIN_GPIO);
    return ERROR_CODE_NONE;
}

error_code_t i2s_audio_rx_enable(bool on)
{
    if (on) {
        return rx_ensure(false);
    }
    if (s_rx != NULL && s_rx_enabled) {
        (void)i2s_channel_disable(s_rx);
        s_rx_enabled = false;
    }
    return ERROR_CODE_NONE;
}

error_code_t i2s_audio_rx_enable_stereo(bool on)
{
    if (on) {
        return rx_ensure(true);
    }
    if (s_rx != NULL && s_rx_enabled) {
        (void)i2s_channel_disable(s_rx);
        s_rx_enabled = false;
    }
    return ERROR_CODE_NONE;
}

error_code_t i2s_audio_read(int16_t *dst,
                            size_t capacity_samples,
                            size_t *out_samples,
                            uint32_t timeout_ms)
{
    size_t bytes_read = 0;

    if (out_samples != NULL) {
        *out_samples = 0;
    }
    if (s_rx == NULL || !s_rx_enabled || dst == NULL || capacity_samples == 0) {
        return ERROR_CODE_INVALID_PARAM;
    }
    if (i2s_channel_read(s_rx, dst, capacity_samples * sizeof(int16_t), &bytes_read,
                         pdMS_TO_TICKS(timeout_ms)) != ESP_OK) {
        return ERROR_CODE_AUDIO;
    }
    if (out_samples != NULL) {
        *out_samples = bytes_read / sizeof(int16_t);
    }
    return ERROR_CODE_NONE;
}

error_code_t i2s_audio_write(const int16_t *samples, size_t sample_count, uint32_t timeout_ms)
{
    size_t bytes_written = 0;
    error_code_t result;

    if (samples == NULL || sample_count == 0) {
        return ERROR_CODE_INVALID_PARAM;
    }
    result = tx_ensure();
    if (result != ERROR_CODE_NONE) {
        return result;
    }
    if (i2s_channel_write(s_tx, samples, sample_count * sizeof(int16_t), &bytes_written,
                          pdMS_TO_TICKS(timeout_ms)) != ESP_OK) {
        ESP_LOGW(k_tag, "tx write timeout/err (want %u B, got %u B)",
                 (unsigned)(sample_count * sizeof(int16_t)), (unsigned)bytes_written);
        return ERROR_CODE_AUDIO;
    }
    return (bytes_written == sample_count * sizeof(int16_t)) ? ERROR_CODE_NONE : ERROR_CODE_AUDIO;
}

void i2s_audio_deinit(void)
{
    tx_destroy();
    rx_destroy();
}
