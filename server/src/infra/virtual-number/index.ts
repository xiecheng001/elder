/**
 * 虚拟号适配器 + Mock 实现。
 * @rule G-24/B-23 接单后绑定虚拟号，订单完成/取消释放，释放后解析失效
 */

export interface AllocatedNumber {
  elderId: string;
  virtualNo: string;
  providerNo: string;
}

export interface VirtualNumberBinding {
  orderId: string;
  virtualNo: string;
  status: 'BOUND' | 'RELEASED';
  boundAt: number;
  releasedAt: number | null;
}

export interface ResolveResult {
  valid: boolean;
  virtualNo: string | null;
  reason?: 'NOT_BOUND' | 'RELEASED';
}

export interface VirtualNumberAdapter {
  allocate(elderId: string): Promise<AllocatedNumber>;
  bind(orderId: string, virtualNo: string): Promise<VirtualNumberBinding>;
  resolveElderNumber(orderId: string): Promise<ResolveResult>;
  release(orderId: string): Promise<{ released: boolean }>;
}

interface MockBinding {
  orderId: string;
  virtualNo: string;
  status: 'BOUND' | 'RELEASED';
  boundAt: number;
  releasedAt: number | null;
}

/**
 * Mock 虚拟号：固定测试号段 + 内存绑定生命周期。
 * TODO: 接入真实运营商虚拟号服务（AXB 绑定 / 解绑 / 有效期管理）。
 */
export class MockVirtualNumberAdapter implements VirtualNumberAdapter {
  private seq = 0;
  private readonly bindings = new Map<string, MockBinding>();

  constructor(private readonly now: () => number = Date.now) {}

  async allocate(elderId: string): Promise<AllocatedNumber> {
    this.seq += 1;
    const suffix = String(this.seq).padStart(8, '0');
    return {
      elderId,
      virtualNo: `170${suffix}`,
      providerNo: `171${suffix}`,
    };
  }

  async bind(orderId: string, virtualNo: string): Promise<VirtualNumberBinding> {
    const binding: MockBinding = {
      orderId,
      virtualNo,
      status: 'BOUND',
      boundAt: this.now(),
      releasedAt: null,
    };
    this.bindings.set(orderId, binding);
    return { ...binding };
  }

  /**
   * 解析虚拟号：释放后一律失效。
   * @rule G-24 订单完成后虚拟号必须失效，避免持续骚扰老人
   */
  async resolveElderNumber(orderId: string): Promise<ResolveResult> {
    const binding = this.bindings.get(orderId);
    if (!binding) {
      return { valid: false, virtualNo: null, reason: 'NOT_BOUND' };
    }
    if (binding.status === 'RELEASED') {
      // 已释放：不再返回号码
      return { valid: false, virtualNo: null, reason: 'RELEASED' };
    }
    return { valid: true, virtualNo: binding.virtualNo };
  }

  async release(orderId: string): Promise<{ released: boolean }> {
    const binding = this.bindings.get(orderId);
    if (!binding) {
      return { released: false };
    }
    if (binding.status === 'RELEASED') {
      return { released: false };
    }
    binding.status = 'RELEASED';
    binding.releasedAt = this.now();
    // Rule G-24: 释放即解绑运营商关系，保留记录但号码不可再解析
    return { released: true };
  }
}
