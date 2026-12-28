<template>
  <template v-if="start < 0">{{ text }}</template>
  <template v-else>{{ text.slice(0, start) }}<mark>{{ text.slice(start, end) }}</mark>{{ text.slice(end) }}</template>
</template>

<script setup>
import { computed } from 'vue'
const props = defineProps({ text: { type: String, required: true }, term: String })
const start = computed(() => props.term ? props.text.toLocaleLowerCase().indexOf(props.term.toLocaleLowerCase()) : -1)
const end = computed(() => start.value + props.term.length)
</script>

<style scoped>
mark { background: #ffe59b; color: #382904; border-radius: 2px; }
</style>
