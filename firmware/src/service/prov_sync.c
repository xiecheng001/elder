/**
 * @file prov_sync.c
 * @brief 配网完成同步实现：FreeRTOS EventGroup 置位/等待。
 * @rule E-12 凭据只写 NVS；重启入口唯一（app_main），避免多处 timer 竞态
 */

#include "service/prov_sync.h"

#include "freertos/FreeRTOS.h"
#include "freertos/event_groups.h"

static EventGroupHandle_t s_prov_events = NULL;

bool prov_sync_init(void)
{
    if (s_prov_events == NULL) {
        s_prov_events = xEventGroupCreate();
    }
    return s_prov_events != NULL;
}

void prov_sync_signal_configured(void)
{
    if (!prov_sync_init()) {
        return;
    }
    (void)xEventGroupSetBits(s_prov_events, PROV_SYNC_CONFIGURED_BIT);
}

bool prov_sync_wait_configured(uint32_t timeout_ms)
{
    EventBits_t bits;
    TickType_t ticks;

    if (!prov_sync_init()) {
        return false;
    }
    ticks = (timeout_ms == 0u) ? portMAX_DELAY : pdMS_TO_TICKS(timeout_ms);
    bits = xEventGroupWaitBits(s_prov_events, PROV_SYNC_CONFIGURED_BIT, pdFALSE, pdTRUE, ticks);
    return (bits & PROV_SYNC_CONFIGURED_BIT) != 0;
}
