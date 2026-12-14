import { badRequest, forbidden } from '../errors';
import type { Actor } from '../actor';
import type { BindingRecord, BindingStore, OpsStore, OrderStore } from '../ports';
import type { Logger } from '../../infra/logger';

/**
 * 老人-子女绑定与语音授权。
 * @rule B-15 子女查询/代下单前必须校验绑定关系
 * @rule G-30 多子女各自独立成单，均可查看老人订单
 */
export class BindingService {
  constructor(
    private readonly deps: {
      bindings: BindingStore;
      orders: OrderStore;
      ops: OpsStore;
      logger: Logger;
    },
  ) {}

  /**
   * 查询当前账号的绑定关系。
   * 子女返回自己绑定的老人；老人返回绑定到自己名下的子女。
   * @rule B-15 绑定关系是子女访问老人资源的前提
   */
  async listBindings(actor: Actor): Promise<BindingRecord[]> {
    if (actor.role === 'CHILD') {
      return this.deps.bindings.listByChild(actor.userId);
    }
    if (actor.role === 'ELDER') {
      return this.deps.bindings.listByElder(actor.userId);
    }
    throw forbidden('BINDINGS_FORBIDDEN', '仅子女或老人可查看绑定关系');
  }

  async bind(
    actor: Actor,
    elderId: string,
    // 语音默认开启：未显式传参时按 true 处理
    voiceAuthorized = true,
    childIdInput?: string,
    elderName?: string,
  ): Promise<BindingRecord> {
    let childId: string;
    if (actor.role === 'CHILD') {
      if (childIdInput && childIdInput !== actor.userId) {
        throw forbidden('BIND_FORBIDDEN', '子女只能绑定自己');
      }
      childId = actor.userId;
    } else if (actor.role === 'OPS') {
      if (!childIdInput) {
        throw badRequest('CHILD_ID_REQUIRED', '运营绑定必须提供 childId');
      }
      childId = childIdInput;
    } else {
      throw forbidden('BIND_FORBIDDEN', '仅子女或运营可执行绑定');
    }
    const binding = await this.deps.bindings.upsert(
      elderId,
      childId,
      voiceAuthorized,
      elderName?.trim() || null,
    );
    await this.deps.ops.insertAudit({
      actorId: actor.userId,
      actorRole: actor.role,
      action: 'ELDER_CHILD_BIND',
      targetType: 'ELDER',
      targetId: elderId,
      details: { childId, voiceAuthorized, elderName: elderName ?? null },
    });
    this.deps.logger.info('绑定关系已建立', { elderId, childId, voiceAuthorized });
    return binding;
  }

  /**
   * 解绑：仅子女可解除自己与长辈的绑定关系。
   * @rule B-15 解绑后子女不再拥有该长辈的查看/代下单权限
   */
  async unbind(actor: Actor, elderId: string): Promise<{ elderId: string; removed: boolean }> {
    if (actor.role !== 'CHILD') {
      throw forbidden('UNBIND_FORBIDDEN', '仅子女可解除绑定');
    }
    const removed = await this.deps.bindings.remove(elderId, actor.userId);
    if (!removed) {
      // 幂等：重复解绑按不存在处理，避免前端重复点击报错
      throw forbidden('BINDING_NOT_FOUND', '绑定关系不存在或已解除');
    }
    await this.deps.ops.insertAudit({
      actorId: actor.userId,
      actorRole: actor.role,
      action: 'ELDER_CHILD_UNBIND',
      targetType: 'ELDER',
      targetId: elderId,
      details: { childId: actor.userId },
    });
    this.deps.logger.info('绑定关系已解除', { elderId, childId: actor.userId });
    return { elderId, removed: true };
  }

  /**
   * 老人单独授权语音；未授权时子女端不可见 audioRef/ASR。
   * @rule G-18 语音授权必须由老人本人（或运营）操作
   */
  async authorizeVoice(
    actor: Actor,
    elderId: string,
    authorized: boolean,
    childId?: string,
  ): Promise<{
    elderId: string;
    voiceAuthorized: boolean;
    childIds: string[];
    updatedOrders: number;
  }> {
    if (actor.role === 'ELDER') {
      if (actor.userId !== elderId) {
        // Rule G-18: 只有老人本人可授权自己订单的语音给子女
        throw forbidden('VOICE_AUTH_FORBIDDEN', '老人只能授权自己的语音');
      }
    } else if (actor.role !== 'OPS') {
      throw forbidden('VOICE_AUTH_FORBIDDEN', '仅老人本人或运营可操作语音授权');
    }

    let targets: string[] = [];
    if (childId) {
      const updated = await this.deps.bindings.setVoiceAuthorization(elderId, childId, authorized);
      if (!updated) {
        throw badRequest('BINDING_NOT_FOUND', '绑定关系不存在');
      }
      targets = [childId];
    } else {
      const all = await this.deps.bindings.listByElder(elderId);
      for (const binding of all) {
        await this.deps.bindings.setVoiceAuthorization(elderId, binding.childId, authorized);
      }
      targets = all.map((binding) => binding.childId);
    }
    const updatedOrders = await this.deps.orders.setElderVoiceAuthorization(elderId, authorized);
    await this.deps.ops.insertAudit({
      actorId: actor.userId,
      actorRole: actor.role,
      action: 'VOICE_AUTHORIZATION',
      targetType: 'ELDER',
      targetId: elderId,
      details: { authorized, childIds: targets, updatedOrders },
    });
    return { elderId, voiceAuthorized: authorized, childIds: targets, updatedOrders };
  }
}
