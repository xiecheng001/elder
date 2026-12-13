/**
 * @file offline_queue_littlefs.c
 * @brief 离线队列 LittleFS 后端实现（POSIX VFS）。
 * @rule E-12 队列文件持久化，掉电不丢事件
 */

#include "service/offline_queue_littlefs.h"

#include <dirent.h>
#include <errno.h>
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>

static int lfs_ensure_dir(void *ctx, const char *path)
{
    (void)ctx;
    if (mkdir(path, 0775) == 0 || errno == EEXIST) {
        return 0;
    }
    return -1;
}

static int lfs_write_file(void *ctx, const char *path, const void *data, size_t len)
{
    FILE *file;
    size_t written;

    (void)ctx;
    file = fopen(path, "wb");
    if (file == NULL) {
        return -1;
    }
    written = fwrite(data, 1, len, file);
    if (fclose(file) != 0 || written != len) {
        return -1;
    }
    return 0;
}

static int lfs_read_file(void *ctx, const char *path, void *buf, size_t cap, size_t *out_len)
{
    FILE *file;
    size_t length;

    (void)ctx;
    if (out_len == NULL) {
        return -1;
    }
    file = fopen(path, "rb");
    if (file == NULL) {
        return -1;
    }
    length = fread(buf, 1, cap, file);
    if (length == cap && fgetc(file) != EOF) {
        /* 文件超过缓冲区，视为损坏条目 */
        fclose(file);
        return -1;
    }
    if (fclose(file) != 0) {
        return -1;
    }
    *out_len = length;
    return 0;
}

static int lfs_remove_file(void *ctx, const char *path)
{
    (void)ctx;
    return (remove(path) == 0) ? 0 : -1;
}

static bool lfs_exists(void *ctx, const char *path)
{
    FILE *file;

    (void)ctx;
    file = fopen(path, "rb");
    if (file == NULL) {
        return false;
    }
    fclose(file);
    return true;
}

static bool has_evt_suffix(const char *name)
{
    size_t length = strlen(name);

    return length > 4 && strcmp(name + length - 4, ".evt") == 0;
}

static int lfs_list_files(void *ctx,
                          const char *dir,
                          char names[][OFFLINE_QUEUE_NAME_MAX],
                          size_t max_names,
                          size_t *out_count)
{
    DIR *handle;
    struct dirent *entry;
    size_t count = 0;

    (void)ctx;
    if (out_count == NULL) {
        return -1;
    }
    *out_count = 0;
    handle = opendir(dir);
    if (handle == NULL) {
        return 0;
    }
    while ((entry = readdir(handle)) != NULL && count < max_names) {
        if (entry->d_name[0] == '.' || !has_evt_suffix(entry->d_name)) {
            continue;
        }
        (void)strncpy(names[count], entry->d_name, OFFLINE_QUEUE_NAME_MAX - 1);
        names[count][OFFLINE_QUEUE_NAME_MAX - 1] = '\0';
        count++;
    }
    closedir(handle);
    *out_count = count;
    return 0;
}

static const offline_queue_backend_t k_littlefs_backend = {
    .ensure_dir = lfs_ensure_dir,
    .write_file = lfs_write_file,
    .read_file = lfs_read_file,
    .remove_file = lfs_remove_file,
    .exists = lfs_exists,
    .list_files = lfs_list_files,
    .ctx = NULL,
};

const offline_queue_backend_t *offline_queue_littlefs_backend(void)
{
    return &k_littlefs_backend;
}
