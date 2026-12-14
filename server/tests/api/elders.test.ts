import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { createApp, createInMemoryPlatform, type InMemoryPlatform } from '../helpers/inMemoryPlatform';
import { authHeader } from '../helpers/auth';

/**
 * 我的长辈（绑定管理）：列表 / 绑定姓名 / 解绑。
 * @rule B-15 绑定关系是子女访问老人资源的前提，解绑后立即失效
 */

const CHILD = 'child_elder_list_1';
const PATH = '/api/v1/elders';

describe('长辈绑定管理', () => {
  let platform: InMemoryPlatform;
  let app: Express;

  beforeEach(() => {
    platform = createInMemoryPlatform();
    app = createApp(platform.appDeps);
  });

  it('绑定后列表返回长辈姓名，解绑后列表为空', async () => {
    const bind = await request(app)
      .post(`${PATH}/elder_a/bind`)
      .set(authHeader('CHILD', CHILD))
      .send({ elderName: '张桂英' });
    expect(bind.status).toBe(201);
    expect(bind.body.elderName).toBe('张桂英');
    expect(bind.body.voiceAuthorized).toBe(true);

    const list = await request(app).get(PATH).set(authHeader('CHILD', CHILD));
    expect(list.status).toBe(200);
    expect(list.body.items).toHaveLength(1);
    expect(list.body.items[0].elderId).toBe('elder_a');
    expect(list.body.items[0].elderName).toBe('张桂英');

    const unbind = await request(app)
      .delete(`${PATH}/elder_a/unbind`)
      .set(authHeader('CHILD', CHILD));
    expect(unbind.status).toBe(200);
    expect(unbind.body.removed).toBe(true);

    const after = await request(app).get(PATH).set(authHeader('CHILD', CHILD));
    expect(after.body.items).toHaveLength(0);
  });

  it('重复解绑返回 403，其他角色不可解绑', async () => {
    await request(app)
      .post(`${PATH}/elder_b/bind`)
      .set(authHeader('CHILD', CHILD))
      .send({});

    const again = await request(app)
      .delete(`${PATH}/elder_b/unbind`)
      .set(authHeader('CHILD', CHILD));
    expect(again.status).toBe(200);

    const duplicate = await request(app)
      .delete(`${PATH}/elder_b/unbind`)
      .set(authHeader('CHILD', CHILD));
    expect(duplicate.status).toBe(403);

    const provider = await request(app)
      .delete(`${PATH}/elder_b/unbind`)
      .set(authHeader('PROVIDER', 'provider_x'));
    expect(provider.status).toBe(403);
    expect(provider.body.code).toBe('UNBIND_FORBIDDEN');
  });
});
