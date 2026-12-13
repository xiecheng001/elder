<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { api, type CompletePayload, type Order } from '../api';
import { BleArrivalError, verifyBandPresence } from '../ble/bleArrival';

const props = defineProps<{ id: string }>();

const order = ref<Order | null>(null);
const loading = ref(true);
const busy = ref(false);
const uploading = ref(false);
const arriving = ref(false);
const bleHint = ref('');
const error = ref('');
const completionType = ref<'MEDICAL' | 'ERRAND'>('ERRAND');
const actualMinutes = ref<number | ''>('');
const conditionNote = ref('');
const fileInput = ref<HTMLInputElement | null>(null);
const uploaded = ref<Array<{ objectKey: string; preview: string; name: string }>>([]);

const STATUS_TEXT: Record<string, string> = {
  PENDING_ACCEPT: '待接单', ACCEPTED: '已接单', DEPARTED: '已出发',
  ARRIVED: '已到达', IN_SERVICE: '服务中', PENDING_CONFIRM: '待确认',
  COMPLETED: '已完成', CANCELLED: '已取消', EXCEPTION: '异常', DISPUTED: '异议中',
};

const canComplete = computed(
  () =>
    !!order.value &&
    order.value.status === 'IN_SERVICE' &&
    uploaded.value.length > 0 &&
    actualMinutes.value !== '' &&
    Number(actualMinutes.value) > 0 &&
    conditionNote.value.trim().length > 0,
);

/** 接单后 5 分钟内可无责取消并回滚抢单池。 */
const canCancelByProvider = computed(() => {
  if (!order.value || order.value.status !== 'ACCEPTED' || !order.value.acceptedAt) return false;
  return Date.now() - order.value.acceptedAt < 5 * 60 * 1000;
});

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

/** 零成本地图唤起：高德 URI 搜索地址文本，无需 Key。 */
function openMap() {
  const address = order.value?.address || order.value?.region || '';
  if (!address) return;
  const region = localStorage.getItem('provider_region') || '';
  const city = region.split('-')[1] || '成都市';
  window.open(
    `https://uri.amap.com/search?keyword=${encodeURIComponent(address)}&city=${encodeURIComponent(city)}`,
    '_blank',
  );
}

/** 接单人无责拒单：5 分钟内可取消并回滚抢单池。 */
function cancelByProvider() {
  if (!order.value || !canCancelByProvider.value) return;
  const reason = window.prompt('请填写取消原因（接单 5 分钟内无责取消）', '行程冲突，无法按时到达');
  if (!reason || !reason.trim()) return;
  act(() => api.cancelByProvider(order.value!.id, reason.trim()));
}

/** 获取当前坐标；拒绝定位时抛出可读错误。 */
function getCurrentPosition(): Promise<GeolocationPosition> {
  return new Promise((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(resolve, reject, {
      enableHighAccuracy: true,
      timeout: 8000,
      maximumAge: 0,
    });
  });
}

/**
 * 到达打卡：定位 + BLE 物理在场双重校验。
 * 1) 获取 GPS；2) 连接订单关联手环并读取加密令牌；3) 携带 bleVerified/bleRssi 调用 /arrive。
 */
async function arriveWithVerification() {
  if (!order.value || arriving.value) return;
  if (!navigator.geolocation) {
    window.alert('必须开启定位才能打卡');
    return;
  }
  if (!order.value.deviceId) {
    error.value = '订单缺少手环设备标识，暂时无法完成蓝牙校验，请联系运营';
    return;
  }

  arriving.value = true;
  error.value = '';
  bleHint.value = '正在获取定位…';
  try {
    const position = await getCurrentPosition();
    bleHint.value = '请选择并连接老人手环…';
    const ble = await verifyBandPresence(order.value.deviceId);
    bleHint.value = ble.rssiMeasured
      ? `蓝牙校验通过（RSSI ${ble.rssi} dBm），正在打卡…`
      : `蓝牙校验通过（浏览器未提供 RSSI，按 ${ble.rssi} dBm 上报），正在打卡…`;
    order.value = await api.arrive(order.value.id, {
      lat: position.coords.latitude,
      lng: position.coords.longitude,
      bleVerified: true,
      bleRssi: ble.rssi,
    });
    bleHint.value = '打卡成功';
  } catch (e) {
    if (e instanceof BleArrivalError) {
      bleHint.value = '';
      error.value = e.message;
    } else if ((e as GeolocationPositionError)?.code !== undefined) {
      bleHint.value = '';
      error.value = '必须开启定位才能打卡，请在浏览器设置中允许定位后重试';
    } else {
      bleHint.value = '';
      error.value = (e as Error).message;
    }
  } finally {
    arriving.value = false;
  }
}

function pickFiles() {
  fileInput.value?.click();
}

/** 逐张直传：presign(PUT) → fetch 上传 → confirm 落对象 key。 */
async function onFilesPicked(event: Event) {
  const input = event.target as HTMLInputElement;
  const files = Array.from(input.files ?? []);
  input.value = '';
  if (!files.length || !order.value) return;

  uploading.value = true;
  error.value = '';
  try {
    for (const file of files) {
      if (!file.type.startsWith('image/')) {
        throw new Error('只能上传图片凭证');
      }
      const presign = await api.presignEvidence(order.value.id, {
        contentType: file.type,
        fileName: file.name,
        uploadType: 'PUT',
      });
      const resp = await fetch(presign.url, {
        method: 'PUT',
        headers: presign.headers ?? { 'Content-Type': file.type },
        body: file,
      });
      if (!resp.ok) {
        throw new Error(`图片上传失败（${resp.status}）`);
      }
      await api.confirmEvidence(order.value.id, {
        objectKey: presign.objectKey,
        fileName: file.name,
        size: file.size,
        contentType: file.type,
        uploadType: 'PUT',
        kind: completionType.value,
      });
      uploaded.value.push({
        objectKey: presign.objectKey,
        preview: URL.createObjectURL(file),
        name: file.name,
      });
    }
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    uploading.value = false;
  }
}

function removeUploaded(index: number) {
  const item = uploaded.value[index];
  if (item) URL.revokeObjectURL(item.preview);
  uploaded.value.splice(index, 1);
}

function complete() {
  if (!order.value) return;
  if (!canComplete.value) {
    error.value = '请先上传至少一张现场凭证，并填写实际时长和情况说明';
    return;
  }
  const keys = uploaded.value.map((item) => item.objectKey);
  const note = conditionNote.value.trim();
  const payload: CompletePayload = {
    completionType: completionType.value,
    actualMinutes: Number(actualMinutes.value),
    conditionNote: note,
    completionEvidence: keys,
    ...(completionType.value === 'MEDICAL'
      ? { reportPhotos: keys, medicalSummary: note }
      : { itemPhoto: keys[0], completionPhoto: keys[1] ?? keys[0] }),
  };
  act(() => api.complete(order.value!.id, payload));
}

onMounted(load);
onBeforeUnmount(() => {
  for (const item of uploaded.value) URL.revokeObjectURL(item.preview);
});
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
        <p v-if="order.serviceTask" class="service-task">{{ order.serviceTask }}</p>
        <p class="muted">订单号：{{ order.id }}</p>
        <p class="muted">执行方式：{{ order.scheduleType === 'SCHEDULED' ? '预约单' : '立即单' }}</p>
        <p v-if="order.address || order.region" class="muted">
          服务地点：
          <a class="address-link" href="javascript:void(0)" @click="openMap">
            {{ order.address || order.region }}
          </a>
        </p>
      </div>

      <div class="card" style="display:flex;flex-direction:column;gap:10px">
        <button v-if="order.status === 'PENDING_ACCEPT'" class="btn" :disabled="busy"
          @click="act(() => api.accept(order!.id))">接单</button>
        <button v-if="order.status === 'ACCEPTED'" class="btn" :disabled="busy"
          @click="act(() => api.depart(order!.id))">出发</button>
        <button
          v-if="canCancelByProvider"
          class="btn secondary"
          :disabled="busy"
          @click="cancelByProvider"
        >取消订单（5 分钟内无责）</button>
        <button
          v-if="order.status === 'DEPARTED'"
          class="btn"
          :disabled="busy || arriving"
          @click="arriveWithVerification"
        >{{ arriving ? '蓝牙校验中…' : '到达（蓝牙 + 定位校验）' }}</button>
        <p v-if="bleHint" class="muted" style="margin:0">{{ bleHint }}</p>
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
            <label>现场凭证 *</label>
            <div class="upload-box" @click="pickFiles">
              <span class="upload-plus">＋</span>
              <span>点击上传现场照片/单据</span>
            </div>
            <input
              ref="fileInput"
              type="file"
              accept="image/*"
              multiple
              hidden
              @change="onFilesPicked"
            />
            <div v-if="uploaded.length" class="thumb-grid">
              <div v-for="(item, index) in uploaded" :key="item.objectKey" class="thumb">
                <img :src="item.preview" :alt="item.name" />
                <button type="button" class="thumb-remove" @click.stop="removeUploaded(index)">×</button>
              </div>
            </div>
            <p v-if="uploading" class="muted">上传中…</p>
            <p v-else-if="uploaded.length" class="muted">已上传 {{ uploaded.length }} 张凭证</p>
          </div>

          <div class="field">
            <label>实际时长（分钟）*</label>
            <input v-model.number="actualMinutes" type="number" min="1" placeholder="如：45" />
          </div>
          <div class="field">
            <label>情况说明 *</label>
            <textarea
              v-model="conditionNote"
              placeholder="服务情况、老人状态、单据说明等"
            />
          </div>
          <button
            class="btn"
            :disabled="busy || uploading || !canComplete"
            @click="complete"
          >
            {{ busy ? '提交中…' : '完成服务' }}
          </button>
          <p class="muted" style="margin:0">
            至少上传 1 张凭证，并填写实际时长和情况说明后才能完成服务。
          </p>
        </template>
      </div>

      <p v-if="error" class="error">{{ error }}</p>
    </template>
  </div>
</template>
