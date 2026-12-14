<script setup lang="ts">
import { computed, onUnmounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { api } from '../api';

/**
 * 注册页：手机号 + 密码 + 短信验证码。
 * 后端复用「验证码登录/注册」接口：手机号不存在时按角色自动建号并写入密码哈希。
 */

const router = useRouter();

const phone = ref('');
const password = ref('');
const otp = ref('');
const showPassword = ref(false);
const countdown = ref(0);
const loading = ref(false);
const error = ref('');
const toast = ref('');

let timer: number | undefined;
let toastTimer: number | undefined;

const canSendCode = computed(() => countdown.value === 0);

onUnmounted(() => {
  if (timer) window.clearInterval(timer);
  if (toastTimer) window.clearTimeout(toastTimer);
});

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

async function onRegister() {
  if (!validPhone(phone.value)) {
    error.value = '请输入正确的手机号';
    return;
  }
  if (password.value.length < 6) {
    error.value = '密码至少 6 位';
    return;
  }
  if (!/^\d{6}$/.test(otp.value)) {
    error.value = '请输入 6 位验证码';
    return;
  }
  if (loading.value) return;

  loading.value = true;
  error.value = '';
  try {
    await api.loginWithOtp(phone.value, otp.value, password.value);
    api.logout();
    toast.value = '注册成功，请使用密码登录';
    toastTimer = window.setTimeout(() => {
      router.replace({ name: 'login' });
    }, 1200);
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    loading.value = false;
  }
}

function goLogin() {
  router.replace({ name: 'login' });
}
</script>

<template>
  <div class="page">
    <div class="card register-card">
      <div class="register-head">
        <h2>注册账号</h2>
        <p class="muted">使用手机号注册，注册后可用密码或验证码登录。</p>
      </div>

      <div class="field">
        <input v-model="phone" type="tel" maxlength="11" placeholder="请输入手机号" />
      </div>

      <div class="field">
        <div class="password-row">
          <input
            v-model="password"
            :type="showPassword ? 'text' : 'password'"
            maxlength="64"
            placeholder="请设置密码（至少 6 位）"
          />
          <span class="eye" @click="showPassword = !showPassword">
            {{ showPassword ? '隐藏' : '显示' }}
          </span>
        </div>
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

      <button class="btn" :disabled="loading" @click="onRegister">
        {{ loading ? '注册中…' : '完成注册' }}
      </button>

      <p v-if="error" class="error">{{ error }}</p>

      <div class="back">
        <span class="link" @click="goLogin">已有账号？返回登录</span>
      </div>
    </div>

    <div v-if="toast" class="toast">{{ toast }}</div>
  </div>
</template>

<style scoped>
.register-card {
  margin-top: 24px;
}
.register-head {
  margin-bottom: 18px;
}
.register-head h2 {
  margin: 0 0 6px;
  font-size: 20px;
}
.password-row {
  position: relative;
}
.password-row input {
  padding-right: 56px;
}
.eye {
  position: absolute;
  top: 50%;
  right: 12px;
  transform: translateY(-50%);
  font-size: 13px;
  color: var(--primary);
  cursor: pointer;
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
.back {
  margin-top: 14px;
  text-align: center;
}
.link {
  font-size: 13px;
  color: var(--primary);
  cursor: pointer;
}
.toast {
  position: fixed;
  left: 50%;
  top: 70px;
  transform: translateX(-50%);
  z-index: 50;
  max-width: 80%;
  padding: 10px 16px;
  border-radius: 10px;
  background: rgba(31, 39, 51, 0.92);
  color: #fff;
  font-size: 14px;
  text-align: center;
}
</style>
