<template>
  <div class="skill-manager">
    <SkillLibraryPanel hide-back :platform="platform" />
  </div>
</template>

<script setup>
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import SkillLibraryPanel from '../components/SkillLibraryPanel.vue'
import { useEnabledCliPlatforms } from '../composables/useEnabledCliPlatforms'

const route = useRoute()
const { byCapability } = useEnabledCliPlatforms()
const skillPlatforms = computed(() => byCapability('skills').map(item => item.key))
const platform = computed(() => {
  const queryPlatform = Array.isArray(route.query.platform)
    ? route.query.platform[0]
    : route.query.platform
  return skillPlatforms.value.includes(queryPlatform) ? queryPlatform : ''
})
</script>
<style scoped>
.skill-manager {
  max-width: 1240px;
  margin-inline: auto;
  padding: clamp(12px, 2.5vw, 28px);
}
</style>
