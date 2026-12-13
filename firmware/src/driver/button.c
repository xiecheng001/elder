/**
 * @file button.c
 * @brief 短按/长按识别实现。
 * @rule E-01 按键唯一输入
 * @rule E-28 长按 3s 取消，短按开始/取消录音
 */

#include "driver/button.h"

#include <string.h>

void button_init(button_t *button)
{
    if (button == NULL) {
        return;
    }
    memset(button, 0, sizeof(*button));
    button->debounce_ms = BUTTON_DEBOUNCE_MS;
    button->long_press_ms = BUTTON_LONG_PRESS_MS;
}

/**
 * @rule E-01 状态判定：
 *   1) 去抖：电平持续 30ms 才改变按下状态；
 *   2) 长按：按住 ≥3s 只上报一次 LONG_PRESS，松开不再补发 SHORT_PRESS；
 *   3) 短按：松开瞬间且按下时长 ≥ 去抖阈值才上报。
 */
button_event_t button_poll(button_t *button, bool raw_pressed, int64_t now_ms)
{
    if (button == NULL) {
        return BUTTON_EVENT_NONE;
    }

    if (raw_pressed != button->raw_pressed) {
        button->raw_pressed = raw_pressed;
        button->pressed_at_ms = now_ms;
        return BUTTON_EVENT_NONE;
    }

    if (raw_pressed && !button->pressed) {
        if ((uint32_t)(now_ms - button->pressed_at_ms) >= button->debounce_ms) {
            button->pressed = true;
            button->long_reported = false;
            return BUTTON_EVENT_PRESSED;
        }
        return BUTTON_EVENT_NONE;
    }

    if (raw_pressed && button->pressed) {
        if (!button->long_reported &&
            (uint32_t)(now_ms - button->pressed_at_ms) >= button->long_press_ms) {
            button->long_reported = true;
            return BUTTON_EVENT_LONG_PRESS;
        }
        return BUTTON_EVENT_NONE;
    }

    if (!raw_pressed && button->pressed) {
        uint32_t held = (uint32_t)(now_ms - button->pressed_at_ms);
        button->pressed = false;
        if (!button->long_reported && held >= button->debounce_ms) {
            return BUTTON_EVENT_SHORT_PRESS;
        }
    }
    return BUTTON_EVENT_NONE;
}
