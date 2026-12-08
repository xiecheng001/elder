<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { api, type Provider, type TimeoutOrder } from '../api';

/**
 * 人工派单：展示进入待接单超过 3 分钟仍无人接单的订单，
 * 由运营选择在线接单人完成指派（B-11/B-22）。
 */
const orders = ref<TimeoutOrder[]>([]);
const providers = ref<Provider[]>([]);
const loading = ref(true);
const providerLoading = ref(false);
const assigning = ref(false);
const error = ref('');
const dialog = ref(false);
const current = ref<TimeoutOrder | null>(null);

function fmt(ts?: number | null): string {
  return ts ? new Date(ts).toLocaleString('zh-CN') : '—';
}

function providerName(provider: Provider): string {
  return provider.displayName || provider.id;
}

async function load() {
  loading.value = true;
  error.value = '';
  try {
    const data = await api.listTimeoutOrders();
    orders.value = data.items ?? [];
  } catch (e) {
    error.value = (e as Error).message;
    orders.value = [];
  } finally {
    loading.value = false;
  }
}

async function openAssign(order: TimeoutOrder) {
  current.value = order;
  dialog.value = true;
  providerLoading.value = true;
  providers.value = [];
  try {
    providers.value = await api.listProviders();
  } catch (e) {
    ElMessage.error((e as Error).message);
  } finally {
    providerLoading.value = false;
  }
}

async function assign(provider: Provider) {
  if (!current.value || assigning.value) return;
  assigning.value = true;
  try {
    await api.assignOrder(current.value.id, provider.id);
    ElMessage.success(`已将订单指派给 ${providerName(provider)}`);
    dialog.value = false;
    await load();
  } catch (e) {
    ElMessage.error((e as Error).message);
  } finally {
    assigning.value = false;
  }
}

onMounted(load);
</script>

<template>
  <div>
    <div style="display:flex;align-items:center;gap:12px;margin-bottom:16px">
      <div style="color:#8a94a6;font-size:13px">
        进入待接单超过 3 分钟仍无人接单的订单，可在此人工指派给在线接单人。
      </div>
      <div style="flex:1" />
      <el-button type="primary" @click="load">刷新</el-button>
    </div>

    <el-alert v-if="error" :title="error" type="error" show-icon style="margin-bottom:16px" />

    <el-table :data="orders" v-loading="loading" border stripe style="width:100%">
      <el-table-column prop="id" label="订单号" min-width="190" show-overflow-tooltip />
      <el-table-column prop="category" label="类别" width="110" />
      <el-table-column label="地址" min-width="220" show-overflow-tooltip>
        <template #default="{ row }">{{ row.address || '—' }}</template>
      </el-table-column>
      <el-table-column label="进入待接单时间" width="180">
        <template #default="{ row }">{{ fmt(row.enteredPendingAcceptAt) }}</template>
      </el-table-column>
      <el-table-column label="已超时" width="110">
        <template #default="{ row }">
          <el-tag type="warning">{{ row.timeoutMinutes }} 分钟</el-tag>
        </template>
      </el-table-column>
      <el-table-column label="操作" width="110" fixed="right">
        <template #default="{ row }">
          <el-button type="primary" size="small" @click="openAssign(row)">指派</el-button>
        </template>
      </el-table-column>
      <template #empty>
        <el-empty description="暂无超时订单" />
      </template>
    </el-table>

    <el-dialog v-model="dialog" title="指派接单人" width="560px">
      <div v-if="current" style="margin-bottom:12px;color:#5c6675">
        订单 <strong>{{ current.id }}</strong> · {{ current.category }} · 已超时
        {{ current.timeoutMinutes }} 分钟
      </div>
      <el-table :data="providers" v-loading="providerLoading" border stripe>
        <el-table-column label="接单人" min-width="140">
          <template #default="{ row }">{{ providerName(row) }}</template>
        </el-table-column>
        <el-table-column label="服务区域" min-width="140">
          <template #default="{ row }">
            {{ row.serviceAreas && row.serviceAreas.length ? row.serviceAreas.join('、') : '—' }}
          </template>
        </el-table-column>
        <el-table-column label="评分" width="90">
          <template #default="{ row }">{{ row.rating === null ? '—' : row.rating }}</template>
        </el-table-column>
        <el-table-column label="操作" width="100" fixed="right">
          <template #default="{ row }">
            <el-button
              type="success"
              size="small"
              :loading="assigning"
              @click="assign(row)"
            >
              指派
            </el-button>
          </template>
        </el-table-column>
        <template #empty>
          <el-empty description="暂无在线接单人" />
        </template>
      </el-table>
    </el-dialog>
  </div>
</template>
