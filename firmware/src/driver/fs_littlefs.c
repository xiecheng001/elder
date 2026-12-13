/**
 * @file fs_littlefs.c
 * @brief LittleFS 挂载实现（esp_littlefs VFS）。
 * @rule E-12 录音分片 / 离线队列落盘
 */

#include "driver/fs_littlefs.h"

#include "esp_littlefs.h"
#include "esp_log.h"

#define FS_LITTLEFS_BASE_PATH "/littlefs"
#define FS_LITTLEFS_PARTITION "littlefs"

static const char *k_tag = "fs_littlefs";
static bool s_mounted;

error_code_t fs_littlefs_mount(void)
{
    const esp_vfs_littlefs_conf_t conf = {
        .base_path = FS_LITTLEFS_BASE_PATH,
        .partition_label = FS_LITTLEFS_PARTITION,
        .format_if_mount_failed = true,
        .dont_mount = false,
    };
    esp_err_t err;

    if (s_mounted) {
        return ERROR_CODE_NONE;
    }
    err = esp_vfs_littlefs_register(&conf);
    if (err != ESP_OK) {
        ESP_LOGE(k_tag, "mount failed: %s", esp_err_to_name(err));
        return ERROR_CODE_STORAGE;
    }
    s_mounted = true;
    ESP_LOGI(k_tag, "LittleFS mounted at %s", FS_LITTLEFS_BASE_PATH);
    return ERROR_CODE_NONE;
}

bool fs_littlefs_mounted(void)
{
    return s_mounted;
}

void fs_littlefs_unmount(void)
{
    if (!s_mounted) {
        return;
    }
    (void)esp_vfs_littlefs_unregister(FS_LITTLEFS_PARTITION);
    s_mounted = false;
}
