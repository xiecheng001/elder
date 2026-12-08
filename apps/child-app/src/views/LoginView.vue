<script setup lang="ts">
import { ref } from 'vue';
import { useRouter } from 'vue-router';
import { api } from '../api';

const router = useRouter();
const code = ref('');
const userId = ref('');
const loading = ref(false);
const error = ref('');

async function onLogin() {
  error.value = '';
  loading.value = true;
  try {
    // Mock 登录：code 可随意，userId 可选（指定则复用该身份）
    await api.login(code.value || 'child-demo', userId.value || undefined);
    router.push({ name: 'orders' });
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
      <h2 style="margin-top:0">子女端登录</h2>
      <p class="muted">代父母下单、查看订单进度、确认完成或发起异议。</p>
      <div class="field">
        <label>微信登录 code（Mock 可留空）</label>
        <input v-model="code" placeholder="demo-code" />
      </div>
      <div class="field">
        <label>用户 ID（可选，指定后复用身份）</label>
        <input v-model="userId" placeholder="留空则由后端生成" />
      </div>
      <button class="btn" :disabled="loading" @click="onLogin">
        {{ loading ? '登录中…' : '微信登录' }}
      </button>
      <p v-if="error" class="error">{{ error }}</p>
    </div>
  </div>
</template>
