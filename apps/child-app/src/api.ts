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

export interface LoginResult {
  token: string;
  userId: string;
}

export const api = {
  /** Mock 微信登录：后端据 code+role 换身份并下发 token。 */
  async login(code: string, userId?: string): Promise<LoginResult> {
    const { data } = await http.post('/api/v1/auth/wx-login', { code, role: ROLE, userId });
    if (data.userId) {
      localStorage.setItem('child_user_id', data.userId);
    }
    if (data.token) {
      localStorage.setItem('child_token', data.token);
    }
    return data as LoginResult;
  },

  isLoggedIn(): boolean {
    return !!currentUserId();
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

  /** 预下单：子女端为 H5，服务端据 platform 返回收银台跳转地址。 */
  async prepay(id: string): Promise<PrepayResult> {
    const { data } = await http.post(`/api/v1/orders/${id}/pay/prepay`, { platform: 'H5' });
    return data;
  },

  /**
   * 证据直传第一步：申请预签名参数。
   * H5 用 PUT 直传（fetch），小程序由服务端 FORM 模式处理。
   * @rule B-20 证据走后端签发、客户端直传、后端确认
   */
  async presignEvidence(
    orderId: string,
    payload: { fileName: string; contentType: string; uploadType: 'PUT' | 'FORM' },
  ): Promise<EvidencePresignResult> {
    const { data } = await http.post(
      `/api/v1/orders/${orderId}/evidence/presign`,
      payload,
    );
    return data as EvidencePresignResult;
  },

  /** 证据直传第三步：直传成功后确认对象，服务端只落 object key。 */
  async confirmEvidence(
    orderId: string,
    payload: EvidenceConfirmPayload,
  ): Promise<EvidenceConfirmResult> {
    const { data } = await http.post(`/api/v1/orders/${orderId}/evidence`, payload);
    return data as EvidenceConfirmResult;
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
  category: string;
  categoryConfidence: number;
  priceRef: number;
  priceFinal: number;
  paidBy: string;
  elderAuthorizedVoice: boolean;
  notifiedElder: boolean;
  completionType?: string;
  completionEvidence?: string[] | null;
  scheduleType: 'IMMEDIATE' | 'SCHEDULED';
  scheduledStartTime?: number | null;
  scheduledEndTime?: number | null;
  scheduleStatus: string;
  reminderSent: boolean;
  appointmentFee: number;
}

export interface CreateOrderPayload {
  elderId: string;
  category: string;
  categoryConfidence?: number;
  estimatedMinutes: number;
  difficulty?: number;
  distanceKm?: number;
  priceFinal?: number;
  priceReason?: string;
  paidBy: string;
  notifiedElder: boolean;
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

/** 证据直传参数：FORM 用 action+fields，PUT 用 url+headers。 */
export interface EvidencePresignResult {
  uploadType: 'FORM' | 'PUT';
  method: 'POST' | 'PUT';
  url?: string;
  action?: string;
  fields?: Record<string, string>;
  headers?: Record<string, string>;
  objectKey: string;
  expiresAt: number;
}

export interface EvidenceConfirmPayload {
  objectKey: string;
  fileName?: string;
  size?: number;
  contentType?: string;
  uploadType?: 'FORM' | 'PUT';
  kind?: 'MEDICAL' | 'ERRAND' | 'OTHER';
}

export interface EvidenceConfirmResult {
  orderId: string;
  objectKey: string;
  sizeBytes: number;
  contentType: string;
  kind: string;
  uploadType: 'FORM' | 'PUT' | null;
}

export interface PrepayResult {
  outTradeNo?: string;
  platform?: 'MINIPROGRAM' | 'H5' | 'APP';
  prepay?: Record<string, unknown>;
  /** H5 收银台跳转地址 */
  mweb_url?: string;
}
