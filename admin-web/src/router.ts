import { createRouter, createWebHashHistory } from 'vue-router';
import { api } from './api';
import LoginView from './views/LoginView.vue';
import DashboardView from './views/DashboardView.vue';
import OrdersView from './views/OrdersView.vue';
import AbnormalOrdersView from './views/AbnormalOrdersView.vue';
import DispatchView from './views/DispatchView.vue';
import AsrReviewView from './views/AsrReviewView.vue';

const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/', redirect: '/dashboard' },
    { path: '/login', name: 'login', component: LoginView, meta: { public: true } },
    { path: '/dashboard', name: 'dashboard', component: DashboardView },
    { path: '/orders', name: 'orders', component: OrdersView },
    { path: '/abnormal', name: 'abnormal', component: AbnormalOrdersView },
    { path: '/dispatch', name: 'dispatch', component: DispatchView },
    { path: '/asr-review', name: 'asr-review', component: AsrReviewView },
  ],
});

router.beforeEach((to) => {
  if (!to.meta.public && !api.isLoggedIn()) {
    return { name: 'login' };
  }
  return true;
});

export default router;
