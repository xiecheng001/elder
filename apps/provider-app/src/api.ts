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

  async listOrders(): Promise<Order[]> {
    const { data } = await http.get('/api/v1/orders', { params: { role: ROLE } });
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
  async arrive(id: string, lat?: number, lng?: number): Promise<Order> {
    const { data } = await http.post(`/api/v1/orders/${id}/arrive`, { lat, lng });
    return data;
  },
  async start(id: string): Promise<Order> {
    const { data } = await http.post(`/api/v1/orders/${id}/start`);
    return data;
  },
  async complete(id: string, payload: CompletePayload): Promise<Order> {
    const { data } = await http.post(`/api/v1/orders/${id}/complete`, payload);
    return data;
  },
};

/** 接单人可见订单（后端已按白名单裁剪，不含语音/完整地址等）。 */
export interface Order {
  id: string;
  status: string;
  category: string;
  priceFinal: number;
  priceRef: number;
  scheduleType: 'IMMEDIATE' | 'SCHEDULED';
  scheduledStartTime?: number | null;
  scheduledEndTime?: number | null;
  scheduleStatus: string;
  completionType?: string;
}

export interface CompletePayload {
  completionType: 'MEDICAL' | 'ERRAND';
  actualMinutes?: number;
  conditionNote?: string;
  completionPhoto?: string;
}
