<template>
  <main class="restore" aria-labelledby="restore-title">
    <header>
      <h1 id="restore-title">恢复中心</h1>
      <n-button :disabled="!!busy" @click="refresh()">刷新</n-button>
    </header>
    <p v-if="!canWrite && loaded" class="notice">远程只读 · 可查看差异，请在本机执行恢复。</p>
    <p v-if="error" role="alert" class="notice warn">{{ error }}</p>
    <p v-if="message" role="status" class="notice">{{ message }}</p>
    <p v-if="busy" role="status">{{ busy }}</p>
    <p v-else-if="!records.length && loaded" class="empty">暂无恢复记录</p>
    <ol aria-label="变更记录" :aria-busy="!!busy">
      <li v-for="record in records" :key="record.id">
        <div class="summary">
          <div class="time">
            <time v-if="record.createdAt" :datetime="record.createdAt">{{ new Date(record.createdAt).toLocaleString('zh-CN', { hour12: false }) }}</time>
            <small>{{ sources[record.source] || '入口未知' }}</small>
          </div>
          <div class="operation">
            <strong>{{ operations[record.operation] || '记录不可读' }}</strong>
            <span>{{ record.platforms.join(' · ') || 'CTX' }}</span>
            <code>{{ record.id }}</code>
          </div>
          <div>
            <strong :class="{ warn: ['manual', 'incomplete', 'failed'].includes(record.status) }">{{ states[record.status] || '状态未知' }}</strong>
            <small :class="{ warn: !record.backupAvailable }">{{ record.backupAvailable ? '备份可用' : '备份不可用，请人工检查' }}</small>
          </div>
          <n-button v-if="record.backupAvailable && ['succeeded', 'incomplete'].includes(record.status)"
            :disabled="!!busy" :aria-expanded="preview?.id === record.id" @click="inspect(record)">
            {{ preview?.id === record.id ? '收起' : '预览' }}
          </n-button>
        </div>
        <section v-if="preview?.id === record.id" aria-label="恢复预览">
          <strong>恢复预览 · 用户配置</strong>
          <p>{{ preview.rollback }}</p>
          <div v-for="item in preview.changes" :key="item.path" class="change">
            <strong :class="{ warn: item.action === 'conflict' }">{{ actions[item.action] }}</strong>
            <div><code>{{ item.path }}</code><code>{{ item.diff }}</code><span v-if="item.reason">{{ item.reason }}</span></div>
          </div>
          <p v-if="preview.reason" role="alert" class="warn">{{ preview.reason }}</p>
          <footer>
            <small>计划指纹 <code>{{ preview.fingerprint }}</code></small>
            <n-button v-if="preview.canApply && canWrite" type="primary" :disabled="!!busy" @click="apply">确认恢复</n-button>
          </footer>
        </section>
      </li>
    </ol>
  </main>
</template>

<script setup>
import { onMounted, ref } from 'vue'
import { NButton } from 'naive-ui'
import { client } from '../api/client'

defineOptions({ name: 'restore' })
const operations = { notification: '通知设置', config: '原生配置', proxy: '代理配置', channel: '渠道配置', backup: '原生备份', 'legacy-restore': '原生备份还原', reset: 'Claude 重置' }
const states = { succeeded: '已写入', restored: '已恢复', failed: '写入失败', rolled_back: '失败 · 已撤回', manual: '需人工恢复', incomplete: '操作未完成' }
const actions = { create: '重建', modify: '还原', delete: '删除', conflict: '冲突', skip: '跳过' }
const sources = { web: '网页设置', driver: '平台驱动', cli: '命令行', legacy: '兼容入口' }
const records = ref([])
const preview = ref(null)
const canWrite = ref(false)
const loaded = ref(false)
const busy = ref('')
const error = ref('')
const message = ref('')

async function run(label, task) {
  if (busy.value) return
  busy.value = label
  error.value = message.value = ''
  try {
    await task()
  } catch (err) {
    preview.value = null
    error.value = err.data?.error || err.message || '操作失败，请刷新后重试。'
  } finally {
    busy.value = ''
  }
}

async function load() {
  preview.value = null
  const { data } = await client.get('/restore')
  records.value = data.records
  canWrite.value = data.canWrite === true
  loaded.value = true
}
function refresh() {
  return run('正在读取恢复记录…', load)
}
function inspect(record) {
  if (record.id === preview.value?.id) {
    preview.value = null
    return
  }
  return run('正在校验文件与备份…', async () => {
    preview.value = null
    const { data } = await client.get(`/restore/${record.id}/preview`)
    preview.value = data
  })
}
function apply() {
  const plan = preview.value
  if (!plan?.canApply || !canWrite.value) return
  return run('正在恢复并校验文件…', async () => {
    const { data } = await client.post(`/restore/${plan.id}/apply`, { fingerprint: plan.fingerprint })
    if (data.status !== 'restored') throw new Error('恢复未完成，请刷新并检查记录。')
    message.value = '文件已恢复。请重新打开相关 CLI，检查运行状态。'
    await load()
  })
}
onMounted(refresh)
</script>

<style scoped>
.restore { padding: clamp(14px, 3vw, 36px); max-width: 1140px; margin: auto; color: var(--text-primary); overflow-wrap: anywhere; }
header, footer { display: flex; align-items: center; justify-content: space-between; gap: 16px; }
h1 { font-size: 22px; margin: 0; }
p, small, code { color: var(--text-secondary); }
p { margin: 5px 0 12px; }
small, code { display: block; margin-top: 4px; font-size: 12px; }
code, time { font-family: 'SF Mono', Consolas, monospace; font-variant-numeric: tabular-nums; }
.notice, .empty, section { padding: 16px; background: var(--bg-secondary); }
.empty { text-align: center; padding-block: 56px; }
.warn { color: #ad420e; }
[data-theme="dark"] .warn { color: #ffb78a; }
ol { list-style: none; padding: 0; border-radius: 8px; background: var(--bg-elevated); }
li + li, footer { border-top: 1px solid var(--border-primary); }
.summary { display: grid; grid-template-columns: 1fr 2fr 1fr 72px; align-items: center; gap: 16px; padding: 18px; }
.operation span { margin-left: 10px; }
section { border-left: 3px solid currentColor; padding-inline: 24px; }
.change { display: grid; grid-template-columns: 3em 1fr; align-items: baseline; padding-block: 8px; }
footer { margin-top: 12px; padding-top: 12px; }
button:focus-visible { outline: 2px solid currentColor; outline-offset: 3px; }
@media (max-width: 760px) {
  .summary { grid-template-columns: 1fr auto; padding: 14px; gap: 10px; }
  .operation, .time { grid-column: span 2; }
  .time { display: flex; gap: 10px; align-items: baseline; }
  section { padding-inline: 12px; }
  footer { flex-wrap: wrap; }
  button { min-height: 44px; }
}
</style>
