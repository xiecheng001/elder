<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { api, type Order } from '../api';
import { orderStatusText } from '../utils/format';

const orders = ref<Order[]>([]);
const loading = ref(true);
const error = ref('');

const statusCount = computed(() => {
  const map: Record<string, number> = {};
  for (const o of orders.value) map[o.status] = (map[o.status] ?? 0) + 1;
  return map;
});
const total = computed(() => orders.value.length);
const disputed = computed(() => orders.value.filter((o) => o.status === 'DISPUTED').length);
const completed = computed(() => orders.value.filter((o) => o.status === 'COMPLETED').length);
const pendingAccept = computed(() => orders.value.filter((o) => o.status === 'PENDING_ACCEPT').length);
const totalAmount = computed(() =>
  orders.value
    .filter((o) => o.status === 'COMPLETED')
    .reduce((sum, o) => sum + Number(o.priceFinal ?? 0), 0),
);

async function load() {
  loading.value = true;
  error.value = '';
  try {
    orders.value = await api.listAllOrders();
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    loading.value = false;
  }
}
onMounted(load);
</script>

<template>
  <div v-loading="loading">
    <el-alert v-if="error" :title="error" type="error" show-icon style="margin-bottom:16px" />

    <div class="stat-grid">
      <div class="stat-card"><div class="label">订单总数</div><div class="value">{{ total }}</div></div>
      <div class="stat-card"><div class="label">待接单</div><div class="value">{{ pendingAccept }}</div></div>
      <div class="stat-card"><div class="label">已完成</div><div class="value">{{ completed }}</div></div>
      <div class="stat-card"><div class="label">异议中</div><div class="value" style="color:#e5484d">{{ disputed }}</div></div>
      <div class="stat-card"><div class="label">已完成金额(元)</div><div class="value">¥{{ totalAmount.toFixed(2) }}</div></div>
    </div>

    <el-card shadow="never" header="各状态订单分布">
      <el-descriptions :column="3" border>
        <el-descriptions-item
          v-for="(count, status) in statusCount"
          :key="status"
          :label="orderStatusText(status)"
        >
          {{ count }}
        </el-descriptions-item>
      </el-descriptions>
    </el-card>
  </div>
</template>
