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
    await api.login(code.value || 'provider-demo', userId.value || undefined);
    router.push({ name: 'hall' });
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
      <h2 style="margin-top:0">接单人登录</h2>
      <p class="muted">接收附近订单、履约并上传完成证据。</p>
      <div class="field">
        <label>登录 code（Mock 可留空）</label>
        <input v-model="code" placeholder="demo-code" />
      </div>
      <div class="field">
        <label>接单人 ID（可选）</label>
        <input v-model="userId" placeholder="留空由后端生成" />
      </div>
      <button class="btn" :disabled="loading" @click="onLogin">
        {{ loading ? '登录中…' : '登录' }}
      </button>
      <p v-if="error" class="error">{{ error }}</p>
    </div>
  </div>
</template>
