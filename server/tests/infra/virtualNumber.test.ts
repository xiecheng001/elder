import { describe, expect, it } from 'vitest';
import { MockVirtualNumberAdapter } from '../../src/infra/virtual-number';

describe('Mock 虚拟号适配器（G-24/B-23）', () => {
  it('allocate/bind 后可解析', async () => {
    const adapter = new MockVirtualNumberAdapter();
    const allocated = await adapter.allocate('elder_1');
    expect(allocated.virtualNo).toMatch(/^170\d{8}$/);
    await adapter.bind('ord_1', allocated.virtualNo);
    const resolved = await adapter.resolveElderNumber('ord_1');
    expect(resolved.valid).toBe(true);
    expect(resolved.virtualNo).toBe(allocated.virtualNo);
  });

  it('release 后解析失效', async () => {
    const adapter = new MockVirtualNumberAdapter();
    const allocated = await adapter.allocate('elder_1');
    await adapter.bind('ord_1', allocated.virtualNo);
    await adapter.release('ord_1');
    const resolved = await adapter.resolveElderNumber('ord_1');
    expect(resolved.valid).toBe(false);
    expect(resolved.virtualNo).toBeNull();
    expect(resolved.reason).toBe('RELEASED');
  });

  it('未绑定订单解析返回 NOT_BOUND', async () => {
    const adapter = new MockVirtualNumberAdapter();
    const resolved = await adapter.resolveElderNumber('ord_missing');
    expect(resolved.valid).toBe(false);
    expect(resolved.reason).toBe('NOT_BOUND');
  });
});
