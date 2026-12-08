import { describe, expect, it } from 'vitest';
import {
  computeCancelRefund,
  dueReminder,
  promoteScheduledOrder,
  validateScheduleCreate,
} from '../../src/domain/schedule';

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;

describe('预约生命周期（B-25~B-28/G-32~G-36）', () => {
  it('预约创建：未来且 ≤30 天通过', () => {
    const now = Date.now();
    expect(
      validateScheduleCreate({
        scheduleType: 'SCHEDULED',
        scheduledStartTime: now + 7 * DAY,
        now,
      }).ok,
    ).toBe(true);
  });

  it('预约创建：过去时间/超过 30 天拒绝', () => {
    const now = Date.now();
    expect(
      validateScheduleCreate({ scheduleType: 'SCHEDULED', scheduledStartTime: now - HOUR, now }).code,
    ).toBe('SCHEDULE_IN_PAST');
    expect(
      validateScheduleCreate({ scheduleType: 'SCHEDULED', scheduledStartTime: now + 31 * DAY, now }).code,
    ).toBe('SCHEDULE_TOO_FAR');
    expect(
      validateScheduleCreate({ scheduleType: 'SCHEDULED', scheduledStartTime: null, now }).code,
    ).toBe('SCHEDULE_TIME_REQUIRED');
  });

  it('转 PENDING_ACCEPT 幂等：第二次不再变更', () => {
    const now = Date.now();
    const scheduledStart = now + 10 * HOUR;
    const first = promoteScheduledOrder({
      scheduleStatus: 'SCHEDULED',
      status: 'PENDING_ACCEPT',
      scheduledStartTime: scheduledStart,
      now,
      paid: true,
    });
    expect(first.changed).toBe(true);
    expect(first.nextScheduleStatus).toBe('PENDING_ACCEPT');

    const second = promoteScheduledOrder({
      scheduleStatus: first.nextScheduleStatus,
      status: first.nextStatus,
      scheduledStartTime: scheduledStart,
      now,
      paid: true,
    });
    expect(second.changed).toBe(false);
  });

  it('未到提前窗口 / 未支付不转单', () => {
    const now = Date.now();
    const far = promoteScheduledOrder({
      scheduleStatus: 'SCHEDULED',
      status: 'PENDING_ACCEPT',
      scheduledStartTime: now + 30 * HOUR,
      now,
      paid: true,
    });
    expect(far.changed).toBe(false);
    const unpaid = promoteScheduledOrder({
      scheduleStatus: 'SCHEDULED',
      status: 'PENDING_PAY',
      scheduledStartTime: now + HOUR,
      now,
      paid: false,
    });
    expect(unpaid.changed).toBe(false);
  });

  it('取消退款：>2h 全额', () => {
    const now = Date.now();
    const result = computeCancelRefund({
      amountPaid: 100,
      scheduledStartTime: now + 3 * HOUR,
      now,
      departed: false,
      visitFee: 30,
    });
    expect(result.refundAmount).toBe(100);
    expect(result.rule).toBe('FULL_REFUND');
  });

  it('取消退款：≤2h 扣 20% 上限 30 元', () => {
    const now = Date.now();
    const small = computeCancelRefund({
      amountPaid: 100,
      scheduledStartTime: now + HOUR,
      now,
      departed: false,
      visitFee: 30,
    });
    expect(small.chargedAmount).toBe(20);
    expect(small.refundAmount).toBe(80);

    const large = computeCancelRefund({
      amountPaid: 300,
      scheduledStartTime: now + HOUR,
      now,
      departed: false,
      visitFee: 30,
    });
    expect(large.chargedAmount).toBe(30);
    expect(large.refundAmount).toBe(270);
  });

  it('取消退款：已出发按上门费', () => {
    const result = computeCancelRefund({
      amountPaid: 100,
      scheduledStartTime: Date.now() + HOUR,
      now: Date.now(),
      departed: true,
      visitFee: 30,
    });
    expect(result.chargedAmount).toBe(30);
    expect(result.refundAmount).toBe(70);
    expect(result.rule).toBe('VISIT_FEE');
  });

  it('提醒：24h 与 2h 各一次且优先 2h', () => {
    const now = Date.now();
    expect(dueReminder(now + 10 * HOUR, now, { h24: false, h2: false })).toBe('H24');
    expect(dueReminder(now + HOUR, now, { h24: false, h2: false })).toBe('H2');
    expect(dueReminder(now + HOUR, now, { h24: false, h2: true })).toBeNull();
    expect(dueReminder(now + 10 * HOUR, now, { h24: true, h2: false })).toBeNull();
  });
});
