/**
 * 异常预警看板：已接单超过 30 分钟仍未出发（DEPARTED）的订单。
 * 支持提醒接单人与强制取消，帮助客服及时处理履约异常。
 */
<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { api, type AbnormalOrder } from '../api';

const list = ref<AbnormalOrder[]>([]);
const loading = ref(true);
const error = ref('');

function fmt(ts?: number | null): string {
  return ts ? new Date(ts).toLocaleString('zh-CN') : '—';
}

async function load() {
  loading.value = true;
  error.value = '';
  try {
    list.value = await api.listAbnormalOrders();
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    loading.value = false;
  }
}

async function remind(row: AbnormalOrder) {
  try {
    await api.remindProvider(row.id);
    ElMessage.success(`已提醒接单人：${row.id}`);
  } catch (e) {
    ElMessage.error((e as Error).message);
  }
}

async function forceCancel(row: AbnormalOrder) {
  try {
    await ElMessageBox.confirm(
      `确认强制取消订单 ${row.id}？将按规则退款并通知双方。`,
      '强制取消',
      { type: 'warning', confirmButtonText: '强制取消', cancelButtonText: '再等等' },
    );
    await api.forceCancelAbnormal(row.id, '运营异常预警强制取消');
    ElMessage.success('订单已强制取消');
    await load();
  } catch (e) {
    if (e !== 'cancel' && e !== 'close') {
      ElMessage.error((e as Error).message);
    }
  }
}

onMounted(load);
</script>

<template>
  <div>
    <div class="toolbar">
      <span class="hint">已接单超过 30 分钟仍未出发的订单，共 {{ list.length }} 条</span>
      <el-button :loading="loading" @click="load">刷新</el-button>
    </div>
    <el-alert v-if="error" :title="error" type="error" show-icon :closable="false" style="margin-bottom:12px" />
    <el-table :data="list" v-loading="loading" border stripe>
      <el-table-column prop="id" label="订单号" width="180" />
      <el-table-column prop="category" label="类别" width="100" />
      <el-table-column prop="serviceTask" label="服务任务" min-width="200" show-overflow-tooltip>
        <template #default="{ row }">{{ row.serviceTask || '—' }}</template>
      </el-table-column>
      <el-table-column prop="providerId" label="接单人" width="170">
        <template #default="{ row }">{{ row.providerId || '—' }}</template>
      </el-table-column>
      <el-table-column label="接单时间" width="170">
        <template #default="{ row }">{{ fmt(row.acceptedAt) }}</template>
      </el-table-column>
      <el-table-column label="已滞留" width="110">
        <template #default="{ row }">
          <el-tag type="danger">{{ row.stalledMinutes }} 分钟</el-tag>
        </template>
      </el-table-column>
      <el-table-column label="操作" width="200" fixed="right">
        <template #default="{ row }">
          <el-button size="small" type="primary" @click="remind(row)">提醒接单人</el-button>
          <el-button size="small" type="danger" @click="forceCancel(row)">强制取消</el-button>
        </template>
      </el-table-column>
    </el-table>
  </div>
</template>

<style scoped>
.toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12px;
}
.hint {
  color: #6b7280;
  font-size: 14px;
}
</style>
