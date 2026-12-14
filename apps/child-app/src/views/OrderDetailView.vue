<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { api, type Order } from '../api';

const props = defineProps<{ id: string }>();

const order = ref<Order | null>(null);
const loading = ref(true);
const busy = ref(false);
const error = ref('');
const previewUrl = ref('');
const showReview = ref(false);
const reviewRating = ref(5);
const reviewTags = ref<string[]>([]);
const reviewContent = ref('');
const reviewSubmitting = ref(false);

const REVIEW_TAGS = ['准时', '耐心', '专业', '沟通顺畅', '态度好'];

function maybeAskReview() {
  if (order.value?.status === 'COMPLETED' && !order.value.review) {
    showReview.value = true;
  }
}

function toggleTag(tag: string) {
  const index = reviewTags.value.indexOf(tag);
  if (index === -1) reviewTags.value.push(tag);
  else reviewTags.value.splice(index, 1);
}

async function submitReview() {
  if (!order.value) return;
  reviewSubmitting.value = true;
  error.value = '';
  try {
    const review = await api.reviewOrder(order.value.id, {
      rating: reviewRating.value,
      tags: reviewTags.value,
      content: reviewContent.value.trim() || undefined,
    });
    order.value = { ...order.value, review };
    showReview.value = false;
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    reviewSubmitting.value = false;
  }
}

const STATUS_TEXT: Record<string, string> = {
  PENDING_PAY: '待支付', PENDING_ACCEPT: '待接单', ACCEPTED: '已接单',
  DEPARTED: '已出发', ARRIVED: '已到达', IN_SERVICE: '服务中',
  PENDING_CONFIRM: '待确认', COMPLETED: '已完成', CANCELLED: '已取消',
  EXCEPTION: '异常', DISPUTED: '异议中',
};

const evidenceItems = computed(() => order.value?.completionEvidenceUrls ?? []);
/** 老人求助语音：默认开启授权，关闭后整块不渲染。 */
const showVoice = computed(() => order.value?.elderAuthorizedVoice === true);
const voiceUrl = ref('');
const voiceText = ref('');
const voiceLoading = ref(false);

async function loadVoice() {
  if (!order.value || voiceLoading.value) return;
  voiceLoading.value = true;
  error.value = '';
  try {
    const res = await api.getOrderAudio(order.value.id);
    voiceUrl.value = res.url;
    voiceText.value = order.value.asrText || '';
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    voiceLoading.value = false;
  }
}
/** “为自己下单”：受益人与下单人一致，不展示“已告知老人”。 */
const isSelfOrder = computed(
  () =>
    !!order.value &&
    (order.value.isSelfOrder === true ||
      !order.value.elderId ||
      order.value.elderId === api.getUserId()),
);
const showEvidence = computed(
  () =>
    !!order.value &&
    ['PENDING_CONFIRM', 'COMPLETED', 'DISPUTED'].includes(order.value.status) &&
    evidenceItems.value.length > 0,
);

async function load() {
  loading.value = true;
  error.value = '';
  try {
    order.value = await api.getOrder(props.id);
    maybeAskReview();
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
    maybeAskReview();
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}

function fmt(ts?: number | null): string {
  return ts ? new Date(ts).toLocaleString('zh-CN') : '—';
}

/** 零成本地图唤起：高德 URI 搜索地址文本，无需 Key。 */
function openMap() {
  const address = order.value?.address;
  if (!address) return;
  const match = address.match(/^(.+?省)?(.+?市)/);
  const city = match?.[2] || '成都市';
  window.open(
    `https://uri.amap.com/search?keyword=${encodeURIComponent(address)}&city=${encodeURIComponent(city)}`,
    '_blank',
  );
}

function dispute() {
  if (!order.value) return;
  const reason = window.prompt('请填写异议原因', '服务与预期不符');
  if (!reason || !reason.trim()) return;
  act(() => api.disputeOrder(order.value!.id, reason.trim()));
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
        <p v-if="order.serviceTask" class="service-task">{{ order.serviceTask }}</p>
        <p class="muted">订单号：{{ order.id }}</p>
        <p class="muted">执行方式：{{ order.scheduleType === 'SCHEDULED' ? '预约单' : '立即单' }}</p>
        <p class="muted">支付方：{{ order.paidBy }}</p>
        <p v-if="order.address" class="muted">
          服务地址：
          <a class="address-link" href="javascript:void(0)" @click="openMap">{{ order.address }}</a>
        </p>
        <p v-if="order.scheduleType === 'SCHEDULED'" class="muted">
          预约时间：{{ fmt(order.scheduledStartTime) }} ~ {{ fmt(order.scheduledEndTime) }}
        </p>
        <p v-if="!isSelfOrder" class="muted">已告知老人：{{ order.notifiedElder ? '是' : '否' }}</p>
        <div v-if="order.review" class="review-summary">
          <div class="stars-text">
            本次评价：{{ '★'.repeat(order.review.rating) }}{{ '☆'.repeat(5 - order.review.rating) }}
          </div>
          <p v-if="order.review.tags?.length" class="muted" style="margin:4px 0 0">
            标签：{{ order.review.tags.join('、') }}
          </p>
          <p v-if="order.review.content" style="margin:4px 0 0">{{ order.review.content }}</p>
        </div>
      </div>

      <div v-if="showVoice" class="card">
        <h3 style="margin:0 0 8px">老人求助语音</h3>
        <p class="muted" style="margin:0 0 10px">老人已开启语音授权，仅用于了解诉求。</p>
        <button
          v-if="!voiceUrl"
          class="btn secondary"
          :disabled="voiceLoading"
          @click="loadVoice"
        >
          {{ voiceLoading ? '加载中…' : '查看语音摘要并播放' }}
        </button>
        <audio v-else :src="voiceUrl" controls style="width:100%"></audio>
        <p v-if="voiceText" class="note-box" style="margin-top:10px">{{ voiceText }}</p>
      </div>

      <div
        v-if="order.status === 'IN_SERVICE'"
        class="card status-hint"
      >
        <strong>服务进行中</strong>
        <p class="muted" style="margin:6px 0 0">
          接单人正在履约，完成服务后会通知您验收。
        </p>
      </div>

      <div v-if="showEvidence" class="card">
        <h3 style="margin:0 0 10px">接单人上传的凭证</h3>
        <div class="photo-grid">
          <div
            v-for="item in evidenceItems"
            :key="item.objectKey"
            class="photo-item"
            @click="previewUrl = item.url"
          >
            <img :src="item.url" :alt="item.objectKey" />
          </div>
        </div>

        <div v-if="order.completionNote" class="note-box">
          <div class="muted">接单人情况说明</div>
          <p style="margin:4px 0 0">{{ order.completionNote }}</p>
        </div>
        <p v-if="order.actualMinutes" class="muted" style="margin:8px 0 0">
          实际时长：{{ order.actualMinutes }} 分钟
        </p>
      </div>

      <div class="card row" style="flex-direction:column;gap:10px">
        <button
          v-if="order.status === 'PENDING_PAY'"
          class="btn" :disabled="busy"
          @click="act(() => api.pay(order!.id).then(() => api.getOrder(order!.id)))"
        >发起支付</button>

        <template v-if="order.status === 'PENDING_CONFIRM'">
          <button class="btn" :disabled="busy" @click="act(() => api.confirmOrder(order!.id))">
            确认完成
          </button>
          <button class="btn danger" :disabled="busy" @click="dispute">
            提出异议
          </button>
        </template>

        <button
          v-if="['PENDING_PAY','PENDING_ACCEPT'].includes(order.status)"
          class="btn secondary" :disabled="busy"
          @click="act(() => api.cancelOrder(order!.id, '子女取消'))"
        >取消订单</button>

        <button
          v-if="order.status === 'COMPLETED' && !order.review"
          class="btn secondary"
          @click="showReview = true"
        >评价本次服务</button>
      </div>

      <p v-if="error" class="error">{{ error }}</p>
    </template>

    <div v-if="previewUrl" class="lightbox" @click="previewUrl = ''">
      <img :src="previewUrl" alt="凭证预览" @click.stop />
    </div>

    <div v-if="showReview" class="review-modal">
      <div class="review-card">
        <h3>评价本次服务</h3>
        <div class="stars">
          <button
            v-for="n in 5"
            :key="n"
            type="button"
            class="star"
            :class="{ active: n <= reviewRating }"
            @click="reviewRating = n"
          >★</button>
        </div>
        <div class="review-tags">
          <button
            v-for="tag in REVIEW_TAGS"
            :key="tag"
            type="button"
            class="review-tag"
            :class="{ active: reviewTags.includes(tag) }"
            @click="toggleTag(tag)"
          >{{ tag }}</button>
        </div>
        <textarea
          v-model="reviewContent"
          maxlength="500"
          placeholder="说说本次服务体验（可选）"
        />
        <div class="row" style="margin-top:10px">
          <button class="btn secondary" :disabled="reviewSubmitting" @click="showReview = false">
            稍后再说
          </button>
          <button class="btn" :disabled="reviewSubmitting" @click="submitReview">
            {{ reviewSubmitting ? '提交中…' : '提交评价' }}
          </button>
        </div>
        <p v-if="error" class="error">{{ error }}</p>
      </div>
    </div>
  </div>
</template>
