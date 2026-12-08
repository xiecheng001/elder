<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { api, type Order } from '../api';

const router = useRouter();
const orders = ref<Order[]>([]);
const loading = ref(true);
const error = ref('');

const STATUS_TEXT: Record<string, string> = {
  PENDING_ACCEPT: '待接单', ACCEPTED: '已接单', DEPARTED: '已出发',
  ARRIVED: '已到达', IN_SERVICE: '服务中', PENDING_CONFIRM: '待确认',
  COMPLETED: '已完成', CANCELLED: '已取消', EXCEPTION: '异常', DISPUTED: '异议中',
};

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
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
      <h2 style="margin:0;font-size:18px">订单大厅</h2>
      <button class="pill" @click="load">刷新</button>
    </div>

    <div v-if="loading" class="empty">加载中…</div>
    <div v-else-if="error" class="empty error">{{ error }}</div>
    <div v-else-if="orders.length === 0" class="empty">暂无可接订单。</div>

    <div
      v-for="o in orders" :key="o.id" class="card order-item"
      @click="router.push({ name: 'order-detail', params: { id: o.id } })"
    >
      <div class="order-head">
        <strong>{{ o.category }}</strong>
        <span class="pill">{{ STATUS_TEXT[o.status] || o.status }}</span>
      </div>
      <div class="muted">{{ o.scheduleType === 'SCHEDULED' ? '预约单' : '立即单' }}</div>
      <div class="price">¥{{ Number(o.priceFinal ?? o.priceRef).toFixed(2) }}</div>
    </div>
  </div>
</template>
