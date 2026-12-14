/**
 * 子女端 API 客户端。
 * 与后端 server 通过 HTTP 互通：默认走 Vite 代理的 /api；
 * 独立部署时用 VITE_API_BASE_URL 指向网关。
 *
 * 鉴权使用服务端签发的 JWT：登录后保存 token 到 localStorage，
 * 请求统一携带 Authorization: Bearer <token>（不再发送 x-role / x-user-id）。
 */
import axios, { type AxiosInstance } from 'axios';

const BASE_URL: string = import.meta.env.VITE_API_BASE_URL || '';

const ROLE = 'CHILD';

const http: AxiosInstance = axios.create({
  baseURL: BASE_URL,
  timeout: 10000,
  headers: { 'Content-Type': 'application/json' },
});

function currentUserId(): string {
  return localStorage.getItem('child_user_id') || '';
}

http.interceptors.request.use((config) => {
  const token = localStorage.getItem('child_token');
  if (token) {
    config.headers.set('Authorization', `Bearer ${token}`);
  }
  return config;
});

http.interceptors.response.use(
  (resp) => resp,
  (error) => {
    const status = error?.response?.status;
    const message = error?.response?.data?.message || error.message || '网络错误';
    if (status === 401) {
      localStorage.removeItem('child_token');
      localStorage.removeItem('child_user_id');
      if (location.hash !== '#/login') {
        location.hash = '#/login';
      }
    }
    return Promise.reject(new Error(message));
  },
);

export interface AuthUser {
  id: string;
  phone: string | null;
  role: string;
  createdAt: number;
}

export interface AuthResult {
  token: string;
  expiresAt: number;
  user: AuthUser;
}

/** 当前账号资料：role 为 null 表示已注册但未选择身份。 */
export interface MeResult {
  id: string;
  phone: string | null;
  role: string | null;
}

/** 长辈绑定关系。 */
export interface ElderBinding {
  elderId: string;
  childId: string;
  elderName: string | null;
  voiceAuthorized: boolean;
}

/** 微信登录：已绑定手机号返回 token，否则返回 10 分钟 bindingToken。 */
export interface WechatLoginResult {
  token?: string;
  expiresAt?: number;
  user?: AuthUser;
  needsBinding?: boolean;
  bindingToken?: string;
  bindingExpiresIn?: number;
}

function saveAuth(result: AuthResult): AuthResult {
  if (result.user?.id) {
    localStorage.setItem('child_user_id', result.user.id);
  }
  if (result.token) {
    localStorage.setItem('child_token', result.token);
  }
  return result;
}

export const api = {
  /** 发送短信验证码（服务端 60 秒 / 每日 10 次限流）。 */
  async sendSmsCode(phone: string): Promise<{ expiresIn: number }> {
    const { data } = await http.post('/api/v1/auth/sms/send', { phone });
    return data as { expiresIn: number };
  },

  /** 验证码登录（未注册时自动建号；注册页可同时写入密码）。 */
  async loginWithOtp(phone: string, otp: string, password?: string): Promise<AuthResult> {
    const { data } = await http.post('/api/v1/auth/login/phone-otp', {
      phone,
      otp,
      role: ROLE,
      ...(password ? { password } : {}),
    });
    return saveAuth(data as AuthResult);
  },

  /** 密码登录。 */
  async loginWithPassword(phone: string, password: string): Promise<AuthResult> {
    const { data } = await http.post('/api/v1/auth/login/password', { phone, password });
    return saveAuth(data as AuthResult);
  },

  /** H5 微信登录：code 由微信授权回调提供（本地联调可用 Mock code）。 */
  async loginWithWechat(code: string): Promise<WechatLoginResult> {
    const { data } = await http.post('/api/v1/auth/login/wechat', {
      code,
      role: ROLE,
      platform: 'H5',
    });
    const result = data as WechatLoginResult;
    if (result.token && result.user) {
      saveAuth(result as AuthResult);
    }
    return result;
  },

  /** 微信登录后绑定手机号（手机号 + 验证码）。 */
  async bindPhone(bindingToken: string, phone: string, otp: string): Promise<AuthResult> {
    const { data } = await http.post('/api/v1/auth/bind-phone', { bindingToken, phone, otp });
    return saveAuth(data as AuthResult);
  },

  /** 当前登录账号资料（个人中心头部展示）。 */
  async getMe(): Promise<MeResult> {
    const { data } = await http.get('/api/v1/users/me');
    return data as MeResult;
  },

  /** 切换身份：服务端写入 users.role 并回发新 token。 */
  async setRole(role: string): Promise<AuthResult> {
    const { data } = await http.post('/api/v1/auth/set-role', { role });
    return data as AuthResult;
  },

  /** 我的长辈：当前账号的绑定关系。 */
  async listElders(): Promise<ElderBinding[]> {
    const { data } = await http.get('/api/v1/elders');
    return data.items ?? [];
  },

  /** 添加老人（手机号作为绑定编号，姓名用于列表展示）。 */
  async bindElder(elderId: string, elderName: string): Promise<ElderBinding> {
    const { data } = await http.post(`/api/v1/elders/${encodeURIComponent(elderId)}/bind`, {
      elderName,
      voiceAuthorized: true,
    });
    return data as ElderBinding;
  },

  /** 解除与长辈的绑定。 */
  async unbindElder(elderId: string): Promise<void> {
    await http.delete(`/api/v1/elders/${encodeURIComponent(elderId)}/unbind`);
  },

  isLoggedIn(): boolean {
    return !!localStorage.getItem('child_token');
  },

  logout(): void {
    localStorage.removeItem('child_token');
    localStorage.removeItem('child_user_id');
  },

  getUserId(): string {
    return currentUserId();
  },

  async listOrders(): Promise<Order[]> {
    const { data } = await http.get('/api/v1/orders', { params: { role: ROLE } });
    return data.items ?? [];
  },

  /** 老人授权后可获取订单语音的短期签名地址。 */
  async getOrderAudio(id: string): Promise<{ url: string; expiresAt: number }> {
    const { data } = await http.get(`/api/v1/orders/${id}/audio`);
    return data as { url: string; expiresAt: number };
  },

  async getOrder(id: string): Promise<Order> {
    const { data } = await http.get(`/api/v1/orders/${id}`);
    return data;
  },

  async createOrder(payload: CreateOrderPayload): Promise<Order> {
    const { data } = await http.post('/api/v1/orders', payload);
    return data;
  },

  async cancelOrder(id: string, reason?: string): Promise<Order> {
    const { data } = await http.post(`/api/v1/orders/${id}/cancel`, { reason });
    return data;
  },

  async confirmOrder(id: string): Promise<Order> {
    const { data } = await http.post(`/api/v1/orders/${id}/confirm`);
    return data;
  },

  async disputeOrder(id: string, reason: string): Promise<Order> {
    const { data } = await http.post(`/api/v1/orders/${id}/dispute`, { reason });
    return data;
  },

  /** 订单完成后评价：一单一评。 */
  async reviewOrder(id: string, payload: ReviewPayload): Promise<Review> {
    const { data } = await http.post(`/api/v1/orders/${id}/review`, payload);
    return data as Review;
  },

  /** 预下单：子女端为 H5，服务端据 platform 返回收银台跳转地址。 */
  async prepay(id: string): Promise<PrepayResult> {
    const { data } = await http.post(`/api/v1/orders/${id}/pay/prepay`, { platform: 'H5' });
    return data;
  },

  /**
   * 发起支付：H5 返回 mweb_url 时跳转微信收银台。
   * @rule M-06 由微信 H5 收银台接管支付，前端不本地改订单状态，支付后仍以服务端订单状态为准
   */
  async pay(id: string): Promise<PrepayResult> {
    const result = await this.prepay(id);
    if (result.mweb_url) {
      // Rule M-06：跳转后由微信收银台完成支付，订单状态由服务端回调推进
      window.location.href = result.mweb_url;
    }
    return result;
  },
};

/** 与 shared/contracts/generated/order.ts 对齐的字段（独立副本，通过 HTTP 与服务端互通）。 */
export interface Order {
  id: string;
  status: string;
  /** 受益人 ID：等于当前用户 ID 时表示“给自己下单” */
  elderId?: string;
  /** 受益人即下单人时为 true（前端据此隐藏“已告知老人”） */
  isSelfOrder?: boolean;
  category: string;
  categoryConfidence: number;
  /** 服务任务详情 */
  serviceTask?: string | null;
  priceRef: number;
  priceFinal: number;
  paidBy: string;
  elderAuthorizedVoice: boolean;
  /** 语音对象 key（仅授权时由后端下发，播放走签名 URL 接口） */
  audioRef?: string | null;
  /** ASR 文字摘要（授权时下发） */
  asrText?: string | null;
  notifiedElder: boolean;
  completionType?: string;
  completionEvidence?: string[] | null;
  /** 接单人凭证的短期签名 URL，由后端按可见性生成 */
  completionEvidenceUrls?: Array<{ objectKey: string; url: string }>;
  completionNote?: string | null;
  actualMinutes?: number | null;
  scheduleType: 'IMMEDIATE' | 'SCHEDULED';
  scheduledStartTime?: number | null;
  scheduledEndTime?: number | null;
  scheduleStatus: string;
  reminderSent: boolean;
  appointmentFee: number;
  createdAt?: number;
  /** 已提交的评价（一单一评） */
  review?: Review | null;
}

/** 订单评价。 */
export interface Review {
  id?: string;
  rating: number;
  tags?: string[];
  content?: string | null;
  createdAt?: number;
}

export interface ReviewPayload {
  rating: number;
  tags?: string[];
  content?: string;
}

export interface CreateOrderPayload {
  /** 为自己下单时省略，服务端回填为当前用户 */
  elderId?: string;
  category: string;
  categoryConfidence?: number;
  /** 服务任务详情（最长 255 字符） */
  serviceTask?: string;
  estimatedMinutes: number;
  difficulty?: number;
  distanceKm?: number;
  priceFinal?: number;
  priceReason?: string;
  paidBy: string;
  /** 子女可见的服务地址（完整地址或区域） */
  address?: string;
  /** 为自己下单时无需告知老人，可不传 */
  notifiedElder?: boolean;
  scheduleType: 'IMMEDIATE' | 'SCHEDULED';
  scheduledStartTime?: number | null;
  scheduledEndTime?: number | null;
  appointmentFee?: number;
  addressRegion?: string;
  addressFull?: string;
  childNote?: string;
  displayName?: string;
  emergencyContact?: string;
}



export interface PrepayResult {
  outTradeNo?: string;
  platform?: 'MINIPROGRAM' | 'H5' | 'APP';
  prepay?: Record<string, unknown>;
  /** H5 收银台跳转地址 */
  mweb_url?: string;
}
