<template>
  <div class="plugin-manager">
    <PluginsPanel hide-back />
  </div>
</template>

<script setup>
import PluginsPanel from '../components/PluginsPanel.vue'
</script>

<style scoped>
.plugin-manager {
  box-sizing: border-box;
  height: 100%;
  overflow: auto;
  padding: clamp(14px, 3vw, 36px);
  background: var(--bg-primary);
}
</style>
