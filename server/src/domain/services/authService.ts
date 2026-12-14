import { randomInt, randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { type ActorRole } from '../actor';
import { AppError } from '../errors';
import type {
  AuthCachePort,
  UserRecord,
  UserStore,
  WechatAuthPort,
  WechatPlatform,
} from '../ports';
import type { Logger } from '../../infra/logger';
import { maskPhone } from '../../infra/logger';

/**
 * 真实鉴权服务：短信验证码 / 密码 / 微信登录，统一签发 JWT。
 *
 * @rule M-04 登录成功后由服务端签发 token，客户端不可自声明身份
 * @rule B-16 签名密钥只来自环境变量
 * @rule G-11 日志中的手机号必须脱敏
 */

const SMS_CODE_TTL_SECONDS = 300;
const SMS_COOLDOWN_SECONDS = 60;
const SMS_DAILY_LIMIT = 10;
const BINDING_TOKEN_TTL = '10m';
const BINDING_TOKEN_SCOPE = 'wx_binding';

export const SMS_CODE_KEY = (phone: string): string => `sms:code:${phone}`;

export interface AuthServiceDeps {
  users: UserStore;
  cache: AuthCachePort;
  wechat: WechatAuthPort;
  logger: Logger;
  jwtSecret: string;
  jwtExpiresIn: string;
  /** 非生产环境把验证码写入日志，便于本地联调（生产必须为 false） */
  logSmsCode: boolean;
  /** 测试可注入固定验证码生成器 */
  codeGenerator?: () => string;
  now?: () => number;
}

export interface PublicUser {
  id: string;
  phone: string | null;
  /** null 表示已注册但未选择身份 */
  role: ActorRole | null;
  createdAt: number;
}

export interface AuthResult {
  token: string;
  expiresAt: number;
  user: PublicUser;
  /** 顶层冗余返回，便于小程序一次性取角色再决定跳转 */
  role?: ActorRole;
  /** true 表示还未选择身份，客户端应跳身份选择页 */
  needsRoleSelection?: boolean;
}

export interface WechatLoginResult extends Partial<AuthResult> {
  needsBinding?: boolean;
  bindingToken?: string;
  bindingExpiresIn?: number;
}

export interface WechatLoginInput {
  code: string;
  platform: WechatPlatform;
  /** 仅 H5/App 端由客户端声明；小程序端不传，由身份选择页写入 */
  role?: ActorRole;
  /** 微信 getPhoneNumber 下发的手机号 code，可选 */
  phoneCode?: string;
  /** 拒绝手机号授权时的降级路径：手机号 + 短信验证码 */
  phone?: string;
  otp?: string;
}

interface BindingPayload extends jwt.JwtPayload {
  scope: string;
  openid: string;
  unionid: string | null;
  role: ActorRole | null;
  platform: WechatPlatform;
}

function toPublicUser(user: UserRecord): PublicUser {
  return { id: user.id, phone: user.phone, role: user.role, createdAt: user.createdAt };
}

function badRequest(code: string, message: string): AppError {
  return new AppError(400, code, message);
}

function tooManyRequests(code: string, message: string): AppError {
  return new AppError(429, code, message);
}

export class AuthService {
  private readonly users: UserStore;
  private readonly cache: AuthCachePort;
  private readonly wechat: WechatAuthPort;
  private readonly logger: Logger;
  private readonly jwtSecret: string;
  private readonly jwtExpiresIn: string;
  private readonly logSmsCode: boolean;
  private readonly codeGenerator: () => string;
  private readonly now: () => number;

  constructor(deps: AuthServiceDeps) {
    this.users = deps.users;
    this.cache = deps.cache;
    this.wechat = deps.wechat;
    this.logger = deps.logger;
    this.jwtSecret = deps.jwtSecret;
    this.jwtExpiresIn = deps.jwtExpiresIn;
    this.logSmsCode = deps.logSmsCode;
    this.codeGenerator =
      deps.codeGenerator ?? (() => randomInt(0, 1_000_000).toString().padStart(6, '0'));
    this.now = deps.now ?? Date.now;
  }

  /**
   * 发送短信验证码：手机号与 IP 双维度限流，验证码存 Redis 5 分钟。
   * @rule 60 秒内最多 1 次、每天最多 10 次
   */
  async sendSmsCode(phone: string, ip?: string | null): Promise<{ expiresIn: number }> {
    const cooldownKey = `sms:cooldown:phone:${phone}`;
    if (!(await this.cache.set(cooldownKey, '1', { nx: true, ttlSeconds: SMS_COOLDOWN_SECONDS }))) {
      throw tooManyRequests('SMS_TOO_FREQUENT', '验证码发送过于频繁，请 60 秒后再试');
    }

    const phoneDaily = await this.cache.incr(`sms:daily:phone:${phone}`, 86_400);
    if (phoneDaily > SMS_DAILY_LIMIT) {
      throw tooManyRequests('SMS_DAILY_LIMIT', '该手机号今日验证码发送次数已达上限');
    }

    if (ip) {
      const ipCooldown = `sms:cooldown:ip:${ip}`;
      if (
        !(await this.cache.set(ipCooldown, '1', { nx: true, ttlSeconds: SMS_COOLDOWN_SECONDS }))
      ) {
        throw tooManyRequests('SMS_TOO_FREQUENT', '验证码发送过于频繁，请 60 秒后再试');
      }
      const ipDaily = await this.cache.incr(`sms:daily:ip:${ip}`, 86_400);
      if (ipDaily > SMS_DAILY_LIMIT) {
        throw tooManyRequests('SMS_DAILY_LIMIT', '当前网络今日验证码发送次数已达上限');
      }
    }

    const code = this.codeGenerator();
    await this.cache.set(SMS_CODE_KEY(phone), code, { ttlSeconds: SMS_CODE_TTL_SECONDS });

    // TODO: 接入真实短信网关后替换为网关调用；当前仅打印日志（脱敏手机号）。
    this.logger.info('发送短信验证码（Mock 网关）', {
      phone: maskPhone(phone),
      ...(this.logSmsCode ? { code } : {}),
    });
    return { expiresIn: SMS_CODE_TTL_SECONDS };
  }

  /** 校验并消费验证码（一次性，校验通过即删除）。 */
  private async verifyOtp(phone: string, otp: string): Promise<void> {
    const key = SMS_CODE_KEY(phone);
    const stored = await this.cache.get(key);
    if (!stored) {
      throw badRequest('OTP_EXPIRED', '验证码已过期，请重新获取');
    }
    if (stored !== otp) {
      throw badRequest('OTP_INVALID', '验证码不正确');
    }
    await this.cache.del(key);
  }

  /**
   * 验证码登录 / 自动注册；已存在账号始终以数据库中的角色为准。
   * 注册场景可同时提交密码，仅在新账号写入一次，不会覆盖已有密码。
   */
  async loginWithPhoneOtp(
    phone: string,
    otp: string,
    role: ActorRole,
    password?: string,
  ): Promise<AuthResult> {
    await this.verifyOtp(phone, otp);
    let user = await this.users.findByPhone(phone);
    if (!user) {
      // 运营账号不允许自助注册，避免公开接口提权到 OPS
      if (role === 'OPS') {
        throw new AppError(403, 'ROLE_FORBIDDEN', '运营账号不支持自助注册');
      }
      const now = this.now();
      user = await this.users.insert({
        id: `user_${randomUUID().replace(/-/g, '').slice(0, 24)}`,
        phone,
        passwordHash: password ? await bcrypt.hash(password, 10) : null,
        wxUnionid: null,
        wxOpenid: null,
        role,
        createdAt: now,
        updatedAt: now,
      });
    } else if (!user.role) {
      // 已注册未选身份（如微信一键登录建号）：验证码登录时补齐身份
      if (role === 'OPS') {
        throw new AppError(403, 'ROLE_FORBIDDEN', '运营账号不支持自助注册');
      }
      user = await this.users.update(user.id, { role });
    }
    return this.signToken(user);
  }

  /** 密码登录：bcrypt 校验，失败不区分“用户不存在/密码错误”。 */
  async loginWithPassword(phone: string, password: string): Promise<AuthResult> {
    const user = await this.users.findByPhone(phone);
    if (!user || !user.passwordHash) {
      throw new AppError(401, 'INVALID_CREDENTIALS', '手机号或密码不正确');
    }
    const matched = await bcrypt.compare(password, user.passwordHash);
    if (!matched) {
      throw new AppError(401, 'INVALID_CREDENTIALS', '手机号或密码不正确');
    }
    return this.signToken(user);
  }

  /**
   * 微信一键登录：支持手机号授权 code，或“手机号 + 短信验证码”降级路径。
   * - 老用户（有手机号 + 有身份）：直接签发 token
   * - 新用户 / 未选身份：签发 token + needsRoleSelection
   * - 完全拿不到手机号：下发 10 分钟 bindingToken（H5 绑定弹窗兜底）
   *
   * @rule M-04 身份由服务端 code2Session 换取
   */
  async loginWithWechat(input: WechatLoginInput): Promise<WechatLoginResult> {
    const session = await this.wechat.code2Session(input.code, input.platform);

    // 手机号来源：微信授权 code 优先，其次短信验证码降级
    let authorizedPhone: string | null = null;
    if (input.phoneCode) {
      authorizedPhone = await this.wechat.getPhoneNumber(input.phoneCode);
    } else if (input.phone && input.otp) {
      await this.verifyOtp(input.phone, input.otp);
      authorizedPhone = input.phone;
    }

    const wxUser = await this.findWechatUser(session.unionid, session.openid);
    if (wxUser) {
      let user = await this.syncWechatIds(wxUser, session.unionid, session.openid);
      if (!user.phone) {
        if (!authorizedPhone) {
          // 情况 B：只识别到微信身份，尚无手机号 → 走绑定流程
          return this.issueBindingToken(
            session.openid,
            session.unionid,
            input.platform,
            input.role ?? null,
          );
        }
        // 本次拿到手机号授权，直接补齐绑定
        await this.assertPhoneBelongsTo(user.id, authorizedPhone);
        user = await this.users.update(user.id, { phone: authorizedPhone });
      }
      // 情况 A / C：有手机号，按是否已选身份分流
      return this.resultForUser(user);
    }

    if (!authorizedPhone) {
      // 情况 B：微信新用户且未授手机号
      return this.issueBindingToken(
        session.openid,
        session.unionid,
        input.platform,
        input.role ?? null,
      );
    }

    // 手机号已归属其他账号：合并微信身份，避免重复建号
    const phoneUser = await this.users.findByPhone(authorizedPhone);
    if (phoneUser) {
      const merged = await this.users.update(phoneUser.id, {
        wxUnionid: session.unionid ?? phoneUser.wxUnionid,
        wxOpenid: session.openid,
      });
      return this.resultForUser(merged);
    }

    // 情况 C：全新用户，建号但不指定身份
    const role = input.role && input.role !== 'OPS' ? input.role : null;
    const now = this.now();
    const created = await this.users.insert({
      id: `user_${randomUUID().replace(/-/g, '').slice(0, 24)}`,
      phone: authorizedPhone,
      passwordHash: null,
      wxUnionid: session.unionid,
      wxOpenid: session.openid,
      role,
      createdAt: now,
      updatedAt: now,
    });
    return this.resultForUser(created);
  }

  /**
   * 微信绑定手机号：支持“手机号 + 验证码”与小程序 getPhoneNumber 的 code 两种方式。
   * 新用户绑定后不指定身份，由身份选择页通过 set-role 写入。
   */
  async bindPhone(input: {
    bindingToken: string;
    phone?: string;
    otp?: string;
    code?: string;
  }): Promise<AuthResult> {
    const payload = this.verifyBindingToken(input.bindingToken);

    let phone = input.phone;
    if (phone && input.otp) {
      await this.verifyOtp(phone, input.otp);
    } else if (input.code) {
      const resolved = await this.wechat.getPhoneNumber(input.code);
      if (!resolved) {
        throw badRequest(
          'WECHAT_PHONE_UNAVAILABLE',
          '微信手机号获取失败，请改用手机号 + 验证码绑定',
        );
      }
      phone = resolved;
    } else {
      throw badRequest('BINDING_REQUIRED', '请提供手机号 + 验证码，或微信手机号授权 code');
    }

    const wxUser = await this.findWechatUser(payload.unionid, payload.openid);
    const phoneUser = await this.users.findByPhone(phone);

    if (phoneUser && wxUser && phoneUser.id !== wxUser.id) {
      throw new AppError(409, 'PHONE_ALREADY_BOUND', '该手机号已绑定其他微信账号');
    }

    let user: UserRecord;
    if (phoneUser) {
      // 手机号账号已存在：把微信身份并入该账号，避免重复注册
      user = await this.users.update(phoneUser.id, {
        wxUnionid: payload.unionid ?? phoneUser.wxUnionid,
        wxOpenid: payload.openid,
      });
    } else if (wxUser) {
      user = await this.users.update(wxUser.id, {
        phone,
        wxUnionid: payload.unionid ?? wxUser.wxUnionid,
        wxOpenid: payload.openid,
      });
    } else {
      const now = this.now();
      // H5 端在登录时已声明固定角色（bindingToken 携带）；小程序端不声明，由 set-role 写入
      const declaredRole =
        payload.role && payload.role !== 'OPS' ? payload.role : null;
      user = await this.users.insert({
        id: `user_${randomUUID().replace(/-/g, '').slice(0, 24)}`,
        phone,
        passwordHash: null,
        wxUnionid: payload.unionid,
        wxOpenid: payload.openid,
        role: declaredRole,
        createdAt: now,
        updatedAt: now,
      });
    }
    return this.resultForUser(user);
  }

  /**
   * 当前登录用户基础资料（H5 个人中心）。
   * role 为 null 表示已注册但未选择身份。
   */
  async getProfile(userId: string): Promise<{ id: string; phone: string | null; role: ActorRole | null }> {
    const user = await this.users.findById(userId);
    if (!user) {
      throw new AppError(404, 'USER_NOT_FOUND', '账号不存在');
    }
    return { id: user.id, phone: user.phone, role: user.role };
  }

  /**
   * 选择身份：仅更新 users.role 并重新签发带角色的 JWT。
   * @rule B-15 身份由服务端写入，客户端只提交期望角色
   */
  async setRole(userId: string, role: ActorRole): Promise<AuthResult> {
    if (role === 'OPS') {
      throw new AppError(403, 'ROLE_FORBIDDEN', '运营账号不支持自助设置');
    }
    const user = await this.users.findById(userId);
    if (!user) {
      throw new AppError(404, 'USER_NOT_FOUND', '账号不存在');
    }
    const updated = await this.users.update(user.id, { role });
    return this.signToken(updated);
  }

  /** 有身份 → 正常 token；无身份 → token + needsRoleSelection。 */
  private resultForUser(user: UserRecord): AuthResult {
    const result = this.signToken(user);
    return user.role ? result : { ...result, needsRoleSelection: true };
  }

  private issueBindingToken(
    openid: string,
    unionid: string | null,
    platform: WechatPlatform,
    role: ActorRole | null,
  ): WechatLoginResult {
    const bindingPayload: BindingPayload = {
      scope: BINDING_TOKEN_SCOPE,
      openid,
      unionid,
      role,
      platform,
    };
    const bindingToken = jwt.sign(bindingPayload, this.jwtSecret, {
      algorithm: 'HS256',
      expiresIn: BINDING_TOKEN_TTL,
    });
    return { needsBinding: true, bindingToken, bindingExpiresIn: 600 };
  }

  /** 手机号唯一性：同一手机号已有其他账号时拒绝接管。 */
  private async assertPhoneBelongsTo(userId: string, phone: string): Promise<void> {
    const existing = await this.users.findByPhone(phone);
    if (existing && existing.id !== userId) {
      throw new AppError(409, 'PHONE_ALREADY_BOUND', '该手机号已绑定其他账号');
    }
  }

  private verifyBindingToken(token: string): BindingPayload {
    let decoded: jwt.JwtPayload | string;
    try {
      decoded = jwt.verify(token, this.jwtSecret, { algorithms: ['HS256'] });
    } catch {
      throw new AppError(401, 'BINDING_TOKEN_INVALID', '绑定凭证无效或已过期');
    }
    if (
      typeof decoded !== 'object' ||
      decoded === null ||
      decoded.scope !== BINDING_TOKEN_SCOPE ||
      typeof (decoded as BindingPayload).openid !== 'string'
    ) {
      throw new AppError(401, 'BINDING_TOKEN_INVALID', '绑定凭证无效或已过期');
    }
    return decoded as BindingPayload;
  }

  private async findWechatUser(
    unionid: string | null,
    openid: string,
  ): Promise<UserRecord | null> {
    if (unionid) {
      const byUnionid = await this.users.findByUnionid(unionid);
      if (byUnionid) {
        return byUnionid;
      }
    }
    return this.users.findByOpenid(openid);
  }

  /** 首次登录补齐 unionid/openid，保证后续多端可识别同一微信身份。 */
  private async syncWechatIds(
    user: UserRecord,
    unionid: string | null,
    openid: string,
  ): Promise<UserRecord> {
    const nextUnionid = unionid ?? user.wxUnionid;
    if (user.wxOpenid === openid && user.wxUnionid === nextUnionid) {
      return user;
    }
    return this.users.update(user.id, { wxOpenid: openid, wxUnionid: nextUnionid });
  }

  /**
   * 签发 JWT：载荷含 userId；已选身份时再带 role。
   * 未选身份的 token 只能访问 /auth/set-role，业务接口按角色拒绝。
   */
  signToken(user: UserRecord): AuthResult {
    const payload: Record<string, unknown> = { userId: user.id };
    if (user.role) {
      payload.role = user.role;
    }
    const token = jwt.sign(payload, this.jwtSecret, {
      algorithm: 'HS256',
      expiresIn: this.jwtExpiresIn as jwt.SignOptions['expiresIn'],
    });
    const decoded = jwt.decode(token) as { exp?: number } | null;
    return {
      token,
      expiresAt: (decoded?.exp ?? Math.floor(this.now() / 1000)) * 1000,
      user: toPublicUser(user),
      ...(user.role ? { role: user.role } : {}),
    };
  }
}
