<script setup lang="ts">
import { computed, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api, type CreateOrderPayload } from '../api';

const router = useRouter();
const route = useRoute();
/** mode=self：为自己下单，无需选择老人绑定关系 */
const isSelf = computed(() => route.query.mode === 'self');

const CATEGORIES = ['陪诊', '代取药', '代缴费', '代取送', '上门协助', '陪同办事', '其他'];
const PAID_BY = [
  { v: 'CHILD', t: '我（子女）支付' },
  { v: 'ELDER', t: '父母自付' },
  { v: 'OTHER', t: '其他' },
];

const form = ref({
  elderId: '',
  category: '陪诊',
  serviceTask: '',
  estimatedMinutes: 60,
  paidBy: 'CHILD',
  scheduleType: 'IMMEDIATE' as 'IMMEDIATE' | 'SCHEDULED',
  scheduledStart: '',
  scheduledEnd: '',
  addressFull: '',
  childNote: '',
  displayName: '',
  notifiedElder: false,
});

const loading = ref(false);
const error = ref('');

async function submit() {
  error.value = '';
  if (!isSelf.value && !form.value.elderId.trim()) { error.value = '请填写老人 ID'; return; }
  if (!isSelf.value && !form.value.notifiedElder) {
    error.value = '请先确认已告知老人本次下单（合规要求）'; return;
  }

  let scheduledStartTime: number | null = null;
  let scheduledEndTime: number | null = null;
  if (form.value.scheduleType === 'SCHEDULED') {
    if (!form.value.scheduledStart || !form.value.scheduledEnd) {
      error.value = '预约单需填写开始与结束时间'; return;
    }
    scheduledStartTime = new Date(form.value.scheduledStart).getTime();
    scheduledEndTime = new Date(form.value.scheduledEnd).getTime();
    if (scheduledEndTime <= scheduledStartTime) { error.value = '结束时间需晚于开始时间'; return; }
  }

  const payload: CreateOrderPayload = {
    // 为自己下单：不传 elderId，由后端回填当前用户
    elderId: isSelf.value ? undefined : form.value.elderId.trim(),
    category: form.value.category,
    categoryConfidence: 1,
    serviceTask: form.value.serviceTask.trim() || undefined,
    estimatedMinutes: Number(form.value.estimatedMinutes),
    paidBy: isSelf.value ? 'CHILD' : form.value.paidBy,
    // 为自己下单不存在“告知老人”环节，不发送该字段
    notifiedElder: isSelf.value ? undefined : form.value.notifiedElder,
    scheduleType: form.value.scheduleType,
    scheduledStartTime,
    scheduledEndTime,
    appointmentFee: form.value.scheduleType === 'SCHEDULED' ? 10 : 0,
    addressFull: form.value.addressFull || undefined,
    childNote: form.value.childNote || undefined,
    displayName: isSelf.value ? (form.value.displayName || '我自己') : (form.value.displayName || undefined),
  };

  loading.value = true;
  try {
    const created = await api.createOrder(payload);
    router.replace({ name: 'order-detail', params: { id: created.id } });
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    loading.value = false;
  }
}
</script>

<template>
  <div class="page">
    <div class="card">
      <p v-if="isSelf" class="muted" style="margin-top:0">
        本次为自己下单，无需选择老人绑定关系。
      </p>
      <div v-if="!isSelf" class="field">
        <label>老人 ID *</label>
        <input v-model="form.elderId" placeholder="被呼叫/服务的老人标识" />
      </div>
      <div class="field">
        <label>{{ isSelf ? '称呼（可选）' : '老人称呼（可选）' }}</label>
        <input v-model="form.displayName" :placeholder="isSelf ? '如：我自己' : '如：张阿姨'" />
      </div>
      <div class="field">
        <label>服务类别</label>
        <select v-model="form.category">
          <option v-for="c in CATEGORIES" :key="c" :value="c">{{ c }}</option>
        </select>
      </div>
      <div class="field">
        <label>服务任务详情</label>
        <textarea
          v-model="form.serviceTask"
          maxlength="255"
          placeholder="例如：陪老人去华西医院心内科复诊、去四川省人民医院取降压药"
        />
      </div>
      <div class="field">
        <label>预计时长（分钟）</label>
        <input v-model.number="form.estimatedMinutes" type="number" min="10" step="10" />
      </div>
      <div class="field">
        <label>支付方</label>
        <select v-model="form.paidBy">
          <option v-for="p in PAID_BY" :key="p.v" :value="p.v">{{ p.t }}</option>
        </select>
      </div>
      <div class="field">
        <label>执行方式</label>
        <select v-model="form.scheduleType">
          <option value="IMMEDIATE">立即单</option>
          <option value="SCHEDULED">预约单</option>
        </select>
      </div>
      <template v-if="form.scheduleType === 'SCHEDULED'">
        <div class="field">
          <label>预约开始时间</label>
          <input v-model="form.scheduledStart" type="datetime-local" />
        </div>
        <div class="field">
          <label>预约结束时间</label>
          <input v-model="form.scheduledEnd" type="datetime-local" />
        </div>
        <p class="muted">预约单收取服务费（上限 20 元），本演示固定 10 元。</p>
      </template>
      <div class="field">
        <label>地址（可选）</label>
        <input v-model="form.addressFull" placeholder="服务地址" />
      </div>
      <div class="field">
        <label>给服务者的备注（可选）</label>
        <textarea v-model="form.childNote" placeholder="如：老人听力弱，请大声沟通" />
      </div>
      <label
        v-if="!isSelf"
        style="display:flex;gap:8px;align-items:center;margin-bottom:16px;font-size:14px"
      >
        <input v-model="form.notifiedElder" type="checkbox" style="width:auto" />
        我已告知老人本次下单
      </label>
      <button class="btn" :disabled="loading" @click="submit">
        {{ loading ? '提交中…' : '提交订单' }}
      </button>
      <p v-if="error" class="error">{{ error }}</p>
    </div>
  </div>
</template>
