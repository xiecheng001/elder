import { describe, expect, it } from 'vitest';
import { StateTransitionError } from '../../src/domain/errors';
import {
  assertTransition,
  canTransition,
  isTerminal,
} from '../../src/domain/stateMachine';

describe('订单状态机（B-09/G-20）', () => {
  it('合法迁移逐级通过', () => {
    const path = [
      'PENDING_PAY',
      'PENDING_ACCEPT',
      'ACCEPTED',
      'DEPARTED',
      'ARRIVED',
      'IN_SERVICE',
      'PENDING_CONFIRM',
      'COMPLETED',
    ] as const;
    for (let index = 0; index < path.length - 1; index += 1) {
      expect(() => assertTransition(path[index], path[index + 1])).not.toThrow();
      expect(canTransition(path[index], path[index + 1])).toBe(true);
    }
  });

  it('PENDING_ACCEPT 直接 COMPLETED 抛 409', () => {
    try {
      assertTransition('PENDING_ACCEPT', 'COMPLETED');
      throw new Error('应当抛错');
    } catch (error) {
      expect(error).toBeInstanceOf(StateTransitionError);
      expect((error as StateTransitionError).statusCode).toBe(409);
      expect((error as StateTransitionError).code).toBe('ILLEGAL_STATE_TRANSITION');
    }
  });

  it('终态不可再迁移', () => {
    expect(isTerminal('COMPLETED')).toBe(true);
    expect(isTerminal('CANCELLED')).toBe(true);
    expect(isTerminal('PENDING_CONFIRM')).toBe(false);
    expect(() => assertTransition('COMPLETED', 'PENDING_ACCEPT')).toThrow(StateTransitionError);
    expect(() => assertTransition('CANCELLED', 'COMPLETED')).toThrow(StateTransitionError);
  });

  it('争议只允许裁决到终态', () => {
    expect(canTransition('DISPUTED', 'COMPLETED')).toBe(true);
    expect(canTransition('DISPUTED', 'CANCELLED')).toBe(true);
    expect(canTransition('DISPUTED', 'PENDING_ACCEPT')).toBe(false);
  });
});
