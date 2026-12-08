/** 统一业务错误：API 层据此输出 {code,message,details} 并映射 HTTP 状态码。 */
export class AppError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

/**
 * 非法状态迁移错误。
 * @rule B-09 禁止跳过状态，非法跳转统一 409
 */
export class StateTransitionError extends AppError {
  constructor(
    public readonly from: string,
    public readonly to: string,
  ) {
    super(409, 'ILLEGAL_STATE_TRANSITION', `非法状态迁移: ${from} -> ${to}`);
    this.name = 'StateTransitionError';
  }
}

export function badRequest(code: string, message: string, details?: unknown): AppError {
  return new AppError(400, code, message, details);
}

export function forbidden(code: string, message: string): AppError {
  return new AppError(403, code, message);
}

export function notFound(code: string, message: string): AppError {
  return new AppError(404, code, message);
}

export function conflict(code: string, message: string): AppError {
  return new AppError(409, code, message);
}
