#pragma once

/**
 * @file button.h
 * @brief 单一按键的短按/长按识别（去抖 + 注入时钟）。
 * @rule E-01 唯一输入为按键：短按开始录音，5s 内再次短按取消，长按 3s 取消
 * @rule E-28 取消手势
 *
 * 本模块不读 GPIO，原始电平由调用方轮询传入，便于主机测试复用。
 */

#include <stdbool.h>
#include <stdint.h>

#include "driver/board_gpio.h"

#define BUTTON_DEBOUNCE_MS 30u
#define BUTTON_LONG_PRESS_MS 3000u

typedef enum {
    BUTTON_EVENT_NONE = 0,
    BUTTON_EVENT_PRESSED = 1,      /**< 去抖后按下（开始录音） */
    BUTTON_EVENT_SHORT_PRESS = 2,  /**< 松开且未达长按阈值 */
    BUTTON_EVENT_LONG_PRESS = 3,   /**< 按住达 3s（取消） */
} button_event_t;

typedef struct {
    bool raw_pressed;
    bool pressed;
    bool long_reported;
    int64_t pressed_at_ms;
    uint32_t debounce_ms;
    uint32_t long_press_ms;
} button_t;

void button_init(button_t *button);

/**
 * @brief 每 20~50ms 调用一次，传入去抖前的原始电平。
 * @return 本次轮询产生的事件（长按在按住达 3s 时触发一次，松开不再触发短按）
 */
button_event_t button_poll(button_t *button, bool raw_pressed, int64_t now_ms);
