<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { api, type Order } from '../api';

const router = useRouter();
const orders = ref<Order[]>([]);
const loading = ref(true);
const error = ref('');
const acceptingId = ref('');
const located = ref(false);
const newOrderToast = ref('');

/** 已见过的订单 ID，用于轮询时识别“新订单”。 */
const knownOrderIds = new Set<string>();
let firstLoadDone = false;
let pollTimer: ReturnType<typeof setInterval> | undefined;
let toastTimer: ReturnType<typeof setTimeout> | undefined;

let audioContext: AudioContext | null = null;

/**
 * Web Audio 合成短促「叮咚」声，无需音频文件。
 * 浏览器要求在用户交互后播放，首次失败时静默降级。
 */
function playDing() {
  try {
    const AudioCtor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtor) return;
    audioContext = audioContext ?? new AudioCtor();
    if (audioContext.state === 'suspended') {
      void audioContext.resume();
    }
    const ctx = audioContext;
    [880, 1174.66].forEach((frequency, index) => {
      const start = ctx.currentTime + index * 0.16;
      const oscillator = ctx.createOscillator();
      const gain = ctx.createGain();
      oscillator.type = 'sine';
      oscillator.frequency.value = frequency;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.25, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.18);
      oscillator.connect(gain);
      gain.connect(ctx.destination);
      oscillator.start(start);
      oscillator.stop(start + 0.2);
    });
  } catch {
    // 音效失败不影响订单刷新
  }
}

function showNewOrderToast(count: number) {
  newOrderToast.value = `有 ${count} 条新订单，请及时查看`;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    newOrderToast.value = '';
  }, 3000);
}

const REGION_OPTIONS = [
  '四川省-成都市-武侯区',
  '四川省-成都市-锦江区',
  '四川省-成都市-青羊区',
  '四川省-成都市-成华区',
  '四川省-成都市-金牛区',
  '北京市-北京市-朝阳区',
];
const savedRegion = localStorage.getItem('provider_region') || '';
const selectedRegion = ref(
  REGION_OPTIONS.includes(savedRegion) ? savedRegion : REGION_OPTIONS[0],
);
const regionParts = computed(() => selectedRegion.value.split('-'));
/** 后端 city 参数：精确到区，如“成都市武侯区” */
const cityFilter = computed(() => `${regionParts.value[1] || '成都市'}${regionParts.value[2] || ''}`);
/** 地图 URI 的 city 参数：只传城市名 */
const mapCity = computed(() => regionParts.value[1] || '成都市');

function onRegionChange(event: Event) {
  const value = (event.target as HTMLSelectElement).value;
  selectedRegion.value = value;
  const parts = value.split('-');
  localStorage.setItem('provider_region', value);
  localStorage.setItem('provider_city', `${parts[1] || '成都市'}${parts[2] || ''}`);
  load();
}

/** 尝试一次浏览器定位；无逆地理编码，仅作为“已定位”体验提示，城市仍用自选值。 */
function tryLocate() {
  if (!navigator.geolocation) return;
  navigator.geolocation.getCurrentPosition(
    () => {
      located.value = true;
    },
    () => {
      located.value = false;
    },
    { timeout: 4000, maximumAge: 60000 },
  );
}

/** 零成本地图唤起：高德 URI 搜索地址文本，无需申请 Key。 */
function openMap(o: Order) {
  const address = o.address || o.region || '';
  if (!address) return;
  const url = `https://uri.amap.com/search?keyword=${encodeURIComponent(address)}&city=${encodeURIComponent(mapCity.value)}`;
  window.open(url, '_blank');
}

const STATUS_TEXT: Record<string, string> = {
  PENDING_ACCEPT: '待接单', ACCEPTED: '已接单', DEPARTED: '已出发',
  ARRIVED: '已到达', IN_SERVICE: '服务中', PENDING_CONFIRM: '待确认',
  COMPLETED: '已完成', CANCELLED: '已取消', EXCEPTION: '异常', DISPUTED: '异议中',
};

function regionLabel(region?: string): string {
  if (!region) return '四川省成都市';
  const match = region.match(/^(.+?省)?(.+?市)/);
  return match ? `${match[1] ?? ''}${match[2]}` : region;
}

function openDetail(o: Order) {
  router.push({ name: 'order-detail', params: { id: o.id } });
}

function goProfile() {
  router.push({ name: 'profile' });
}

async function onAction(o: Order) {
  if (o.status !== 'PENDING_ACCEPT') {
    openDetail(o);
    return;
  }
  acceptingId.value = o.id;
  error.value = '';
  try {
    await api.accept(o.id);
    openDetail(o);
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    acceptingId.value = '';
  }
}

async function load(silent = false, notifyNew = false) {
  if (!silent) loading.value = true;
  error.value = '';
  try {
    const items = await api.listOrders(cityFilter.value);
    const fresh = items.filter(
      (item) => !knownOrderIds.has(item.id) && item.status === 'PENDING_ACCEPT',
    );
    items.forEach((item) => knownOrderIds.add(item.id));
    orders.value = items;
    // 首屏加载不提示；仅轮询发现的新待接单播放音效 + Toast
    if (firstLoadDone && notifyNew && fresh.length > 0) {
      playDing();
      showNewOrderToast(fresh.length);
    }
    firstLoadDone = true;
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    if (!silent) loading.value = false;
  }
}
onMounted(() => {
  tryLocate();
  load();
  // 20 秒轮询，发现新订单立即提醒
  pollTimer = setInterval(() => load(true, true), 20000);
});

onBeforeUnmount(() => {
  if (pollTimer) clearInterval(pollTimer);
  if (toastTimer) clearTimeout(toastTimer);
  if (audioContext) void audioContext.close();
});
</script>

<template>
  <div class="page">
    <div class="hall-head">
      <h2>订单大厅</h2>
      <span v-if="located" class="hall-city">已定位</span>
      <button class="pill" @click="goProfile">个人中心</button>
      <button class="pill" @click="load(false, false)">刷新</button>
    </div>

    <div class="hall-region">
      <span>当前接单区域</span>
      <select v-model="selectedRegion" @change="onRegionChange">
        <option v-for="region in REGION_OPTIONS" :key="region" :value="region">{{ region }}</option>
      </select>
    </div>

    <div v-if="newOrderToast" class="toast">{{ newOrderToast }}</div>

    <div v-if="loading" class="empty">加载中…</div>
    <div v-else-if="error" class="empty error">{{ error }}</div>
    <div v-else-if="orders.length === 0" class="empty">当前区域暂无可接订单。</div>

    <div v-for="o in orders" :key="o.id" class="card hall-card">
      <div class="hall-top" @click="openDetail(o)">
        <span class="hall-loc" @click.stop="openMap(o)">
          📍 {{ o.address || regionLabel(o.region) }} ｜ 距离 500m
        </span>
        <span class="hall-price">¥{{ Number(o.priceFinal ?? o.priceRef).toFixed(2) }}</span>
      </div>

      <div class="hall-main" @click="openDetail(o)">
        <strong class="hall-category">{{ o.category }}</strong>
        <span class="hall-tag">{{ o.scheduleType === 'SCHEDULED' ? '预约单' : '立即单' }}</span>
        <span v-if="o.status !== 'PENDING_ACCEPT'" class="hall-tag status">
          {{ STATUS_TEXT[o.status] || o.status }}
        </span>
      </div>

      <div v-if="o.serviceTask" class="hall-task" @click="openDetail(o)">
        {{ o.serviceTask }}
      </div>

      <div class="muted" @click="openDetail(o)">
        {{ o.displayName || '匿名用户' }} · 预计 {{ o.estimatedMinutes || 60 }} 分钟
      </div>

      <button
        class="btn hall-btn"
        :class="{ secondary: o.status !== 'PENDING_ACCEPT' }"
        :disabled="acceptingId === o.id"
        @click.stop="onAction(o)"
      >
        {{ acceptingId === o.id ? '处理中…' : (o.status === 'PENDING_ACCEPT' ? '立即抢单' : '查看详情') }}
      </button>
    </div>
  </div>
</template>
