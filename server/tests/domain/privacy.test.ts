import { describe, expect, it } from 'vitest';
import type { OrderRecord } from '../../src/domain/order';
import { filterOrderForActor, gradedAddress } from '../../src/domain/privacy';

function baseOrder(overrides: Partial<OrderRecord> = {}): OrderRecord {
  return {
    id: 'ord_1',
    deviceEventId: null,
    elderId: 'elder_1',
    childId: 'child_1',
    providerId: null,
    status: 'PENDING_ACCEPT',
    category: '陪诊',
    categoryConfidence: 0.9,
    serviceTask: null,
    priceRef: 100,
    priceFinal: 100,
    priceReason: null,
    paidBy: 'CHILD',
    elderAuthorizedVoice: false,
    notifiedElder: true,
    notifiedAt: 1,
    notifiedBy: 'child_1',
    completionType: null,
    completionEvidence: null,
    completionNote: null,
    scheduleType: 'IMMEDIATE',
    scheduledStartTime: null,
    scheduledEndTime: null,
    scheduleStatus: 'PENDING_ACCEPT',
    reminderSent: false,
    reminderSent24h: false,
    reminderSent2h: false,
    appointmentFee: 0,
    estimatedMinutes: 30,
    actualMinutes: null,
    difficulty: 1,
    distanceKm: 0,
    addressFull: '上海市浦东新区世纪大道 100 号 101 室',
    addressRegion: '上海市浦东新区',
    audioRef: 'audio/ord_1/manifest.opus',
    asrText: '老人说要去医院复查',
    childNote: '请多照顾老人',
    displayName: '张奶奶',
    isPaid: true,
    version: 1,
    createdAt: 100,
    updatedAt: 100,
    acceptedAt: null,
    departedAt: null,
    arrivedAt: null,
    startedAt: null,
    finishedAt: null,
    completedAt: null,
    cancelledAt: null,
    settlementFrozen: false,
    disputeDeadlineAt: null,
    ...overrides,
  };
}

describe('隐私过滤与地址分级（G-18/G-19/B-23）', () => {
  it('未授权子女看不到 audioRef/asrText', () => {
    const view = filterOrderForActor(baseOrder({ elderAuthorizedVoice: false }), 'CHILD');
    expect(view.audioRef).toBeUndefined();
    expect(view.asrText).toBeUndefined();
  });

  it('老人授权后子女可见 audioRef/asrText', () => {
    const view = filterOrderForActor(baseOrder({ elderAuthorizedVoice: true }), 'CHILD');
    expect(view.audioRef).toBe('audio/ord_1/manifest.opus');
    expect(view.asrText).toBe('老人说要去医院复查');
  });

  it('接单人端白名单不含 audioRef/asrText/子女备注', () => {
    const view = filterOrderForActor(baseOrder(), 'PROVIDER');
    expect(view.audioRef).toBeUndefined();
    expect(view.asrText).toBeUndefined();
    expect(view.childNote).toBeUndefined();
    expect(view.contactPhone).toBeUndefined();
    expect(Object.keys(view)).not.toContain('audioRef');
    expect(Object.keys(view)).not.toContain('asrText');
    expect(Object.keys(view)).not.toContain('childNote');
    expect(view.id).toBe('ord_1');
  });

  it('接单前服务方仅可见脱敏地址', () => {
    const order = baseOrder();
    expect(gradedAddress(order)).toBe('上海市浦东新区世纪大道**号');
    const view = filterOrderForActor(order, 'PROVIDER');
    expect(view.address).toBe('上海市浦东新区世纪大道**号');
  });

  it('接单后服务方可见完整地址', () => {
    const order = baseOrder({
      providerId: 'provider_1',
      acceptedAt: 200,
      status: 'ACCEPTED',
    });
    const view = filterOrderForActor(order, 'PROVIDER');
    expect(view.address).toBe('上海市浦东新区世纪大道 100 号 101 室');
    expect(gradedAddress(order)).toBe('上海市浦东新区世纪大道 100 号 101 室');
  });
});
