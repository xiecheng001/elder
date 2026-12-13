/**
 * @file fs_littlefs.h
 * @brief LittleFS 挂载/卸载（驱动层）。
 * @rule E-12 录音分片与离线队列持久化
 */

#pragma once

#include <stdbool.h>

#include "domain/error_codes.h"

/** 挂载分区标签 littlefs 到 /littlefs；已挂载时幂等返回成功 */
error_code_t fs_littlefs_mount(void);

/** 是否已挂载 */
bool fs_littlefs_mounted(void);

/** 卸载（仅用于测试/低功耗流程） */
void fs_littlefs_unmount(void);
