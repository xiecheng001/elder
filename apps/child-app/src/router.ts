import { createRouter, createWebHashHistory } from 'vue-router';
import { api } from './api';
import LoginView from './views/LoginView.vue';
import RegisterView from './views/RegisterView.vue';
import ProfileView from './views/ProfileView.vue';
import OrderListView from './views/OrderListView.vue';
import OrderCreateView from './views/OrderCreateView.vue';
import OrderDetailView from './views/OrderDetailView.vue';

const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/', redirect: '/orders' },
    { path: '/login', name: 'login', component: LoginView, meta: { public: true } },
    { path: '/register', name: 'register', component: RegisterView, meta: { public: true } },
    { path: '/orders', name: 'orders', component: OrderListView },
    { path: '/profile', name: 'profile', component: ProfileView },
    { path: '/orders/create', name: 'order-create', component: OrderCreateView },
    { path: '/orders/:id', name: 'order-detail', component: OrderDetailView, props: true },
  ],
});

router.beforeEach((to) => {
  if (!to.meta.public && !api.isLoggedIn()) {
    return { name: 'login' };
  }
  return true;
});

export default router;
