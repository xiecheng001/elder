/**
 * @file ble_prov.h
 * @brief 无屏设备 BLE 配网（protocomm + NimBLE transport）。
 * @rule G-12 密码只写 NVS，日志不打印明文
 * @rule E-08 业务层不直接操作 BLE 协议栈
 *
 * 开机 NVS 无 Wi-Fi 凭据时进入 BLE 广播，子女小程序连接后把 JSON
 * `{"ssid":"...","password":"..."}` 写入 `wifi-config` 特征；固件保存到
 * NVS(netcfg) 并 1s 后重启，重启走 STA 连接。
 *
 * 注意：本模块与 ble_beacon 都会初始化 NimBLE，二者互斥（同一时刻只能启用一个）。
 */

#pragma once

#include <stdbool.h>

#include "domain/error_codes.h"

/**
 * @brief 启动 BLE 配网服务并开始广播。
 * @param device_id 设备 ID，用于生成广播名 "ElderCall-XXXX"
 * @return ERROR_CODE_NONE 成功；ERROR_CODE_INVALID_PARAM 参数为空；其余为初始化失败
 */
error_code_t ble_prov_start(const char *device_id);

/** 停止 BLE 配网（释放 NimBLE，供降级到 AP 配网前调用）。 */
void ble_prov_stop(void);

/** 当前是否处于 BLE 配网广播状态 */
bool ble_prov_active(void);
