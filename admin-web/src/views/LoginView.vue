<script setup lang="ts">
import { ref } from 'vue';
import { useRouter } from 'vue-router';
import { ElMessage } from 'element-plus';
import { api } from '../api';

const router = useRouter();
const code = ref('');
const userId = ref('');
const loading = ref(false);

async function onLogin() {
  loading.value = true;
  try {
    await api.login(code.value || 'ops-demo', userId.value || undefined);
    ElMessage.success('登录成功');
    router.push({ name: 'dashboard' });
  } catch (e) {
    ElMessage.error((e as Error).message);
  } finally {
    loading.value = false;
  }
}
</script>

<template>
  <div class="login-page">
    <div class="login-card">
      <h2 style="margin-top:0;color:#1f2733">运营后台登录</h2>
      <p style="color:#8a94a6;font-size:13px">OPS 角色，可查看各端全部订单信息并处理异议。</p>
      <el-input v-model="code" placeholder="登录 code（Mock 可留空）" style="margin-bottom:12px" />
      <el-input v-model="userId" placeholder="运营账号 ID（可选）" style="margin-bottom:18px" />
      <el-button type="primary" :loading="loading" style="width:100%" @click="onLogin">登录</el-button>
    </div>
  </div>
</template>
