#pragma once

/**
 * @file offline_queue_littlefs.h
 * @brief 离线队列的 LittleFS 后端（设备侧）。
 * @rule E-12 落盘到 SPIFFS/LittleFS 文件队列
 */

#include "domain/offline_queue.h"

/** 返回单例后端，目录内仅保留 *.evt 条目 */
const offline_queue_backend_t *offline_queue_littlefs_backend(void);
