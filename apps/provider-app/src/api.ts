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

export interface LoginResult {
  token: string;
  userId: string;
}

export const api = {
  async login(code: string, userId?: string): Promise<LoginResult> {
    const { data } = await http.post('/api/v1/auth/wx-login', { code, role: ROLE, userId });
    if (data.userId) localStorage.setItem('provider_user_id', data.userId);
    if (data.token) localStorage.setItem('provider_token', data.token);
    return data as LoginResult;
  },
  isLoggedIn(): boolean {
    return !!currentUserId();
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
