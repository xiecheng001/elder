<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { api, type Order } from '../api';

const props = defineProps<{ id: string }>();

const order = ref<Order | null>(null);
const loading = ref(true);
const busy = ref(false);
const error = ref('');
const completionType = ref<'MEDICAL' | 'ERRAND'>('ERRAND');
const actualMinutes = ref<number | ''>('');
const conditionNote = ref('');

const STATUS_TEXT: Record<string, string> = {
  PENDING_ACCEPT: '待接单', ACCEPTED: '已接单', DEPARTED: '已出发',
  ARRIVED: '已到达', IN_SERVICE: '服务中', PENDING_CONFIRM: '待确认',
  COMPLETED: '已完成', CANCELLED: '已取消', EXCEPTION: '异常', DISPUTED: '异议中',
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

function complete() {
  if (!order.value) return;
  act(() =>
    api.complete(order.value!.id, {
      completionType: completionType.value,
      actualMinutes: actualMinutes.value === '' ? undefined : Number(actualMinutes.value),
      conditionNote: conditionNote.value || undefined,
    }),
  );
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
        <div class="price" style="margin-bottom:8px">¥{{ Number(order.priceFinal ?? order.priceRef).toFixed(2) }}</div>
        <p class="muted">订单号：{{ order.id }}</p>
        <p class="muted">执行方式：{{ order.scheduleType === 'SCHEDULED' ? '预约单' : '立即单' }}</p>
      </div>

      <div class="card" style="display:flex;flex-direction:column;gap:10px">
        <button v-if="order.status === 'PENDING_ACCEPT'" class="btn" :disabled="busy"
          @click="act(() => api.accept(order!.id))">接单</button>
        <button v-if="order.status === 'ACCEPTED'" class="btn" :disabled="busy"
          @click="act(() => api.depart(order!.id))">出发</button>
        <button v-if="order.status === 'DEPARTED'" class="btn" :disabled="busy"
          @click="act(() => api.arrive(order!.id))">到达</button>
        <button v-if="order.status === 'ARRIVED'" class="btn" :disabled="busy"
          @click="act(() => api.start(order!.id))">开始服务</button>

        <template v-if="order.status === 'IN_SERVICE'">
          <div class="field">
            <label>完成类型</label>
            <select v-model="completionType">
              <option value="ERRAND">代办类</option>
              <option value="MEDICAL">医疗类</option>
            </select>
          </div>
          <div class="field">
            <label>实际时长（分钟）</label>
            <input v-model.number="actualMinutes" type="number" min="1" />
          </div>
          <div class="field">
            <label>情况说明</label>
            <textarea v-model="conditionNote" placeholder="服务情况/老人状态" />
          </div>
          <button class="btn" :disabled="busy" @click="complete">完成服务</button>
        </template>
      </div>

      <p v-if="error" class="error">{{ error }}</p>
    </template>
  </div>
</template>
