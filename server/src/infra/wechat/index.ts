import { createHash } from 'node:crypto';
import type { WechatAuthPort, WechatPlatform, WechatSession } from '../../domain/ports';
import type { Logger } from '../logger';

/**
 * 微信服务端适配器。
 * - 配置 WX_APPID/WX_SECRET 时调用真实 code2Session 与手机号解密接口；
 * - 未配置时（本地/测试）用 code 哈希派生稳定 openid/unionid，便于联调完整登录闭环；
 * - 生产环境未配置凭据时直接拒绝，绝不返回伪造身份。
 *
 * @rule M-04 登录身份由服务端换取，客户端不可自声明
 * @rule B-16 凭据只来自环境变量
 */

const CODE2SESSION_URL = 'https://api.weixin.qq.com/sns/jscode2session';
const ACCESS_TOKEN_URL = 'https://api.weixin.qq.com/cgi-bin/token';
const PHONE_URL = 'https://api.weixin.qq.com/wxa/business/getuserphonenumber';
const REQUEST_TIMEOUT_MS = 5000;

interface Code2SessionResponse {
  openid?: string;
  unionid?: string;
  session_key?: string;
  errcode?: number;
  errmsg?: string;
}

interface AccessTokenResponse {
  access_token?: string;
  expires_in?: number;
  errcode?: number;
  errmsg?: string;
}

interface PhoneResponse {
  errcode?: number;
  errmsg?: string;
  phone_info?: { purePhoneNumber?: string; phoneNumber?: string };
}

function deriveId(prefix: string, code: string): string {
  return `${prefix}_${createHash('sha1').update(code).digest('hex').slice(0, 24)}`;
}

export class WechatAuthAdapter implements WechatAuthPort {
  private accessToken: { value: string; expiresAt: number } | null = null;

  constructor(
    private readonly appId: string | undefined,
    private readonly secret: string | undefined,
    private readonly logger: Logger,
    private readonly nodeEnv: string,
    private readonly now: () => number = Date.now,
  ) {}

  private get configured(): boolean {
    return Boolean(this.appId && this.secret);
  }

  private async fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await fetch(url, { ...init, signal: controller.signal });
      if (!response.ok) {
        throw new Error(`微信接口 HTTP ${response.status}`);
      }
      return (await response.json()) as T;
    } finally {
      clearTimeout(timer);
    }
  }

  async code2Session(code: string, platform: WechatPlatform): Promise<WechatSession> {
    if (!this.configured) {
      // 生产环境无凭据必须失败，避免伪造身份进入系统
      if (this.nodeEnv === 'production') {
        throw new Error('WX_APPID/WX_SECRET 未配置，无法完成微信登录');
      }
      this.logger.warn('微信凭据未配置，使用 Mock code2Session（仅限非生产环境）', { platform });
      return { openid: deriveId('mockopenid', code), unionid: deriveId('mockunionid', code) };
    }
    const url = `${CODE2SESSION_URL}?appid=${encodeURIComponent(this.appId!)}&secret=${encodeURIComponent(
      this.secret!,
    )}&js_code=${encodeURIComponent(code)}&grant_type=authorization_code`;
    const data = await this.fetchJson<Code2SessionResponse>(url);
    if (data.errcode || !data.openid) {
      this.logger.warn('微信 code2Session 失败', { errcode: data.errcode, errmsg: data.errmsg, platform });
      throw new Error(data.errmsg || '微信登录失败');
    }
    return { openid: data.openid, unionid: data.unionid ?? null };
  }

  private async getAccessToken(): Promise<string> {
    if (this.accessToken && this.accessToken.expiresAt > this.now()) {
      return this.accessToken.value;
    }
    const url = `${ACCESS_TOKEN_URL}?grant_type=client_credential&appid=${encodeURIComponent(
      this.appId!,
    )}&secret=${encodeURIComponent(this.secret!)}`;
    const data = await this.fetchJson<AccessTokenResponse>(url);
    if (data.errcode || !data.access_token) {
      throw new Error(data.errmsg || '微信 access_token 获取失败');
    }
    this.accessToken = {
      value: data.access_token,
      // 提前 5 分钟过期，避免边界失效
      expiresAt: this.now() + Math.max(60, (data.expires_in ?? 7200) - 300) * 1000,
    };
    return this.accessToken.value;
  }

  async getPhoneNumber(code: string): Promise<string | null> {
    if (!this.configured) {
      return null;
    }
    const token = await this.getAccessToken();
    const data = await this.fetchJson<PhoneResponse>(
      `${PHONE_URL}?access_token=${encodeURIComponent(token)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code }),
      },
    );
    if (data.errcode || !data.phone_info) {
      this.logger.warn('微信手机号解密失败', { errcode: data.errcode, errmsg: data.errmsg });
      return null;
    }
    return data.phone_info.purePhoneNumber ?? data.phone_info.phoneNumber ?? null;
  }
}
