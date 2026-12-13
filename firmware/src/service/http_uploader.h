/**
 * @file http_uploader.h
 * @brief 通过 4G 模组 AT 指令上传本地文件（HTTP POST，Task 2）。
 * @rule E-08 AT 交互只在 comm/ 实现，业务层只调用 upload_file_via_http
 * @rule E-12 上传失败保留本地文件，等待下次开机补传
 */

#pragma once

#include "domain/error_codes.h"

/**
 * @brief 用模组 HTTP AT 通道上传一个本地文件（application/octet-stream）。
 *
 * 流程：HTTPINIT -> HTTPPARA(URL/CONTENT) -> HTTPDATA -> 原始字节 -> HTTPACTION=1
 *       -> 解析 +HTTPACTION URC 状态码 -> HTTPTERM。
 *
 * @param url      完整 HTTP 地址（http://host:port/path）
 * @param filepath LittleFS/VFS 路径，如 /littlefs/rec/<eventId>/chunk_0.opus
 * @return ERROR_CODE_NONE 表示 HTTP 200 且文件已删除；
 *         ERROR_CODE_NETWORK 表示失败（文件保留，供下次补传）；
 *         ERROR_CODE_INVALID_PARAM 参数/文件非法。
 */
error_code_t upload_file_via_http(const char *url, const char *filepath);
