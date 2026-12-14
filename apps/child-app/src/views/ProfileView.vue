<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { api, type ElderBinding, type MeResult } from '../api';

/**
 * 个人中心：账号资料、切换身份、我的长辈（绑定管理）、设备配网指引、退出登录。
 * 与小程序端个人信息页保持一致的能力边界（不缓存手机号等隐私字段）。
 */

const ROLE_LABEL: Record<string, string> = {
  CHILD: '子女身份',
  ELDER: '老人身份',
  PROVIDER: '接单人身份',
  OPS: '运营身份',
};
const SWITCHABLE_ROLES = ['CHILD', 'ELDER', 'PROVIDER'] as const;

const router = useRouter();

const me = ref<MeResult | null>(null);
const loading = ref(true);
const error = ref('');
const toast = ref('');

const showRoles = ref(false);
const showProvisioningTip = ref(false);
const switching = ref(false);

const showElders = ref(false);
const elders = ref<ElderBinding[]>([]);
const eldersLoading = ref(false);
const unbindingId = ref('');

const showAddElder = ref(false);
const newElderName = ref('');
const newElderPhone = ref('');
const adding = ref(false);

let toastTimer: number | undefined;

const phoneText = computed(() => maskPhone(me.value?.phone));
const roleText = computed(() => {
  const role = me.value?.role;
  return role ? ROLE_LABEL[role] || role : '未选择身份';
});
const avatarText = computed(() => (roleText.value || '用户').slice(0, 1));
const otherRoles = computed(() =>
  SWITCHABLE_ROLES.filter((role) => role !== me.value?.role),
);

function maskPhone(phone?: string | null): string {
  if (!phone) return '未绑定手机号';
  return /^1\d{10}$/.test(phone) ? `${phone.slice(0, 3)}****${phone.slice(-4)}` : phone;
}

function flash(message: string) {
  toast.value = message;
  if (toastTimer) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toast.value = '';
  }, 2000);
}

async function loadMe() {
  loading.value = true;
  error.value = '';
  try {
    me.value = await api.getMe();
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    loading.value = false;
  }
}

async function loadElders() {
  eldersLoading.value = true;
  try {
    elders.value = await api.listElders();
  } catch (e) {
    flash((e as Error).message);
  } finally {
    eldersLoading.value = false;
  }
}

async function toggleElders() {
  showElders.value = !showElders.value;
  if (showElders.value) {
    await loadElders();
  }
}

async function onUnbind(elder: ElderBinding) {
  const name = elder.elderName || '该长辈';
  if (!window.confirm(`确定解除与「${name}」的绑定吗？解除后将无法查看其订单。`)) return;
  unbindingId.value = elder.elderId;
  try {
    await api.unbindElder(elder.elderId);
    flash('已解除绑定');
    await loadElders();
  } catch (e) {
    flash((e as Error).message);
  } finally {
    unbindingId.value = '';
  }
}

async function onAddElder() {
  const name = newElderName.value.trim();
  const phone = newElderPhone.value.trim();
  if (!name) {
    flash('请填写老人姓名');
    return;
  }
  if (!/^1[3-9]\d{9}$/.test(phone)) {
    flash('请填写正确的老人手机号');
    return;
  }
  adding.value = true;
  try {
    await api.bindElder(phone, name);
    showAddElder.value = false;
    newElderName.value = '';
    newElderPhone.value = '';
    flash('添加成功');
    showElders.value = true;
    await loadElders();
  } catch (e) {
    flash((e as Error).message);
  } finally {
    adding.value = false;
  }
}

/** 切换身份：服务端写入 role 后清本地登录态，要求重新登录。 */
async function onSwitchRole(role: string) {
  if (switching.value) return;
  switching.value = true;
  error.value = '';
  try {
    await api.setRole(role);
    api.logout();
    showRoles.value = false;
    flash('身份已切换，请重新登录');
    window.setTimeout(() => router.replace({ name: 'login' }), 800);
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    switching.value = false;
  }
}

function onLogout() {
  if (!window.confirm('确定退出登录吗？')) return;
  api.logout();
  router.replace({ name: 'login' });
}

onMounted(loadMe);
</script>

<template>
  <div class="page">
    <div v-if="loading" class="empty">加载中…</div>

    <template v-else>
      <div class="card profile-head">
        <div class="profile-avatar">{{ avatarText }}</div>
        <div class="profile-meta">
          <div class="profile-phone">{{ phoneText }}</div>
          <span class="pill">{{ roleText }}</span>
        </div>
      </div>

      <div class="card menu">
        <div class="menu-row" @click="showRoles = true">
          <span>切换身份</span>
          <span class="menu-arrow">›</span>
        </div>
        <div class="menu-row" @click="toggleElders">
          <span>我的长辈</span>
          <span class="menu-arrow">{{ showElders ? '⌄' : '›' }}</span>
        </div>
        <div class="menu-row" @click="showProvisioningTip = !showProvisioningTip">
          <span>设备配网</span>
          <span class="menu-arrow">›</span>
        </div>
        <div class="menu-row danger" @click="onLogout">
          <span>退出登录</span>
          <span class="menu-arrow">›</span>
        </div>
      </div>

      <div v-if="showProvisioningTip" class="card note-box">
        设备配网需要在微信小程序内完成：打开小程序 → 个人中心 → 为其配置网络。
        H5 端暂不支持搜索设备热点。
      </div>

      <div v-if="showElders" class="card">
        <div class="section-head">
          <strong>我的长辈</strong>
          <button class="btn secondary mini-btn" @click="showAddElder = true">+ 添加老人</button>
        </div>

        <div v-if="eldersLoading" class="muted">加载中…</div>
        <div v-else-if="!elders.length" class="empty">暂无绑定长辈</div>

        <div v-for="elder in elders" :key="elder.elderId" class="elder-item">
          <div class="elder-info">
            <div class="elder-name">{{ elder.elderName || '长辈' }}</div>
            <div class="muted">{{ maskPhone(elder.elderId) }}</div>
          </div>
          <span class="pill green">已绑定</span>
          <button
            class="btn danger mini-btn"
            :disabled="unbindingId === elder.elderId"
            @click="onUnbind(elder)"
          >
            {{ unbindingId === elder.elderId ? '解绑中…' : '解除绑定' }}
          </button>
        </div>
      </div>

      <p v-if="error" class="error">{{ error }}</p>
    </template>

    <div v-if="showRoles" class="modal">
      <div class="modal-card">
        <h3>切换身份</h3>
        <p class="muted">切换后需要用当前手机号重新登录。</p>
        <button
          v-for="role in otherRoles"
          :key="role"
          class="btn secondary role-btn"
          :disabled="switching"
          @click="onSwitchRole(role)"
        >
          {{ ROLE_LABEL[role] }}
        </button>
        <button class="btn" :disabled="switching" @click="showRoles = false">取消</button>
      </div>
    </div>

    <div v-if="showAddElder" class="modal">
      <div class="modal-card">
        <h3>添加老人</h3>
        <div class="field">
          <label>老人姓名</label>
          <input v-model="newElderName" maxlength="32" placeholder="请输入老人姓名" />
        </div>
        <div class="field">
          <label>老人手机号（作为绑定编号）</label>
          <input v-model="newElderPhone" type="tel" maxlength="11" placeholder="请输入手机号" />
        </div>
        <div class="modal-actions">
          <button class="btn secondary" :disabled="adding" @click="showAddElder = false">取消</button>
          <button class="btn" :disabled="adding" @click="onAddElder">
            {{ adding ? '提交中…' : '完成绑定' }}
          </button>
        </div>
      </div>
    </div>

    <div v-if="toast" class="toast">{{ toast }}</div>
  </div>
</template>

<style scoped>
.profile-head {
  display: flex;
  align-items: center;
  gap: 14px;
}
.profile-avatar {
  width: 56px;
  height: 56px;
  border-radius: 50%;
  background: #2f7df6;
  color: #fff;
  font-size: 24px;
  font-weight: 600;
  display: flex;
  align-items: center;
  justify-content: center;
}
.profile-meta {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.profile-phone {
  font-size: 16px;
  font-weight: 600;
  color: var(--text);
}
.menu {
  padding: 4px 16px;
}
.menu-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 14px 0;
  border-bottom: 1px solid var(--border);
  cursor: pointer;
  font-size: 15px;
}
.menu-row:last-child {
  border-bottom: none;
}
.menu-row.danger {
  color: var(--danger);
}
.menu-arrow {
  color: var(--muted);
}
.section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12px;
}
.elder-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 0;
  border-bottom: 1px solid var(--border);
}
.elder-item:last-child {
  border-bottom: none;
}
.elder-info {
  flex: 1;
  min-width: 0;
}
.elder-name {
  font-size: 15px;
  font-weight: 600;
  color: var(--text);
}
.mini-btn {
  width: auto;
  padding: 6px 12px;
  font-size: 13px;
  border-radius: 8px;
}
.modal {
  position: fixed;
  inset: 0;
  z-index: 100;
  background: rgba(20, 30, 50, 0.55);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 18px;
}
.modal-card {
  width: 100%;
  max-width: 400px;
  background: var(--card);
  border-radius: 16px;
  padding: 20px;
}
.modal-card h3 {
  margin: 0 0 6px;
  font-size: 17px;
}
.modal-card .field {
  margin-top: 14px;
}
.role-btn {
  margin-top: 10px;
}
.modal-actions {
  display: flex;
  gap: 12px;
  margin-top: 8px;
}
.modal-actions .btn {
  flex: 1;
}
.toast {
  position: fixed;
  left: 50%;
  top: 70px;
  transform: translateX(-50%);
  z-index: 120;
  max-width: 80%;
  padding: 10px 16px;
  border-radius: 10px;
  background: rgba(31, 39, 51, 0.92);
  color: #fff;
  font-size: 14px;
  text-align: center;
}
</style>
