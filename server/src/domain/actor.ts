/**
 * 请求主体角色（由 JWT 载荷解析，见 api/middleware 的 authRequired）。
 * @rule B-15 身份只解析，不在此处做资源归属校验
 */
export const ACTOR_ROLES = ['CHILD', 'ELDER', 'PROVIDER', 'OPS'] as const;
export type ActorRole = (typeof ACTOR_ROLES)[number];

export interface Actor {
  role: ActorRole;
  userId: string;
}

export function isActorRole(value: string): value is ActorRole {
  return (ACTOR_ROLES as readonly string[]).includes(value);
}
