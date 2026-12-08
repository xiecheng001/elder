<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { api, type Order } from '../api';

const props = defineProps<{ id: string }>();

const order = ref<Order | null>(null);
const loading = ref(true);
const busy = ref(false);
const error = ref('');
const evidenceFile = ref<File | null>(null);
const evidenceNotice = ref('');

const EVIDENCE_STATUSES = ['ACCEPTED', 'DEPARTED', 'ARRIVED', 'IN_SERVICE', 'PENDING_CONFIRM'];

const STATUS_TEXT: Record<string, string> = {
  PENDING_PAY: '待支付', PENDING_ACCEPT: '待接单', ACCEPTED: '已接单',
  DEPARTED: '已出发', ARRIVED: '已到达', IN_SERVICE: '服务中',
  PENDING_CONFIRM: '待确认', COMPLETED: '已完成', CANCELLED: '已取消',
  EXCEPTION: '异常', DISPUTED: '异议中',
};

async function load() {
  loading.value = true;
  error.value = '';
  try {
    order.value = await api.getOrder(props.id);
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    loading.value = false;
  }
}

async function act(fn: () => Promise<Order>) {
  busy.value = true;
  error.value = '';
  try {
    order.value = await fn();
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}

function fmt(ts?: number | null): string {
  return ts ? new Date(ts).toLocaleString('zh-CN') : '—';
}

function onEvidencePicked(event: Event): void {
  const input = event.target as HTMLInputElement;
  evidenceFile.value = input.files?.[0] ?? null;
  evidenceNotice.value = '';
}

/**
 * 证据直传：presign(PUT) → fetch 直传 OSS → confirm。
 * @rule B-20 前端不持有 OSS 密钥，objectKey 由服务端下发，直传后仍由服务端 head 校验
 */
async function uploadEvidence(): Promise<void> {
  const file = evidenceFile.value;
  if (!file || !order.value) return;
  busy.value = true;
  error.value = '';
  evidenceNotice.value = '';
  try {
    const contentType = file.type || 'image/jpeg';
    const presign = await api.presignEvidence(order.value.id, {
      fileName: file.name,
      contentType,
      uploadType: 'PUT',
    });
    if (presign.uploadType !== 'PUT' || !presign.url) {
      throw new Error('未获取到 PUT 直传地址');
    }
    // TODO: 接入真实 OSS 后处理分片/重试与过期重签
    const resp = await fetch(presign.url, {
      method: 'PUT',
      headers: presign.headers ?? { 'Content-Type': contentType },
      body: file,
    });
    if (!resp.ok) {
      throw new Error(`直传失败（${resp.status}）`);
    }
    await api.confirmEvidence(order.value.id, {
      objectKey: presign.objectKey,
      fileName: file.name,
      size: file.size,
      contentType,
      uploadType: 'PUT',
    });
    evidenceFile.value = null;
    evidenceNotice.value = '证据已上传';
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}

onMounted(load);
</script>

<template>
  <div class="page">
    <div v-if="loading" class="empty">加载中…</div>
    <div v-else-if="error && !order" class="empty error">{{ error }}</div>

    <template v-else-if="order">
      <div class="card">
        <div class="order-head" style="margin-bottom:10px">
          <strong style="font-size:18px">{{ order.category }}</strong>
          <span class="pill">{{ STATUS_TEXT[order.status] || order.status }}</span>
        </div>
        <div class="price" style="margin-bottom:12px">¥{{ Number(order.priceFinal ?? order.priceRef).toFixed(2) }}</div>
        <p class="muted">订单号：{{ order.id }}</p>
        <p class="muted">执行方式：{{ order.scheduleType === 'SCHEDULED' ? '预约单' : '立即单' }}</p>
        <p class="muted">支付方：{{ order.paidBy }}</p>
        <p v-if="order.scheduleType === 'SCHEDULED'" class="muted">
          预约时间：{{ fmt(order.scheduledStartTime) }} ~ {{ fmt(order.scheduledEndTime) }}
        </p>
        <p class="muted">已告知老人：{{ order.notifiedElder ? '是' : '否' }}</p>
      </div>

      <div class="card row" style="flex-direction:column;gap:10px">
        <button
          v-if="order.status === 'PENDING_PAY'"
          class="btn" :disabled="busy"
          @click="act(() => api.pay(order!.id).then(() => api.getOrder(order!.id)))"
        >发起支付</button>

        <button
          v-if="order.status === 'PENDING_CONFIRM'"
          class="btn" :disabled="busy"
          @click="act(() => api.confirmOrder(order!.id))"
        >确认完成</button>

        <button
          v-if="['PENDING_CONFIRM','COMPLETED'].includes(order.status)"
          class="btn danger" :disabled="busy"
          @click="act(() => api.disputeOrder(order!.id, '服务与预期不符'))"
        >发起异议</button>

        <button
          v-if="['PENDING_PAY','PENDING_ACCEPT'].includes(order.status)"
          class="btn secondary" :disabled="busy"
          @click="act(() => api.cancelOrder(order!.id, '子女取消'))"
        >取消订单</button>

        <div
          v-if="EVIDENCE_STATUSES.includes(order.status)"
          class="row" style="gap:8px;align-items:center"
        >
          <input type="file" accept="image/*" :disabled="busy" @change="onEvidencePicked" />
          <button
            class="btn secondary" :disabled="busy || !evidenceFile"
            @click="uploadEvidence"
          >上传证据</button>
        </div>
        <p v-if="evidenceNotice" class="muted">{{ evidenceNotice }}</p>
      </div>

      <p v-if="error" class="error">{{ error }}</p>
    </template>
  </div>
</template>
