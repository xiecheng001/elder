<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { api, type Order } from '../api';

const router = useRouter();
const orders = ref<Order[]>([]);
const loading = ref(true);
const error = ref('');

const STATUS_TEXT: Record<string, string> = {
  PENDING_PAY: '待支付', PENDING_ACCEPT: '待接单', ACCEPTED: '已接单',
  DEPARTED: '已出发', ARRIVED: '已到达', IN_SERVICE: '服务中',
  PENDING_CONFIRM: '待确认', COMPLETED: '已完成', CANCELLED: '已取消',
  EXCEPTION: '异常', DISPUTED: '异议中',
};

function statusClass(s: string): string {
  if (s === 'PENDING_PAY') return 'orange';
  if (s === 'PENDING_ACCEPT') return 'blue';
  if (s === 'IN_SERVICE') return 'green';
  if (s === 'COMPLETED') return 'gray';
  if (['EXCEPTION', 'DISPUTED', 'CANCELLED'].includes(s)) return 'red';
  return '';
}

function isSelfOrder(o: Order): boolean {
  return !!o.elderId && o.elderId === api.getUserId();
}

function fmtTime(ts?: number | null): string {
  if (!ts) return '—';
  return new Date(ts).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function timeLabel(o: Order): string {
  if (o.scheduleType === 'SCHEDULED' && o.scheduledStartTime) {
    return `预约 ${fmtTime(o.scheduledStartTime)}`;
  }
  return `下单 ${fmtTime(o.createdAt)}`;
}

function goCreate(mode: 'elder' | 'self') {
  router.push({ name: 'order-create', query: { mode } });
}

function goProfile() {
  router.push({ name: 'profile' });
}

async function load() {
  loading.value = true;
  error.value = '';
  try {
    orders.value = await api.listOrders();
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    loading.value = false;
  }
}

onMounted(load);
</script>

<template>
  <div class="page">
    <div class="list-head">
      <h2>我的订单</h2>
      <button class="pill" @click="goProfile">个人中心</button>
    </div>

    <div class="row" style="margin-bottom:14px">
      <button class="btn secondary" @click="goCreate('elder')">＋ 为长辈下单</button>
      <button class="btn" @click="goCreate('self')">＋ 为自己下单</button>
    </div>

    <div v-if="loading" class="empty">加载中…</div>
    <div v-else-if="error" class="empty error">{{ error }}</div>
    <div v-else-if="orders.length === 0" class="empty">还没有订单，点击上方按钮下单。</div>

    <div v-else>
      <div
        v-for="o in orders"
        :key="o.id"
        class="card order-item"
        @click="router.push({ name: 'order-detail', params: { id: o.id } })"
      >
        <div class="order-head">
          <div class="order-title">
            <strong>{{ o.category }}</strong>
            <span class="source-tag">{{ isSelfOrder(o) ? '给自己的单' : '给父母下的单' }}</span>
          </div>
          <span class="pill" :class="statusClass(o.status)">{{ STATUS_TEXT[o.status] || o.status }}</span>
        </div>
        <div v-if="o.serviceTask" class="service-task">{{ o.serviceTask }}</div>
        <div class="muted">
          {{ o.scheduleType === 'SCHEDULED' ? '预约单' : '立即单' }} · 支付方 {{ o.paidBy }}
        </div>
        <div class="order-foot">
          <span class="price">¥{{ Number(o.priceFinal ?? o.priceRef).toFixed(2) }}</span>
          <span class="muted">{{ timeLabel(o) }}</span>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.list-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12px;
}
.list-head h2 {
  margin: 0;
  font-size: 18px;
}
</style>
