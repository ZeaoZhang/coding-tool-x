<template>
  <section aria-labelledby="logs-heading">
    <div class="table-toolbar">
      <h2 id="logs-heading">实时日志</h2>
      <span>{{ entries.length }} 条</span>
      <select v-model="source" aria-label="日志平台">
        <option value="">全部监控平台</option>
        <option v-for="p in platforms" :key="p.key" :value="p.key">{{ p.label }}</option>
      </select>
      <label><input v-model="errorsOnly" aria-label="仅看异常" type="checkbox" />仅看异常</label>
    </div>
    <div class="table-scroll" tabindex="0" aria-label="请求日志明细">
      <table aria-label="实时日志">
        <thead><tr>
          <th scope="col">时间</th><th scope="col">平台</th><th scope="col">状态</th>
          <th scope="col">渠道</th><th scope="col">模型</th>
          <th scope="col" class="number">输入</th><th scope="col" class="number">输出</th>
          <th scope="col" class="number">总 Tokens</th><th scope="col" class="number">费用 / USD</th>
        </tr></thead>
        <tbody>
          <tr v-if="!entries.length"><td colspan="9" class="empty">
            {{ errorsOnly ? '暂无异常日志' : '暂无请求日志' }}
          </td></tr>
          <tr v-for="{ log, platform, failed } in entries" :key="`${platform.key}:${log.id}`">
            <td>{{ log.time || clock.format(log.timestamp) }}</td>
            <td>{{ platform.label }}</td>
            <td><span :class="{ failure: failed }">{{ failed ? '失败' : '成功' }} {{ log.statusCode || '' }}</span></td>
            <td class="description">{{ log.channel === 'Unknown' ? '—' : log.channel }}</td>
            <td class="description">
              <template v-if="log.originalModel && log.originalModel !== log.model">{{ log.originalModel }} → </template>
              {{ log.model || '—' }}
            </td>
            <td class="number">{{ log.usageMissing ? '—' : count(log.tokens?.input) }}</td>
            <td class="number">{{ log.usageMissing ? '—' : count(log.tokens?.output) }}</td>
            <td class="number">{{ log.usageMissing ? '—' : count(log.tokens?.total) }}</td>
            <td class="number">{{ log.usageMissing ? '—' : cost(log.cost) }}</td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>

<script setup>
import { computed, ref, watch } from 'vue'
import { useGlobalState } from '../../composables/useGlobalState'
import { count, cost } from './monitorFormat'

const props = defineProps({ platforms: { type: Array, required: true } })
const { logsBySource, logLimit } = useGlobalState()
const source = ref('')
const errorsOnly = ref(false)
const clock = new Intl.DateTimeFormat('zh-CN', { timeStyle: 'medium', hour12: false })

watch(() => props.platforms, platforms => {
  if (!platforms.some(p => p.key === source.value)) source.value = ''
})

const entries = computed(() => {
  const result = []
  for (const platform of props.platforms) {
    if (source.value && source.value !== platform.key) continue
    for (const log of logsBySource.value[platform.key] || []) {
      if (log.type === 'action' || log.action) continue
      const failed = log.status === 'error' || log.statusCode >= 400 || Boolean(log.error)
      if (errorsOnly.value && !failed) continue
      result.push({ platform, log, failed })
    }
  }
  result.sort((a, b) => b.log.timestamp - a.log.timestamp)
  return result.slice(0, logLimit.value)
})
</script>

<style scoped src="./monitor.css"></style>
<style scoped>
.table-scroll { max-height: 65vh; }
select {
  margin-left: auto;
  max-width: 100%;
  padding: 5px 10px;
  border-radius: 6px;
  border: 1px solid var(--border-primary);
  background: var(--bg-primary);
  color: var(--text-primary);
  font: inherit;
}
label { display: inline-flex; align-items: center; gap: 6px; min-height: 32px; cursor: pointer; }
input { accent-color: var(--primary-color); margin: 0; }
.failure { color: #be3c34; font-weight: 600; }
[data-theme="dark"] .failure { color: #ff988e; }
.description { min-width: 8em; max-width: 20em; white-space: normal; overflow-wrap: anywhere; }
.empty { text-align: center; color: var(--text-secondary); padding-block: 36px; }
@container (max-width: 660px) {
  .table-toolbar { gap: 8px; }
  select { padding-inline: 5px; }
  .table-toolbar > span { display: none; }
}
</style>
