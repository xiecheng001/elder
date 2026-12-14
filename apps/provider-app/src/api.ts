/**
 * 接单人端 API 客户端。
 * 与后端 server 通过 HTTP 互通（Vite 代理 /api 或 VITE_API_BASE_URL）。
 * 鉴权使用服务端签发的 JWT（Authorization: Bearer），角色由 token 载荷决定。
 * 不再发送 x-role / x-user-id 请求头。
 */
import axios, { type AxiosInstance } from 'axios';

const BASE_URL: string = import.meta.env.VITE_API_BASE_URL || '';
const ROLE = 'PROVIDER';

const http: AxiosInstance = axios.create({
  baseURL: BASE_URL,
  timeout: 10000,
  headers: { 'Content-Type': 'application/json' },
});

function currentUserId(): string {
  return localStorage.getItem('provider_user_id') || '';
}

http.interceptors.request.use((config) => {
  const token = localStorage.getItem('provider_token');
  if (token) config.headers.set('Authorization', `Bearer ${token}`);
  return config;
});

http.interceptors.response.use(
  (resp) => resp,
  (error) => {
    const status = error?.response?.status;
    const message = error?.response?.data?.message || error.message || '网络错误';
    if (status === 401) {
      localStorage.removeItem('provider_token');
      localStorage.removeItem('provider_user_id');
      if (location.hash !== '#/login') location.hash = '#/login';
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
  if (result.user?.id) localStorage.setItem('provider_user_id', result.user.id);
  if (result.token) localStorage.setItem('provider_token', result.token);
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
    if (result.token && result.user) saveAuth(result as AuthResult);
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
  isLoggedIn(): boolean {
    return !!localStorage.getItem('provider_token');
  },
  logout(): void {
    localStorage.removeItem('provider_token');
    localStorage.removeItem('provider_user_id');
  },
  getUserId(): string {
    return currentUserId();
  },

  async listOrders(city?: string): Promise<Order[]> {
    const params: Record<string, string> = { role: ROLE };
    if (city) params.city = city;
    const { data } = await http.get('/api/v1/orders', { params });
    return data.items ?? [];
  },
  async getOrder(id: string): Promise<Order> {
    const { data } = await http.get(`/api/v1/orders/${id}`);
    return data;
  },
  async accept(id: string): Promise<Order> {
    const { data } = await http.post(`/api/v1/orders/${id}/accept`);
    return data;
  },
  async depart(id: string): Promise<Order> {
    const { data } = await http.post(`/api/v1/orders/${id}/depart`);
    return data;
  },
  async arrive(id: string, payload: ArrivePayload): Promise<Order> {
    const { data } = await http.post(`/api/v1/orders/${id}/arrive`, payload);
    return data;
  },
  async start(id: string): Promise<Order> {
    const { data } = await http.post(`/api/v1/orders/${id}/start`);
    return data;
  },
  /** 接单人无责拒单：仅接单后 5 分钟内可调用，订单回滚抢单池。 */
  async cancelByProvider(id: string, reason: string): Promise<Order> {
    const { data } = await http.post(`/api/v1/orders/${id}/cancel-by-provider`, { reason });
    return data;
  },
  async complete(id: string, payload: CompletePayload): Promise<Order> {
    const { data } = await http.post(`/api/v1/orders/${id}/complete`, payload);
    // 完成接口返回 { order, overtime }，页面只关心订单本身
    return (data.order ?? data) as Order;
  },

  /** 履约证据：申请 PUT 直传签名。 */
  async presignEvidence(
    id: string,
    payload: { contentType: string; fileName: string; uploadType: 'PUT' },
  ): Promise<EvidencePresign> {
    const { data } = await http.post(`/api/v1/orders/${id}/evidence/presign`, payload);
    return data as EvidencePresign;
  },

  /** 履约证据：直传成功后确认对象。 */
  async confirmEvidence(
    id: string,
    payload: {
      objectKey: string;
      fileName: string;
      size: number;
      contentType: string;
      uploadType: 'PUT';
      kind: 'MEDICAL' | 'ERRAND';
    },
  ): Promise<void> {
    await http.post(`/api/v1/orders/${id}/evidence`, payload);
  },
};

/** 接单人可见订单（后端已按白名单裁剪，不含语音/完整地址等）。 */
export interface Order {
  id: string;
  status: string;
  category: string;
  /** 服务任务详情：接单前即可见的具体任务描述 */
  serviceTask?: string | null;
  priceFinal: number;
  priceRef: number;
  /** 区域级地址（接单前）或完整地址（接单后） */
  region?: string;
  address?: string;
  displayName?: string;
  estimatedMinutes?: number;
  scheduleType: 'IMMEDIATE' | 'SCHEDULED';
  scheduledStartTime?: number | null;
  scheduledEndTime?: number | null;
  scheduleStatus: string;
  acceptedAt?: number | null;
  completionType?: string;
  completionEvidence?: string[];
  completionNote?: string;
  actualMinutes?: number;
  /** 手环 deviceId；仅到达窗口（DEPARTED/ARRIVED）由后端下发，用于 BLE 校验 */
  deviceId?: string | null;
}

/** 到达打卡入参：定位 + BLE 物理在场 + 可选基站信息。 */
export interface ArrivePayload {
  lat: number;
  lng: number;
  bleVerified: boolean;
  bleRssi: number;
  networkCellInfo?: {
    mcc?: string | number;
    mnc?: string | number;
    lac?: string | number;
    cid?: string | number;
    city?: string;
  };
}

export interface EvidencePresign {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  objectKey: string;
  uploadType: 'PUT' | 'FORM';
  expiresAt: number;
}

export interface CompletePayload {
  completionType: 'MEDICAL' | 'ERRAND';
  actualMinutes?: number;
  conditionNote?: string;
  completionEvidence?: string[];
  medicalSummary?: string;
  reportPhotos?: string[];
  itemPhoto?: string;
  completionPhoto?: string;
}
