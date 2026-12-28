<template>
  <n-modal v-model:show="show" preset="card" :title="project ? '搜索当前项目' : '搜索当前平台'"
    style="width: min(980px, 96vw)" :auto-focus="false" :content-style="{ padding: '0 16px 16px' }">
    <Workbench v-if="show" sessions-only :initial-platform="platform" :initial-project="project" :initial-query="query" />
  </n-modal>
</template>

<script setup>
import { ref, onMounted, onUnmounted, watch } from 'vue'
import { NModal } from 'naive-ui'
import Workbench from '../../views/Workbench.vue'

const props = defineProps({ platform: String, project: Object, query: String })
const show = ref(false)
function open() { show.value = true }
function shortcut(event) {
  if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey || !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'k') return
  if (event.target.closest?.('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]')) return
  event.preventDefault()
  if (show.value) window.dispatchEvent(new Event('ctx:focus-search'))
  else open()
}
watch(() => [props.platform, props.project?.name], () => { show.value = false })
onMounted(() => document.addEventListener('keydown', shortcut))
onUnmounted(() => document.removeEventListener('keydown', shortcut))
defineExpose({ open })
</script>
