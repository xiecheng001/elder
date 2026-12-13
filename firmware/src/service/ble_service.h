/**
 * @file ble_service.h
 * @brief BLE 身份信标（接单人到达物理在场校验）+ 离线录音包近场中继。
 * @rule E-08 业务层不直接操作 BLE 协议栈，统一走本接口
 *
 * 设备启动后以可连接模式广播，广播包携带 deviceId；自定义 GATT 特征
 * （0xFFF1）必须经加密链路（LE Secure Connections）才能读取，读取返回由
 * deviceId + 动态因子生成的验证令牌。接单人 App 连接并成功读取即视为在场。
 *
 * 离线中继（Task 2）：
 *   - 0xFFF2 READ_ENC：分包读取 /littlefs/q/<eventId>.evt，
 *     包格式 [flags][nameLen][eventId][payload ≤160]，队列空返回 2 字节空包；
 *   - 0xFFF3 WRITE_ENC：写入 eventId 作为 ACK，固件删除对应缓存文件并推进下一个。
 */

#pragma once

#include "domain/error_codes.h"

/**
 * @brief 启动 BLE GATT Server 并开始可连接广播。
 * @param device_id NVS 中的设备 ID（广播包内携带，长度超过 24 字节时截断）
 * @return ERROR_CODE_NONE 成功；ERROR_CODE_INVALID_PARAM 参数为空；其余为初始化失败
 */
error_code_t ble_service_start(const char *device_id);

/**
 * @brief 停止广播（深睡会断电，此接口用于主动释放；可在休眠前调用）。
 */
void ble_service_stop(void);

/**
 * @brief 读取最近一次生成的验证令牌（调试/自检用，未启动返回空串）。
 */
const char *ble_service_token(void);
