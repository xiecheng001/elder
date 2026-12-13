/**
 * @file board_gpio.h
 * @brief XIAO ESP32-S3 板级 GPIO 封装（按键 / 4G 控制 / 电池采样）。
 * @rule E-01 按键为唯一用户输入
 * @rule E-10 4G 默认断电，麦克风/功放仅录音与播报时上电
 * @rule E-15 不设计 5V 升压（见 power_mgmt.c 电路约束说明）
 *
 * 引脚按实物模块（XIAO ESP32-S3 + ICS-43434 + MAX98357 + Y100E Cat.1）重新分配。
 */

#include <stdbool.h>
#include <stdint.h>

#include "domain/error_codes.h"
#include "driver/gpio.h"

/** 按键（低有效，内部上拉，另一端接 GND） */
#define BOARD_BUTTON_GPIO GPIO_NUM_0

/* ---------------- I2S 音频（一体化 8 脚音频板：麦 sd + 功放 din 共用 bclk/lrclk） ----------------
 * 板子 8 脚中 lrclk≡ws、bclk≡sck 为同义网络，有效信号 6 个：
 *   vcc/gnd、bclk(=sck)、lrclk(=ws)、sd（麦克风数据 -> MCU）、din（MCU -> 功放数据）。
 * I2S 分时复用：TX（din，功放）与 RX（sd，麦克风）共用 BCLK/WS 但不同时存在，
 * 由 i2s_audio.c 在同一控制器上按方向创建，且始终为 master（避免 TX 被降为 slave）。
 * MAX98357 的 SD_MODE 为高有效使能脚，需单独接一个空闲 GPIO。
 */
#define BOARD_I2S_BCLK_GPIO GPIO_NUM_1
#define BOARD_I2S_WS_GPIO GPIO_NUM_2
#define BOARD_I2S_SPK_DOUT_GPIO GPIO_NUM_3 /**< MCU -> 板 din（I2S TX，功放） */
#define BOARD_I2S_MIC_DIN_GPIO GPIO_NUM_4  /**< 板 sd -> MCU（I2S RX，麦克风） */
/**
 * MAX98357 SD_MODE / SD 使能脚（高有效）。
 * 注意：GPIO4 已分配给麦克风 DIN，不能复用；这里使用 XIAO D8 / GPIO7。
 * 实际接线请按硬件调整此宏（-1 表示不控）。
 */
#define BOARD_SPK_SD_GPIO GPIO_NUM_7

/* ---------------- 4G 模组（Air780E Cat.1，UART AT） ---------------- */
/** XIAO TX -> 模组 rxd */
#define BOARD_MODEM_UART_TX_GPIO GPIO_NUM_5
/** XIAO RX <- 模组 txd */
#define BOARD_MODEM_UART_RX_GPIO GPIO_NUM_6
/**
 * PWRKEY：本方案的 Air780E 核心板未引出（仅 nc/rdy/rst/dtr/txd/rxd/gnd/vcc），
 * 模组上电自动开机，因此设为 -1；驱动不再输出任何 PWRKEY 脉冲。
 */
#define BOARD_MODEM_PWR_KEY_GPIO (-1)
/**
 * DTR：低电平 = 保持唤醒（不允许模组休眠）。
 * 接 XIAO D9 / GPIO8；未接线时保持 -1 即可（空操作）。
 */
#define BOARD_MODEM_DTR_GPIO GPIO_NUM_8
/**
 * RST：低电平 200ms 硬件复位，接 XIAO D10 / GPIO9。
 * 默认 -1：未接线时走软复位（AT+RESET / AT+CFUN=1,1）；若已接 D10 改为 GPIO_NUM_9。
 * 注意 GPIO9 是 ESP32-S3 的 BOOT 组合键脚，接线前确认不影响烧录。
 */
#define BOARD_MODEM_RST_GPIO (-1)
/** rdy 本方案不接（-1 表示忽略） */
#define BOARD_MODEM_RDY_GPIO (-1)

#define BOARD_MODEM_UART_PORT 1 /**< 使用 UART1，避开 USB-Serial-JTAG 的 UART0 */
#define BOARD_MODEM_BAUD_RATE 115200u

/** 电池电压采样：本方案暂不接（-1 跳过） */
#define BOARD_BATTERY_ADC_GPIO (-1)

#define BOARD_BATTERY_DIVIDER_NUM 2u
#define BOARD_BATTERY_ADC_MAX 4095u
#define BOARD_BATTERY_REF_MV 3300u

/** 初始化 GPIO 方向与 ADC；所有负载开关默认关闭 */
error_code_t board_gpio_init(void);

/** 按键是否按下（低有效） */
bool board_button_pressed(void);

/** MAX98357 SD 使能（高有效） */
void board_speaker_enable(bool on);

/** 4G 模组 PWRKEY 控制（未引出 PWRKEY 时为 -1，空操作） */
void board_modem_power_enable(bool on);

/** 4G 模组复位（低有效，内部拉低 200ms 再拉高） */
void board_modem_reset(void);

/**
 * @brief 兼容接口：实物 ICS-43434 由 I2S 供电常开，无独立电源脚，空操作。
 * @note 保留以兼容既有 power/nfc 模块调用（E-10），改版硬件如需控电在此实现。
 */
void board_mic_power_enable(bool on);

/**
 * @brief 兼容接口：实物无 NFC 读卡器，空操作。
 * @note 保留以兼容既有 power/nfc 模块调用（E-10）。
 */
void board_nfc_power_enable(bool on);

/** 读取电池电压（mV），未初始化返回 0 */
uint16_t board_battery_read_mv(void);

