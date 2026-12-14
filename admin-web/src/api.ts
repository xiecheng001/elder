/**
 * 后台运营端 API 客户端。
 * 与后端 server 通过 HTTP 互通；鉴权使用服务端签发的 JWT（OPS 角色），
 * 请求统一携带 Authorization: Bearer <token>，不再发送 x-role / x-user-id。
 * OPS 可列出/查看全部订单，并对异议订单做裁决。
 */
import axios, { type AxiosInstance } from 'axios';

const BASE_URL: string = import.meta.env.VITE_API_BASE_URL || '';
const ROLE = 'OPS';

const http: AxiosInstance = axios.create({
  baseURL: BASE_URL,
  timeout: 10000,
  headers: { 'Content-Type': 'application/json' },
});

function currentUserId(): string {
  return localStorage.getItem('ops_user_id') || '';
}

http.interceptors.request.use((config) => {
  const token = localStorage.getItem('ops_token');
  if (token) config.headers.set('Authorization', `Bearer ${token}`);
  return config;
});

http.interceptors.response.use(
  (resp) => resp,
  (error) => {
    const status = error?.response?.status;
    const message = error?.response?.data?.message || error.message || '网络错误';
    if (status === 401) {
      localStorage.removeItem('ops_token');
      localStorage.removeItem('ops_user_id');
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

export const api = {
  /** OPS 账号不支持自助注册，统一走手机号 + 密码登录。 */
  async loginWithPassword(phone: string, password: string): Promise<AuthResult> {
    const { data } = await http.post('/api/v1/auth/login/password', { phone, password });
    const result = data as AuthResult;
    if (result.user?.id) localStorage.setItem('ops_user_id', result.user.id);
    if (result.token) localStorage.setItem('ops_token', result.token);
    return result;
  },
  isLoggedIn(): boolean {
    return !!localStorage.getItem('ops_token');
  },
  logout(): void {
    localStorage.removeItem('ops_token');
    localStorage.removeItem('ops_user_id');
  },

  async listAllOrders(): Promise<Order[]> {
    const { data } = await http.get('/api/v1/orders', { params: { role: ROLE } });
    return data.items ?? [];
  },
  /** 超时待接单（进入 PENDING_ACCEPT 超过 3 分钟）。 */
  async listTimeoutOrders(page = 1, pageSize = 20): Promise<PagedOrders<TimeoutOrder>> {
    const { data } = await http.get('/api/v1/orders', {
      params: { status: 'PENDING_ACCEPT', timeout: 'true', page, pageSize },
    });
    return data;
  },
  /** 在线接单人列表（人工派单弹窗）。 */
  async listProviders(): Promise<Provider[]> {
    const { data } = await http.get('/api/v1/providers', { params: { online: 'true' } });
    return data.items ?? [];
  },
  /** 人工指派接单人。 */
  async assignOrder(id: string, providerId: string): Promise<Order> {
    const { data } = await http.post(`/api/v1/orders/${id}/assign`, { providerId });
    return data;
  },
  /** ASR 低置信度订单（category_confidence < 阈值）。 */
  async listLowConfidenceOrders(
    threshold = 0.5,
    page = 1,
    pageSize = 20,
  ): Promise<PagedOrders<AsrOrder>> {
    const { data } = await http.get('/api/v1/orders', {
      params: { asrConfidence: `lt:${threshold}`, page, pageSize },
    });
    return data;
  },
  /** 人工确认类别；operatorId 由后端与 JWT 身份比对，防止冒用。 */
  async updateCategory(id: string, category: string): Promise<Order> {
    const { data } = await http.put(`/api/v1/orders/${id}/category`, {
      category,
      operatorId: currentUserId(),
    });
    return data;
  },
  /** 获取订单录音的短期签名 URL（OPS 访问会写审计）。 */
  async getOrderAudio(id: string): Promise<{ url: string; expiresAt: number }> {
    const { data } = await http.get(`/api/v1/orders/${id}/audio`);
    return data;
  },
  async getOrder(id: string): Promise<Order> {
    const { data } = await http.get(`/api/v1/orders/${id}`);
    return data;
  },
  async resolve(id: string, decision: 'COMPLETE' | 'REFUND' | 'CANCEL', note?: string): Promise<Order> {
    const { data } = await http.post(`/api/v1/orders/${id}/resolve`, { decision, note });
    return data;
  },
  /** 异常预警：已接单超过 30 分钟仍未出发。 */
  async listAbnormalOrders(): Promise<AbnormalOrder[]> {
    const { data } = await http.get('/api/v1/orders/abnormal');
    return data.items ?? [];
  },
  /** 提醒异常订单接单人尽快出发。 */
  async remindProvider(id: string): Promise<void> {
    await http.post(`/api/v1/orders/${id}/remind-provider`);
  },
  /** 运营强制取消异常订单。 */
  async forceCancelAbnormal(id: string, reason?: string): Promise<Order> {
    const { data } = await http.post(`/api/v1/orders/${id}/force-cancel`, { reason });
    return data;
  },
};

export interface Order {
  id: string;
  status: string;
  category: string;
  categoryConfidence: number;
  /** 服务任务详情 */
  serviceTask?: string | null;
  /** 受益人即下单人（为自己下单） */
  isSelfOrder?: boolean;
  elderId?: string;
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
  displayName?: string | null;
  address?: string | null;
  acceptedAt?: number | null;
  completedAt?: number | null;
  /** 运营视图：履约证据签名 URL（仅争议/申诉场景展示） */
  completionEvidenceUrls?: Array<{ objectKey: string; url: string }> | null;
  createdAt?: number;
  updatedAt?: number;
}

/** 异常预警条目：已接单超 30 分钟未出发。 */
export interface AbnormalOrder extends Order {
  providerId?: string | null;
  acceptedAt?: number | null;
  stalledMinutes: number;
}

/** 超时待接单条目：额外携带进入待接单时间与已超时分钟数。 */
export interface TimeoutOrder extends Order {
  enteredPendingAcceptAt: number;
  timeoutMinutes: number;
}

/** ASR 复核条目：OPS 视图额外返回 ASR 全文。 */
export interface AsrOrder extends Order {
  asrText?: string | null;
}

/** 人工派单可选接单人；缺失字段由后端返回 null。 */
export interface Provider {
  id: string;
  displayName: string | null;
  online: boolean | null;
  rating: number | null;
  serviceAreas: string[] | null;
}

export interface PagedOrders<T> {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
}
