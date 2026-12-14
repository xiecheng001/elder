<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { api, type MeResult } from '../api';

/**
 * 个人中心：账号资料、切换身份、退出登录。
 * 与小程序端个人信息页保持一致的入口收敛（不在业务页暴露身份切换）。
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
const switching = ref(false);

let toastTimer: number | undefined;

const phoneText = computed(() => {
  const phone = me.value?.phone;
  if (!phone) return '未绑定手机号';
  return /^1\d{10}$/.test(phone) ? `${phone.slice(0, 3)}****${phone.slice(-4)}` : phone;
});
const roleText = computed(() => {
  const role = me.value?.role;
  return role ? ROLE_LABEL[role] || role : '未选择身份';
});
const avatarText = computed(() => (roleText.value || '接').slice(0, 1));
const otherRoles = computed(() =>
  SWITCHABLE_ROLES.filter((role) => role !== me.value?.role),
);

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
        <div class="menu-row danger" @click="onLogout">
          <span>退出登录</span>
          <span class="menu-arrow">›</span>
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
.role-btn {
  margin-top: 10px;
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
