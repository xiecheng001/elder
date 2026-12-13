<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { api, type Order } from '../api';
import { orderStatusText } from '../utils/format';

const orders = ref<Order[]>([]);
const loading = ref(true);
const error = ref('');
const keyword = ref('');
const detail = ref<Order | null>(null);
const drawer = ref(false);
/** 争议仲裁：把履约证据转成可放大预览的 URL 列表。 */
const evidenceUrls = computed(() =>
  (detail.value?.completionEvidenceUrls ?? []).map((item) => item.url),
);

const STATUS_TAG: Record<string, 'success' | 'info' | 'warning' | 'danger' | 'primary'> = {
  COMPLETED: 'success', CANCELLED: 'info', DISPUTED: 'danger',
  EXCEPTION: 'danger', PENDING_PAY: 'warning', PENDING_ACCEPT: 'warning',
  PENDING_CONFIRM: 'warning',
};

const filtered = computed(() => {
  const k = keyword.value.trim().toLowerCase();
  if (!k) return orders.value;
  return orders.value.filter(
    (o) =>
      o.id.toLowerCase().includes(k) ||
      o.category.toLowerCase().includes(k) ||
      (o.serviceTask || '').toLowerCase().includes(k),
  );
});

function fmt(ts?: number | null): string {
  return ts ? new Date(ts).toLocaleString('zh-CN') : '—';
}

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

function openDetail(o: Order) {
  detail.value = o;
  drawer.value = true;
}

async function resolve(decision: 'COMPLETE' | 'REFUND' | 'CANCEL') {
  if (!detail.value) return;
  const labels: Record<string, string> = { COMPLETE: '判定完成', REFUND: '退款', CANCEL: '取消' };
  try {
    await ElMessageBox.confirm(`确认对订单 ${detail.value.id} 执行「${labels[decision]}」？`, '异议裁决', {
      type: 'warning',
    });
    const updated = await api.resolve(detail.value.id, decision, `运营裁决：${labels[decision]}`);
    ElMessage.success('已处理');
    detail.value = updated;
    await load();
  } catch (e) {
    if (e !== 'cancel' && e !== 'close') ElMessage.error((e as Error).message);
  }
}

onMounted(load);
</script>

<template>
  <div>
    <div style="display:flex;gap:12px;margin-bottom:16px">
      <el-input v-model="keyword" placeholder="按订单号 / 类别搜索" style="max-width:320px" clearable />
      <el-button type="primary" @click="load">刷新</el-button>
    </div>

    <el-alert v-if="error" :title="error" type="error" show-icon style="margin-bottom:16px" />

    <el-table :data="filtered" v-loading="loading" border stripe style="width:100%"
      @row-click="openDetail" row-style="cursor:pointer">
      <el-table-column prop="id" label="订单号" min-width="180" show-overflow-tooltip />
      <el-table-column prop="category" label="类别" width="100" />
      <el-table-column prop="serviceTask" label="服务任务" min-width="220" show-overflow-tooltip>
        <template #default="{ row }">{{ row.serviceTask || '—' }}</template>
      </el-table-column>
      <el-table-column label="状态" width="110">
        <template #default="{ row }">
          <el-tag :type="STATUS_TAG[row.status] || 'info'">{{ orderStatusText(row.status) }}</el-tag>
        </template>
      </el-table-column>
      <el-table-column label="执行方式" width="100">
        <template #default="{ row }">{{ row.scheduleType === 'SCHEDULED' ? '预约' : '立即' }}</template>
      </el-table-column>
      <el-table-column prop="paidBy" label="支付方" width="90" />
      <el-table-column label="金额" width="100">
        <template #default="{ row }">¥{{ Number(row.priceFinal ?? row.priceRef).toFixed(2) }}</template>
      </el-table-column>
      <el-table-column label="已告知老人" width="110">
        <template #default="{ row }">{{ row.isSelfOrder ? '—' : (row.notifiedElder ? '是' : '否') }}</template>
      </el-table-column>
    </el-table>

    <el-drawer v-model="drawer" title="订单详情" size="420px">
      <template v-if="detail">
        <el-descriptions :column="1" border>
          <el-descriptions-item label="订单号">{{ detail.id }}</el-descriptions-item>
          <el-descriptions-item label="类别">{{ detail.category }}</el-descriptions-item>
          <el-descriptions-item label="服务任务">{{ detail.serviceTask || '—' }}</el-descriptions-item>
          <el-descriptions-item label="状态">
            <el-tag :type="STATUS_TAG[detail.status] || 'info'">{{ orderStatusText(detail.status) }}</el-tag>
          </el-descriptions-item>
          <el-descriptions-item label="参考价">¥{{ Number(detail.priceRef).toFixed(2) }}</el-descriptions-item>
          <el-descriptions-item label="最终价">¥{{ Number(detail.priceFinal).toFixed(2) }}</el-descriptions-item>
          <el-descriptions-item label="支付方">{{ detail.paidBy }}</el-descriptions-item>
          <el-descriptions-item label="执行方式">{{ detail.scheduleType === 'SCHEDULED' ? '预约单' : '立即单' }}</el-descriptions-item>
          <el-descriptions-item label="预约时间">{{ fmt(detail.scheduledStartTime) }} ~ {{ fmt(detail.scheduledEndTime) }}</el-descriptions-item>
          <el-descriptions-item label="已告知老人">{{ detail.isSelfOrder ? '—' : (detail.notifiedElder ? '是' : '否') }}</el-descriptions-item>
          <el-descriptions-item label="语音已授权">{{ detail.elderAuthorizedVoice ? '是' : '否' }}</el-descriptions-item>
          <el-descriptions-item label="完成类型">{{ detail.completionType || '—' }}</el-descriptions-item>
        </el-descriptions>

        <div v-if="detail.completionEvidenceUrls?.length" style="margin-top:20px">
          <div style="font-weight:600;margin-bottom:10px">履约凭证（点击放大）</div>
          <div class="evidence-grid">
            <el-image
              v-for="(item, index) in detail.completionEvidenceUrls"
              :key="item.objectKey || index"
              :src="item.url"
              :preview-src-list="evidenceUrls"
              :initial-index="index"
              fit="cover"
              class="evidence-thumb"
              preview-teleported
            />
          </div>
        </div>

        <div v-if="detail.status === 'DISPUTED'" style="margin-top:20px">
          <div style="font-weight:600;margin-bottom:10px">异议裁决</div>
          <el-space>
            <el-button type="success" @click="resolve('COMPLETE')">判定完成</el-button>
            <el-button type="warning" @click="resolve('REFUND')">退款</el-button>
            <el-button type="danger" @click="resolve('CANCEL')">取消</el-button>
          </el-space>
        </div>
      </template>
    </el-drawer>
  </div>
</template>

<style scoped>
.evidence-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}
.evidence-thumb {
  width: 96px;
  height: 96px;
  border-radius: 8px;
  border: 1px solid #e5e7eb;
  cursor: zoom-in;
}
</style>
