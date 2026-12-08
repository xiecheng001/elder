<script setup lang="ts">
import { useRouter, useRoute } from 'vue-router';
import { api } from './api';

const router = useRouter();
const route = useRoute();

function logout() {
  api.logout();
  router.push({ name: 'login' });
}

function goBack() {
  if (window.history.length > 1) router.back();
  else router.push({ name: 'orders' });
}

const showBack = () => route.name !== 'orders' && route.name !== 'login';
</script>

<template>
  <div class="app-shell">
    <div class="topbar">
      <button v-if="showBack()" @click="goBack">返回</button>
      <h1>一键呼叫 · 子女端</h1>
      <button v-if="api.isLoggedIn()" @click="logout">退出</button>
    </div>
    <router-view />
  </div>
</template>
