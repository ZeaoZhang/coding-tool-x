<template>
  <li class="plugin-row" @click="$emit('click', plugin)">
    <div class="plugin-row-main">
      <div class="plugin-row-heading">
        <button
          type="button"
          class="plugin-row-name"
          aria-haspopup="dialog"
          @click.stop="$emit('click', plugin)"
        >{{ plugin.name }}</button>
        <div class="plugin-row-tags">
          <n-tag v-if="plugin.installed" type="success" size="tiny" :bordered="false">已安装</n-tag>
          <n-tag v-if="readonly" type="default" size="tiny" :bordered="false">只读</n-tag>
          <n-tag v-if="plugin.scope" type="info" size="tiny" :bordered="false">
            {{ plugin.scope === 'project' ? '项目' : '全局' }}
          </n-tag>
          <n-tag v-if="plugin.profile" size="tiny" :bordered="false">{{ plugin.profile }}</n-tag>
          <n-tag v-if="plugin.pluginKind === 'extension'" type="default" size="tiny" :bordered="false">扩展</n-tag>
          <n-tag v-if="plugin.pluginKind === 'skill-bundle'" type="warning" size="tiny" :bordered="false">技能包插件</n-tag>
          <n-tag v-if="plugin.repoProvider === 'gitlab'" type="info" size="tiny" :bordered="false">GitLab</n-tag>
          <n-tag v-else-if="plugin.repoProvider === 'local'" type="info" size="tiny" :bordered="false">本地</n-tag>
          <n-tag v-else-if="plugin.repoOwner" type="info" size="tiny" :bordered="false">{{ plugin.repoOwner }}</n-tag>
        </div>
      </div>
      <p v-if="plugin.description" class="plugin-row-description">{{ plugin.description }}</p>
      <div v-if="plugin.directory || plugin.readmeUrl" class="plugin-row-meta">
        <span v-if="plugin.directory" class="plugin-row-path">{{ plugin.directory }}</span>
        <a
          v-if="plugin.readmeUrl"
          :href="plugin.readmeUrl"
          :aria-label="`${plugin.name} · ${getRepoLinkLabel(plugin)}`"
          target="_blank"
          rel="noopener noreferrer"
          @click.stop
        >{{ getRepoLinkLabel(plugin) }}</a>
      </div>
    </div>
    <div v-if="!readonly && (plugin.toggleable || (plugin.installed ? canUninstall : canInstall))" class="plugin-row-actions" @click.stop>
      <n-button v-if="plugin.toggleable" size="small" :loading="toggling" @click="$emit('toggle', plugin)">
        {{ plugin.enabled ? '停用' : '启用' }}
      </n-button>
      <n-button
        v-else
        size="small"
        :tertiary="plugin.installed"
        :type="plugin.installed ? 'error' : 'primary'"
        :loading="plugin.installed ? uninstalling : installing"
        :disabled="!plugin.installed && !hasInstallSource(plugin)"
        :aria-label="`${plugin.installed ? '卸载' : '安装'} ${plugin.name}`"
        @click="$emit(plugin.installed ? 'uninstall' : 'install', plugin)"
      >{{ plugin.installed ? '卸载' : '安装' }}</n-button>
    </div>
  </li>
</template>

<script setup>
import { NTag, NButton } from 'naive-ui'

defineProps({
  plugin: { type: Object, required: true },
  readonly: { type: Boolean, default: false },
  canInstall: { type: Boolean, default: true },
  canUninstall: { type: Boolean, default: true },
  installing: { type: Boolean, default: false },
  uninstalling: { type: Boolean, default: false },
  toggling: { type: Boolean, default: false }
})

defineEmits(['click', 'install', 'uninstall', 'toggle'])

function hasInstallSource(plugin) {
  return !!(plugin?.installSource || plugin?.repoOwner || plugin?.repoProjectPath || plugin?.repoLocalPath)
}

function getRepoLinkLabel(plugin) {
  if (plugin?.repoProvider === 'gitlab') return 'GitLab'
  if (plugin?.repoProvider === 'local') return '本地'
  return 'GitHub'
}
</script>

<style scoped>
.plugin-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: start;
  gap: 8px 16px;
  min-width: 0;
  padding: 13px 8px;
  cursor: pointer;
}

.plugin-row:hover,
.plugin-row:focus-within {
  background: var(--bg-secondary);
}

.plugin-row-heading,
.plugin-row-tags,
.plugin-row-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 8px;
  min-width: 0;
}

.plugin-row-name {
  max-width: 100%;
  padding: 2px 0;
  border: 0;
  border-radius: 2px;
  background: transparent;
  color: var(--text-primary);
  font: inherit;
  font-size: 14px;
  font-weight: 650;
  line-height: 1.5;
  text-align: start;
  overflow-wrap: anywhere;
  cursor: pointer;
}

.plugin-row-name:hover,
.plugin-row-name:focus-visible {
  text-decoration: underline;
  text-underline-offset: 3px;
}

.plugin-row-name:focus-visible,
.plugin-row-meta a:focus-visible {
  outline: 2px solid var(--primary-color);
  outline-offset: 2px;
}

.plugin-row-tags :deep(.n-tag),
.plugin-row-tags :deep(.n-tag__content) {
  max-width: 100%;
  min-width: 0;
}

.plugin-row-tags :deep(.n-tag__content) {
  overflow: hidden;
  text-overflow: ellipsis;
}

.plugin-row-description {
  display: -webkit-box;
  overflow: hidden;
  margin: 4px 0 0;
  color: var(--text-secondary);
  font-size: 13px;
  line-height: 1.5;
  overflow-wrap: anywhere;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
}

.plugin-row-meta {
  margin-top: 5px;
  color: var(--text-secondary);
  font-size: 12px;
  overflow-wrap: anywhere;
}

.plugin-row-path {
  min-width: 0;
  font-family: var(--font-mono, monospace);
}

.plugin-row-meta a {
  color: var(--primary-color);
  text-decoration: underline;
  text-underline-offset: 2px;
}

.plugin-row-actions {
  cursor: default;
}

@media (max-width: 420px) {
  .plugin-row {
    column-gap: 8px;
    padding-inline: 4px;
  }
}
</style>
