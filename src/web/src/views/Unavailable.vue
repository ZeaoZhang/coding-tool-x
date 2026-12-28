<template>
  <n-result status="warning" title="这个平台的页面暂时不可用" :description="reason">
    <template #footer>
      <n-space justify="center">
        <n-button @click="router.push({ name: 'workbench' })">返回工作台</n-button>
        <n-button v-if="store.error" :loading="store.loading" @click="retry">重新加载平台</n-button>
      </n-space>
    </template>
  </n-result>
</template>

<script setup>
import { computed } from 'vue'
import { NButton, NResult, NSpace } from 'naive-ui'
import { useRoute, useRouter } from 'vue-router'
import { usePlatformStore } from '../stores/platforms'

const store = usePlatformStore()
const route = useRoute()
const router = useRouter()
const reason = computed(() => {
  if (store.error) return '无法读取平台目录，请检查服务状态。'
  const platform = store.get(route.params.platform)
  return platform?.enabled ? `${platform.label} 不支持此操作。` : '该平台未注册或已禁用。'
})
async function retry() {
  await store.load({ force: true })
  const from = route.query.from
  if (!store.error && typeof from === 'string' && from.startsWith('/cli/')) router.replace(from)
}
</script>
