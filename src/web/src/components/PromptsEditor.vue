<template>
  <form aria-labelledby="editor-title" novalidate @submit.prevent="save" @keydown.esc.stop.prevent="cancel">
    <h2 id="editor-title" ref="title" tabindex="-1">{{ editingPreset ? '编辑预设' : '新建预设' }}</h2>
    <div class="fields">
      <div>
        <label for="prompt-id">预设 ID（必填）</label>
        <input id="prompt-id" ref="idField" v-model="form.id" required
          :aria-invalid="!!idError" :aria-describedby="idError ? 'id-error' : undefined" placeholder="my-preset" />
        <p v-if="idError" id="id-error" role="alert">{{ idError }}</p>
      </div>
      <div>
        <label for="prompt-name">名称（必填）</label>
        <input id="prompt-name" ref="nameField" v-model="form.name" required
          :aria-invalid="!!nameError" :aria-describedby="nameError ? 'name-error' : undefined" />
        <p v-if="nameError" id="name-error" role="alert">{{ nameError }}</p>
      </div>
    </div>
    <div>
      <label for="prompt-description">描述</label>
      <input id="prompt-description" v-model="form.description" placeholder="简短描述这个预设的用途" />
    </div>
    <fieldset>
      <legend>生效范围</legend>
      <div class="platforms">
        <label v-for="platform in platforms" :key="platform.key">
          <input v-model="form.apps[platform.key]" type="checkbox" />
          {{ platform.promptLabel || platform.label || platform.title || platform.key }}
        </label>
        <span v-if="!platforms.length">当前没有可用的 Prompt 平台</span>
      </div>
    </fieldset>
    <div>
      <label for="prompt-content">提示词内容（Markdown）</label>
      <textarea id="prompt-content" v-model="form.content" rows="14" placeholder="# 系统提示词" />
      <details @toggle="preview = $event.target.open">
        <summary>预览 Markdown</summary>
        <div v-if="preview" class="preview" v-html="renderedContent" />
      </details>
    </div>
    <p v-if="saveError" role="alert">{{ saveError }}</p>
    <footer>
      <n-button attr-type="button" :disabled="saving" @click="cancel">取消</n-button>
      <n-button attr-type="submit" type="primary" :loading="saving">{{ editingPreset ? '保存' : '创建' }}</n-button>
    </footer>
  </form>
</template>

<script setup>
import { computed, onMounted, reactive, ref } from 'vue'
import { NButton } from 'naive-ui'
import MarkdownIt from 'markdown-it'
import { savePreset } from '../api/prompts'
import message from '../utils/message'

const props = defineProps({
  editingPreset: Object,
  existingIds: { type: Array, default: () => [] },
  platforms: { type: Array, required: true }
})
const emit = defineEmits(['cancel', 'saved'])
const title = ref(null)
const idField = ref(null)
const nameField = ref(null)
const idError = ref('')
const nameError = ref('')
const saveError = ref('')
const saving = ref(false)
const preview = ref(false)
const markdown = new MarkdownIt({ html: false })
const renderedContent = computed(() => markdown.render(form.content))
const preset = props.editingPreset
const form = reactive({
  id: preset?.id || '',
  name: preset?.name || '',
  description: preset?.description || '',
  content: preset?.content || '',
  apps: preset?.apps ? { ...preset.apps } : Object.fromEntries(props.platforms.map(({ key }) => [key, true]))
})

onMounted(() => title.value.focus())

function cancel(event) {
  if (!saving.value && !event.isComposing) emit('cancel')
}

function validateId() {
  if (!form.id.trim()) return '预设 ID 不能为空'
  if (!/^[a-zA-Z0-9_-]+$/.test(form.id)) return 'ID 只能包含字母、数字、下划线和连字符'
  if (form.id !== preset?.id && props.existingIds.includes(form.id)) return '该 ID 已被使用'
  return ''
}

async function save() {
  if (saving.value) return
  saveError.value = ''
  idError.value = validateId()
  nameError.value = form.name.trim() ? '' : '预设名称不能为空'
  if (idError.value) return idField.value.focus()
  if (nameError.value) return nameField.value.focus()

  saving.value = true
  try {
    const result = await savePreset({
      id: form.id,
      name: form.name.trim(),
      description: form.description.trim(),
      content: form.content,
      apps: preset ? { ...form.apps } : Object.fromEntries(props.platforms.map(({ key }) => [key, form.apps[key] === true]))
    })
    if (!result.success) throw new Error(result.message || result.error || '请重试')
    message.success(preset ? '保存成功' : '创建成功')
    emit('saved')
  } catch (err) {
    saveError.value = `保存失败: ${err.message}`
  } finally {
    saving.value = false
  }
}
</script>

<style scoped>
form { display: grid; grid-template-columns: minmax(0, 1fr); gap: 18px; }
h2 { font-size: 17px; margin: 0; }
.fields { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 280px), 1fr)); gap: 16px; }
label, legend, summary { font-size: 14px; color: var(--text-secondary); }
input:not([type=checkbox]), textarea {
  display: block;
  box-sizing: border-box;
  width: 100%;
  padding: 9px 12px;
  margin-top: 6px;
  font: inherit;
  color: inherit;
  background: var(--bg-secondary);
  border: 1px solid var(--border-primary);
  border-radius: 6px;
}
textarea { resize: vertical; font-family: 'SF Mono', Monaco, monospace; line-height: 1.6; }
:focus-visible { outline: 2px solid currentColor; outline-offset: 3px; }
fieldset, legend { padding: 0; border: 0; margin: 0; min-width: 0; }
.platforms, footer { display: flex; flex-wrap: wrap; gap: 12px; }
.platforms label { display: flex; align-items: center; gap: 6px; min-height: 36px; cursor: pointer; }
summary { cursor: pointer; padding: 10px 0; }
.preview { overflow: auto; background: var(--bg-secondary); padding: 12px; }
.preview :deep(img) { max-width: 100%; }
[role=alert] { margin: 6px 0 0; color: var(--color-error, #d03050); }
footer { justify-content: flex-end; }
</style>
