<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { api } from '../api';

/**
 * 登录页：默认账号密码登录，可切换验证码登录；底部提供微信登录与手机号绑定闭环。
 * 微信 H5 授权：配置 VITE_WX_APPID 且在微信内时跳转官方授权页，普通浏览器用模拟 code 联调。
 */

type Mode = 'password' | 'otp';

const WX_APPID: string = import.meta.env.VITE_WX_APPID || '';
const router = useRouter();

const mode = ref<Mode>('password');
const phone = ref('');
const password = ref('');
const otp = ref('');
const countdown = ref(0);
const loading = ref(false);
const error = ref('');

const bindingVisible = ref(false);
const bindingToken = ref('');

let timer: number | undefined;

const canSendCode = computed(() => countdown.value === 0);

onMounted(() => {
  // 微信授权回调：从查询串取 code，清理地址栏后直接走登录
  const code = readOauthCode();
  if (code) {
    void runWechatLogin(code);
  }
});

onUnmounted(() => {
  if (timer) window.clearInterval(timer);
});

function readOauthCode(): string {
  const search = new URLSearchParams(window.location.search);
  const hashQuery = window.location.hash.includes('?')
    ? new URLSearchParams(window.location.hash.split('?')[1])
    : new URLSearchParams();
  const code = search.get('code') || hashQuery.get('code') || '';
  if (code) {
    // 避免刷新重复消费 code
    history.replaceState(null, '', `${window.location.pathname}${window.location.hash.split('?')[0]}`);
  }
  return code;
}

function validPhone(value: string): boolean {
  return /^1[3-9]\d{9}$/.test(value);
}

function startCountdown() {
  countdown.value = 60;
  if (timer) window.clearInterval(timer);
  timer = window.setInterval(() => {
    countdown.value -= 1;
    if (countdown.value <= 0) {
      window.clearInterval(timer);
      timer = undefined;
    }
  }, 1000);
}

async function run(task: () => Promise<void>) {
  if (loading.value) return;
  loading.value = true;
  error.value = '';
  try {
    await task();
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    loading.value = false;
  }
}

function toggleMode() {
  mode.value = mode.value === 'password' ? 'otp' : 'password';
  error.value = '';
}

function goRegister() {
  router.push({ name: 'register' });
}

async function onSendCode() {
  if (!canSendCode.value) return;
  if (!validPhone(phone.value)) {
    error.value = '请输入正确的手机号';
    return;
  }
  error.value = '';
  try {
    await api.sendSmsCode(phone.value);
    startCountdown();
  } catch (e) {
    error.value = (e as Error).message;
  }
}

function onLogin() {
  if (!validPhone(phone.value)) {
    error.value = '请输入正确的手机号';
    return;
  }
  if (mode.value === 'password') {
    if (password.value.length < 6) {
      error.value = '密码至少 6 位';
      return;
    }
    void run(async () => {
      await api.loginWithPassword(phone.value, password.value);
      router.push({ name: 'orders' });
    });
    return;
  }
  if (!/^\d{6}$/.test(otp.value)) {
    error.value = '请输入 6 位验证码';
    return;
  }
  void run(async () => {
    await api.loginWithOtp(phone.value, otp.value);
    router.push({ name: 'orders' });
  });
}

/** 微信登录：微信内跳官方授权，普通浏览器用模拟 code 走同一后端链路。 */
function onWechatLogin() {
  const inWechat = /MicroMessenger/i.test(navigator.userAgent);
  if (inWechat && WX_APPID) {
    const redirect = window.location.href.split('#')[0];
    window.location.href =
      'https://open.weixin.qq.com/connect/oauth2/authorize' +
      `?appid=${encodeURIComponent(WX_APPID)}` +
      `&redirect_uri=${encodeURIComponent(redirect)}` +
      '&response_type=code&scope=snsapi_userinfo&state=h5#wechat_redirect';
    return;
  }
  void runWechatLogin(`h5-mock-${Date.now()}`);
}

async function runWechatLogin(code: string) {
  await run(async () => {
    const result = await api.loginWithWechat(code);
    if (result.needsBinding && result.bindingToken) {
      bindingToken.value = result.bindingToken;
      bindingVisible.value = true;
      return;
    }
    router.push({ name: 'orders' });
  });
}

function onBindPhone() {
  if (!validPhone(phone.value)) {
    error.value = '请输入正确的手机号';
    return;
  }
  if (!/^\d{6}$/.test(otp.value)) {
    error.value = '请输入 6 位验证码';
    return;
  }
  void run(async () => {
    await api.bindPhone(bindingToken.value, phone.value, otp.value);
    bindingVisible.value = false;
    router.push({ name: 'orders' });
  });
}

function closeBinding() {
  bindingVisible.value = false;
  error.value = '';
}
</script>

<template>
  <div class="page">
    <div class="card login-card">
      <div class="login-head">
        <h2>子女端登录</h2>
        <p class="muted">代父母下单、查看订单进度、确认完成或发起异议。</p>
      </div>

      <div class="field">
        <input v-model="phone" type="tel" maxlength="11" placeholder="请输入手机号" />
      </div>

      <div class="field">
        <input
          v-if="mode === 'password'"
          v-model="password"
          type="password"
          maxlength="64"
          placeholder="请输入密码"
        />
        <div v-else class="code-row">
          <input
            v-model="otp"
            class="code-input"
            type="tel"
            maxlength="6"
            placeholder="请输入验证码"
          />
          <button class="btn secondary code-btn" :disabled="!canSendCode" @click="onSendCode">
            {{ countdown > 0 ? `${countdown}s` : '获取验证码' }}
          </button>
        </div>
      </div>

      <div class="links">
        <span class="link" @click="toggleMode">
          {{ mode === 'password' ? '验证码登录' : '密码登录' }}
        </span>
        <span class="link" @click="goRegister">立即注册</span>
      </div>

      <button class="btn" :disabled="loading" @click="onLogin">
        {{ loading ? '登录中…' : '登录' }}
      </button>

      <p v-if="error && !bindingVisible" class="error">{{ error }}</p>

      <div class="divider">其他登录方式</div>
      <button class="btn wechat-btn" :disabled="loading" @click="onWechatLogin">
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path
            fill="currentColor"
            d="M9.2 4C5.2 4 2 6.7 2 10c0 1.9 1 3.6 2.7 4.7l-.7 2.1 2.4-1.2c.7.2 1.5.4 2.3.4h.5a5.9 5.9 0 0 1-.2-1.6c0-3.3 3.2-6 7.1-6h.4C16 5.7 12.9 4 9.2 4Zm-2.4 3.1a.9.9 0 1 1 0 1.8.9.9 0 0 1 0-1.8Zm4.8 0a.9.9 0 1 1 0 1.8.9.9 0 0 1 0-1.8Z"
          />
          <path
            fill="currentColor"
            d="M22 14.3c0-2.7-2.7-4.9-6-4.9s-6 2.2-6 4.9 2.7 4.9 6 4.9c.7 0 1.4-.1 2-.3l1.9 1-.5-1.7c1.6-.9 2.6-2.3 2.6-3.9Zm-8-1.4a.8.8 0 1 1 0 1.6.8.8 0 0 1 0-1.6Zm4 0a.8.8 0 1 1 0 1.6.8.8 0 0 1 0-1.6Z"
          />
        </svg>
        微信登录
      </button>
    </div>

    <div v-if="bindingVisible" class="modal">
      <div class="modal-card">
        <h3>绑定手机号</h3>
        <p class="muted">微信账号首次登录需绑定手机号完成注册。</p>

        <div class="field">
          <input v-model="phone" type="tel" maxlength="11" placeholder="请输入手机号" />
        </div>
        <div class="field">
          <div class="code-row">
            <input
              v-model="otp"
              class="code-input"
              type="tel"
              maxlength="6"
              placeholder="请输入验证码"
            />
            <button class="btn secondary code-btn" :disabled="!canSendCode" @click="onSendCode">
              {{ countdown > 0 ? `${countdown}s` : '获取验证码' }}
            </button>
          </div>
        </div>

        <p v-if="error" class="error">{{ error }}</p>

        <div class="modal-actions">
          <button class="btn secondary" :disabled="loading" @click="closeBinding">取消</button>
          <button class="btn" :disabled="loading" @click="onBindPhone">
            {{ loading ? '绑定中…' : '绑定并登录' }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.login-card {
  margin-top: 24px;
}
.login-head h2 {
  margin: 0 0 6px;
  font-size: 20px;
}
.login-head {
  margin-bottom: 18px;
}
.code-row {
  display: flex;
  gap: 10px;
}
.code-row .code-input {
  flex: 3;
  width: auto;
  min-width: 0;
}
.code-row .code-btn {
  flex: 1;
  padding: 11px 0;
  font-size: 14px;
  font-weight: 500;
  border-radius: 10px;
  white-space: nowrap;
}
.links {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin: -2px 0 16px;
}
.link {
  font-size: 13px;
  color: var(--primary);
  cursor: pointer;
}
.divider {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 20px 0 14px;
  color: var(--muted);
  font-size: 12px;
}
.divider::before,
.divider::after {
  content: '';
  flex: 1;
  height: 1px;
  background: var(--border);
}
.wechat-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  background: #07c160;
}
.wechat-btn svg {
  width: 20px;
  height: 20px;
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
.modal-actions {
  display: flex;
  gap: 12px;
  margin-top: 8px;
}
.modal-actions .btn {
  flex: 1;
}
</style>
