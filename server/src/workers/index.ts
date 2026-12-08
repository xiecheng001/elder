import { tickAutoConfirmErrand } from './autoConfirmErrand';
import { tickDispatchEscalation } from './dispatchEscalation';
import { tickRetentionCleanup } from './retentionCleanup';
import { tickScheduleToPendingAccept } from './scheduleToPendingAccept';
import { tickScheduleReminders } from './scheduleReminders';
import type { WorkerDeps } from './types';

export * from './types';
export * from './scheduleToPendingAccept';
export * from './scheduleReminders';
export * from './autoConfirmErrand';
export * from './dispatchEscalation';
export * from './retentionCleanup';

/** 执行一轮所有 worker（集成测试/脚本可调用）。 */
export async function runWorkersOnce(deps: WorkerDeps): Promise<void> {
  await tickScheduleToPendingAccept(deps);
  await tickScheduleReminders(deps);
  await tickAutoConfirmErrand(deps);
  await tickDispatchEscalation(deps);
  await tickRetentionCleanup(deps);
}

/**
 * 定时任务入口：每分钟执行一轮，各任务失败只记录不互相阻塞。
 * @rule B-11/B-27/G-34 定时转单/提醒/升级
 */
export function startWorkers(deps: WorkerDeps, intervalMs = 60_000): () => void {
  const timers = [
    setInterval(() => {
      void tickScheduleToPendingAccept(deps).catch((error) =>
        deps.logger.error('scheduleToPendingAccept 失败', { error: String(error) }),
      );
    }, intervalMs),
    setInterval(() => {
      void tickScheduleReminders(deps).catch((error) =>
        deps.logger.error('scheduleReminders 失败', { error: String(error) }),
      );
    }, intervalMs),
    setInterval(() => {
      void tickAutoConfirmErrand(deps).catch((error) =>
        deps.logger.error('autoConfirmErrand 失败', { error: String(error) }),
      );
    }, intervalMs),
    setInterval(() => {
      void tickDispatchEscalation(deps).catch((error) =>
        deps.logger.error('dispatchEscalation 失败', { error: String(error) }),
      );
    }, intervalMs),
    setInterval(() => {
      void tickRetentionCleanup(deps).catch((error) =>
        deps.logger.error('retentionCleanup 失败', { error: String(error) }),
      );
    }, intervalMs),
  ];
  for (const timer of timers) {
    timer.unref?.();
  }
  return () => {
    for (const timer of timers) {
      clearInterval(timer);
    }
  };
}
