<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { api, type AsrOrder } from '../api';

/**
 * ASR 人工复核：播放低置信度订单录音、修正类别并重新进入派单池（G-19/G-27）。
 * 录音通过 /orders/:id/audio 的短期签名 URL 播放，OPS 访问由后端写审计。
 */

/** 与契约 ORDER_CATEGORY 保持一致（C-10）。 */
const CATEGORIES = ['陪诊', '代取药', '代缴费', '代取送', '上门协助', '陪同办事', '其他'];

const orders = ref<AsrOrder[]>([]);
const loading = ref(true);
const error = ref('');
const dialog = ref(false);
const current = ref<AsrOrder | null>(null);
const chosenCategory = ref('');
const audioUrl = ref('');
const audioLoading = ref(false);
const audioError = ref('');
const submitting = ref(false);

function fmt(ts?: number | null): string {
  return ts ? new Date(ts).toLocaleString('zh-CN') : '—';
}

async function load() {
  loading.value = true;
  error.value = '';
  try {
    const data = await api.listLowConfidenceOrders();
    orders.value = data.items ?? [];
  } catch (e) {
    error.value = (e as Error).message;
    orders.value = [];
  } finally {
    loading.value = false;
  }
}

async function openReview(order: AsrOrder) {
  current.value = order;
  chosenCategory.value = order.category;
  audioUrl.value = '';
  audioError.value = '';
  dialog.value = true;
  audioLoading.value = true;
  try {
    const audio = await api.getOrderAudio(order.id);
    audioUrl.value = audio.url;
  } catch (e) {
    audioError.value = (e as Error).message;
  } finally {
    audioLoading.value = false;
  }
}

async function submit() {
  if (!current.value || submitting.value) return;
  if (!chosenCategory.value) {
    ElMessage.warning('请选择正确类别');
    return;
  }
  submitting.value = true;
  try {
    await api.updateCategory(current.value.id, chosenCategory.value);
    ElMessage.success('已重新进入派单池');
    dialog.value = false;
    await load();
  } catch (e) {
    ElMessage.error((e as Error).message);
  } finally {
    submitting.value = false;
  }
}

onMounted(load);
</script>

<template>
  <div>
    <div style="display:flex;align-items:center;gap:12px;margin-bottom:16px">
      <div style="color:#8a94a6;font-size:13px">
        分类置信度低于 0.5 的订单需人工复核录音并确认类别，确认后自动重新进入派单池。
      </div>
      <div style="flex:1" />
      <el-button type="primary" @click="load">刷新</el-button>
    </div>

    <el-alert v-if="error" :title="error" type="error" show-icon style="margin-bottom:16px" />

    <el-table :data="orders" v-loading="loading" border stripe style="width:100%">
      <el-table-column prop="id" label="订单号" min-width="190" show-overflow-tooltip />
      <el-table-column prop="category" label="识别类别" width="110" />
      <el-table-column label="置信度" width="100">
        <template #default="{ row }">
          <el-tag type="danger">{{ Math.round(Number(row.categoryConfidence) * 100) }}%</el-tag>
        </template>
      </el-table-column>
      <el-table-column label="ASR 文本" min-width="240" show-overflow-tooltip>
        <template #default="{ row }">{{ row.asrText || '—' }}</template>
      </el-table-column>
      <el-table-column label="地址" min-width="200" show-overflow-tooltip>
        <template #default="{ row }">{{ row.address || '—' }}</template>
      </el-table-column>
      <el-table-column label="创建时间" width="180">
        <template #default="{ row }">{{ fmt(row.createdAt) }}</template>
      </el-table-column>
      <el-table-column label="操作" width="110" fixed="right">
        <template #default="{ row }">
          <el-button type="primary" size="small" @click="openReview(row)">复核</el-button>
        </template>
      </el-table-column>
      <template #empty>
        <el-empty description="暂无需复核的低置信度订单" />
      </template>
    </el-table>

    <el-dialog v-model="dialog" title="语音复核" width="600px">
      <template v-if="current">
        <el-descriptions :column="1" border style="margin-bottom:16px">
          <el-descriptions-item label="订单号">{{ current.id }}</el-descriptions-item>
          <el-descriptions-item label="识别类别">{{ current.category }}</el-descriptions-item>
          <el-descriptions-item label="置信度">
            {{ Math.round(Number(current.categoryConfidence) * 100) }}%
          </el-descriptions-item>
          <el-descriptions-item label="ASR 文本">{{ current.asrText || '—' }}</el-descriptions-item>
        </el-descriptions>

        <div style="margin-bottom:16px">
          <div style="font-weight:600;margin-bottom:8px">通话录音</div>
          <div v-if="audioLoading" style="color:#8a94a6">录音加载中…</div>
          <audio v-else-if="audioUrl" :src="audioUrl" controls style="width:100%" />
          <el-alert
            v-else-if="audioError"
            :title="`录音不可用：${audioError}`"
            type="warning"
            :closable="false"
            show-icon
          />
        </div>

        <div>
          <div style="font-weight:600;margin-bottom:8px">正确类别</div>
          <el-select v-model="chosenCategory" placeholder="请选择正确类别" style="width:100%">
            <el-option v-for="item in CATEGORIES" :key="item" :label="item" :value="item" />
          </el-select>
        </div>
      </template>
      <template #footer>
        <el-button @click="dialog = false">取消</el-button>
        <el-button type="primary" :loading="submitting" @click="submit">提交并重新派单</el-button>
      </template>
    </el-dialog>
  </div>
</template>
