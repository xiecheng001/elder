<script setup lang="ts">
import { ref } from 'vue';
import { useRouter } from 'vue-router';
import { ElMessage } from 'element-plus';
import { api } from '../api';

const router = useRouter();
const phone = ref('');
const password = ref('');
const loading = ref(false);

async function onLogin() {
  if (!/^1[3-9]\d{9}$/.test(phone.value)) {
    ElMessage.error('请输入正确的手机号');
    return;
  }
  if (password.value.length < 6) {
    ElMessage.error('密码至少 6 位');
    return;
  }
  loading.value = true;
  try {
    await api.loginWithPassword(phone.value, password.value);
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
      <el-input v-model="phone" placeholder="手机号" maxlength="11" style="margin-bottom:12px" />
      <el-input
        v-model="password"
        type="password"
        placeholder="密码"
        show-password
        style="margin-bottom:18px"
        @keyup.enter="onLogin"
      />
      <el-button type="primary" :loading="loading" style="width:100%" @click="onLogin">登录</el-button>
    </div>
  </div>
</template>
