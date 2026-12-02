export class DomainError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

export const forbidden = () => new DomainError('FORBIDDEN', '当前身份不能执行此操作', 403);
export const unauthorized = () =>
  new DomainError('UNAUTHORIZED', '会话已失效，请重新登录或加入岗位', 401);
