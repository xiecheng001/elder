<script setup lang="ts">
import { computed } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from './api';

const route = useRoute();
const router = useRouter();

/** 侧边菜单与顶部标题保持一致，避免新增页面后标题错位。 */
const TITLES: Record<string, string> = {
  dashboard: '数据总览',
  orders: '全量订单',
  abnormal: '异常预警',
  dispatch: '人工派单',
  'asr-review': '语音复核',
};

const title = computed(() => TITLES[String(route.name)] ?? '运营后台');

function logout() {
  api.logout();
  router.push({ name: 'login' });
}
const isLogin = () => route.name === 'login';
</script>

<template>
  <router-view v-if="isLogin()" />
  <div v-else class="layout">
    <aside class="sidebar">
      <div class="brand">一键呼叫 · 运营后台</div>
      <router-link to="/dashboard">数据总览</router-link>
      <router-link to="/orders">全量订单</router-link>
      <router-link to="/abnormal">异常预警</router-link>
      <router-link to="/dispatch">人工派单</router-link>
      <router-link to="/asr-review">语音复核</router-link>
      <div class="spacer" />
      <div class="logout" @click="logout">退出登录</div>
    </aside>
    <div class="main">
      <div class="header">{{ title }}</div>
      <div class="content">
        <router-view />
      </div>
    </div>
  </div>
</template>
