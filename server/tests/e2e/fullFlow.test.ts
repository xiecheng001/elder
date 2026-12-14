import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp, createInMemoryPlatform } from '../helpers/inMemoryPlatform';
import { authHeader } from '../helpers/auth';
import type { ActorRole } from '../../src/domain/actor';

/**
 * 端到端全链路（内存 doubles + supertest，不依赖 Docker）。
 * 覆盖：绑定设备 -> 设备事件 -> 自动成单 -> 支付 -> 接单 -> 履约 -> 完成确认，
 * 并在每一步校验隐私字段（G-18/G-19）与幂等（B-05/B-14）。
 */

const ELDER_ID = 'elder_e2e_1';
const CHILD_ID = 'child_e2e_1';
const PROVIDER_ID = 'provider_e2e_1';
const DEVICE_ID = 'dev_e2e_1';

/** 每次请求都携带真实签发的 JWT，旧 x-role/x-user-id 已废弃。 */
function headers(role: ActorRole, userId: string): Record<string, string> {
  return authHeader(role, userId);
}

function callEvent(eventId: string): Record<string, unknown> {
  return {
    schemaVersion: 1,
    eventId,
    deviceId: DEVICE_ID,
    firmwareVersion: '1.0.0',
    timestampMs: 1_700_000_000_000,
    type: 'CALL_TRIGGERED',
    audioRef: 'audio/medical-e2e.wav',
    nfc: { state: 'VERIFIED' },
    battery: { mv: 3300 },
    errorCode: 0,
  };
}

/** 设备求助自动成单默认开启语音授权：子女应能拿到 audioRef/asrText（G-18）。 */
function expectChildVoiceVisible(body: Record<string, unknown>): void {
  expect(body).toHaveProperty('audioRef');
  expect(body.elderAuthorizedVoice).toBe(true);
}

/** 服务方端任何响应都不得出现 audioRef/asrText（G-19）。 */
function expectProviderVoiceHidden(body: Record<string, unknown>): void {
  expect(body).not.toHaveProperty('audioRef');
  expect(body).not.toHaveProperty('asrText');
  expect(body).not.toHaveProperty('childNote');
}

describe('全链路 e2e：设备事件到订单完成', () => {
  it('从设备呼叫到子女确认完成，并保证幂等与隐私', async () => {
    const platform = createInMemoryPlatform();
    const app = createApp(platform.appDeps);
    // 子女与老人建立绑定（语音未授权），供自动成单判定 paidBy=CHILD
    await platform.bindings.upsert(ELDER_ID, CHILD_ID, false);

    // 1) 绑定设备到老人
    const bindRes = await request(app)
      .post('/api/v1/mock/device-binding')
      .send({ deviceId: DEVICE_ID, elderId: ELDER_ID });
    expect(bindRes.status).toBe(201);
    expect(bindRes.body.elderId).toBe(ELDER_ID);

    // 2) 模拟设备事件（CALL_TRIGGERED，Mock 分类器识别 medical -> 0.9）
    const eventRes = await request(app).post('/api/mock/device-event').send(callEvent('evt_e2e_1'));
    expect(eventRes.status).toBe(200);
    expect(eventRes.body.status).toBe('ACCEPTED');
    expect(eventRes.body.autoOrder.route).toBe('AUTO_ORDER');

    const orderId = String(eventRes.body.autoOrder.orderId);
    expect(orderId.length).toBeGreaterThan(0);

    // 自动成单后应写通知日志与审计
    expect(platform.ops.notifications.some((item) => item.status === 'AUTO_ORDER_CREATED')).toBe(true);
    expect(platform.ops.audits.some((item) => item.action === 'AUTO_ORDER_CREATED')).toBe(true);

    // 3) 重复 eventId 不重复成单（B-05）
    const dupEventRes = await request(app)
      .post('/api/mock/device-event')
      .send(callEvent('evt_e2e_1'));
    expect(dupEventRes.body.status).toBe('DUPLICATE');
    expect(platform.orderStore.all()).toHaveLength(1);

    // 4) 子女查看订单：PENDING_PAY，默认授权下语音字段可见
    const childView = await request(app)
      .get(`/api/v1/orders/${orderId}`)
      .set(headers('CHILD', CHILD_ID));
    expect(childView.status).toBe(200);
    expect(childView.body.status).toBe('PENDING_PAY');
    expect(childView.body.paidBy).toBe('CHILD');
    expectChildVoiceVisible(childView.body);

    // 5) 子女支付预下单
    const prepayRes = await request(app)
      .post(`/api/v1/orders/${orderId}/pay/prepay`)
      .set(headers('CHILD', CHILD_ID))
      .send({ openid: 'openid_child_e2e', platform: 'MINIPROGRAM' });
    expect(prepayRes.status).toBe(200);
    const outTradeNo = String(prepayRes.body.outTradeNo);
    expect(outTradeNo.length).toBeGreaterThan(0);
    expect(prepayRes.body.platform).toBe('MINIPROGRAM');
    expect(prepayRes.body.prepay.paySign).toMatch(/^[0-9a-f]+$/);
    // 支付预下单响应只含调起参数，不应携带语音字段
    expect(prepayRes.body).not.toHaveProperty('audioRef');

    // 6) Mock 支付成功回调 -> PENDING_ACCEPT
    const payRes = await request(app)
      .post('/api/mock/pay-callback')
      .send({ outTradeNo, result: 'SUCCESS' });
    expect(payRes.status).toBe(200);
    expect(payRes.body.applied).toBe(true);

    // 7) 重复 outTradeNo 不重复推进（B-14）
    const payAgainRes = await request(app)
      .post('/api/mock/pay-callback')
      .send({ outTradeNo, result: 'SUCCESS' });
    expect(payAgainRes.body.duplicate).toBe(true);
    expect(payAgainRes.body.applied).toBe(false);

    const afterPay = await request(app)
      .get(`/api/v1/orders/${orderId}`)
      .set(headers('CHILD', CHILD_ID));
    expect(afterPay.body.status).toBe('PENDING_ACCEPT');
    expectChildVoiceVisible(afterPay.body);

    // 8) 服务方接单；重复接单 409
    const acceptRes = await request(app)
      .post(`/api/v1/orders/${orderId}/accept`)
      .set(headers('PROVIDER', PROVIDER_ID));
    expect(acceptRes.status).toBe(200);
    expect(acceptRes.body.status).toBe('ACCEPTED');
    expectProviderVoiceHidden(acceptRes.body);

    const acceptAgain = await request(app)
      .post(`/api/v1/orders/${orderId}/accept`)
      .set(headers('PROVIDER', PROVIDER_ID));
    expect(acceptAgain.status).toBe(409);

    // 9) 出发 / 到达 / 开始服务
    const departRes = await request(app)
      .post(`/api/v1/orders/${orderId}/depart`)
      .set(headers('PROVIDER', PROVIDER_ID));
    expect(departRes.status).toBe(200);
    expect(departRes.body.status).toBe('DEPARTED');
    expectProviderVoiceHidden(departRes.body);

    const arriveRes = await request(app)
      .post(`/api/v1/orders/${orderId}/arrive`)
      .set(headers('PROVIDER', PROVIDER_ID))
      .send({ lat: 31.2304, lng: 104.0665, bleVerified: true, bleRssi: -55 });
    expect(arriveRes.status).toBe(200);
    expect(arriveRes.body.status).toBe('ARRIVED');
    expectProviderVoiceHidden(arriveRes.body);

    const startRes = await request(app)
      .post(`/api/v1/orders/${orderId}/start`)
      .set(headers('PROVIDER', PROVIDER_ID));
    expect(startRes.status).toBe(200);
    expect(startRes.body.status).toBe('IN_SERVICE');
    expectProviderVoiceHidden(startRes.body);

    // 10) 证据直传：presign -> Mock 对象落地 -> attach
    const presignRes = await request(app)
      .post(`/api/v1/orders/${orderId}/evidence/presign`)
      .set(headers('PROVIDER', PROVIDER_ID))
      .send({ contentType: 'image/jpeg', fileName: 'report.jpg' });
    expect(presignRes.status).toBe(200);
    const objectKey = String(presignRes.body.objectKey);
    expect(objectKey.startsWith(`evidence/${orderId}/`)).toBe(true);

    platform.oss.registerMockObject(objectKey, 1024, 'image/jpeg');
    const attachRes = await request(app)
      .post(`/api/v1/orders/${orderId}/evidence`)
      .set(headers('PROVIDER', PROVIDER_ID))
      .send({ objectKey, sizeBytes: 1024, contentType: 'image/jpeg', kind: 'MEDICAL' });
    expect(attachRes.status).toBe(201);
    expectProviderVoiceHidden(attachRes.body);

    // 11) 陪诊类完成：医嘱摘要 + 报告照片 + 身体状况简述
    const completeRes = await request(app)
      .post(`/api/v1/orders/${orderId}/complete`)
      .set(headers('PROVIDER', PROVIDER_ID))
      .send({
        completionType: 'MEDICAL',
        actualMinutes: 32,
        medicalSummary: '已完成检查，医嘱已记录',
        reportPhotos: [objectKey],
        conditionNote: '状态平稳',
      });
    expect(completeRes.status).toBe(200);
    expect(completeRes.body.order.status).toBe('PENDING_CONFIRM');
    expectProviderVoiceHidden(completeRes.body.order);

    // 12) 子女确认 -> COMPLETED
    const confirmRes = await request(app)
      .post(`/api/v1/orders/${orderId}/confirm`)
      .set(headers('CHILD', CHILD_ID));
    expect(confirmRes.status).toBe(200);
    expect(confirmRes.body.status).toBe('COMPLETED');
    expectChildVoiceVisible(confirmRes.body);

    // 完成后虚拟号释放（G-24）
    const virtual = await platform.payments.findVirtualNumber(orderId);
    expect(virtual?.status).toBe('RELEASED');
  });

  it('老人关闭语音授权后，子女端不再返回 audioRef/asrText', async () => {
    const platform = createInMemoryPlatform();
    const app = createApp(platform.appDeps);
    await platform.bindings.upsert(ELDER_ID, CHILD_ID, true);
    await request(app)
      .post('/api/v1/mock/device-binding')
      .send({ deviceId: DEVICE_ID, elderId: ELDER_ID });

    const eventRes = await request(app).post('/api/mock/device-event').send(callEvent('evt_voice_off'));
    const orderId = String(eventRes.body.autoOrder.orderId);

    // 老人（或运营）主动关闭语音授权，同步刷新订单授权位
    await platform.bindings.setVoiceAuthorization(ELDER_ID, CHILD_ID, false);
    await platform.orderStore.setElderVoiceAuthorization(ELDER_ID, false);

    const childView = await request(app)
      .get(`/api/v1/orders/${orderId}`)
      .set(headers('CHILD', CHILD_ID));
    expect(childView.status).toBe(200);
    expect(childView.body.elderAuthorizedVoice).toBe(false);
    expect(childView.body).not.toHaveProperty('audioRef');
    expect(childView.body).not.toHaveProperty('asrText');

    // 关闭后子女也无法通过语音接口取到签名 URL
    const audioRes = await request(app)
      .get(`/api/v1/orders/${orderId}/audio`)
      .set(headers('CHILD', CHILD_ID));
    expect(audioRes.status).toBe(403);
  });
});

describe('生产环境 Mock 入口不可达', () => {
  it('NODE_ENV=production 时 pay-callback 与 device-event 均 404', async () => {
    const platform = createInMemoryPlatform();
    const app = createApp({ ...platform.appDeps, nodeEnv: 'production' });

    const payRes = await request(app)
      .post('/api/mock/pay-callback')
      .send({ outTradeNo: 'MOCK_ANY', result: 'SUCCESS' });
    expect(payRes.status).toBe(404);

    const eventRes = await request(app)
      .post('/api/mock/device-event')
      .send(callEvent('evt_prod_forbidden'));
    expect(eventRes.status).toBe(404);
  });
});
