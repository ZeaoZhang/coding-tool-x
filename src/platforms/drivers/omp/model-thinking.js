'use strict';

const { MODEL_METADATA } = require('../../../config/model-metadata');
const { normalizeThinkingEfforts } = require('../../../server/services/model-definition-schema');

const ASTRA_ID = 'gpt-6.3-astra';
const CODEX_PROVIDER = 'openai-codex';
const CODEX_API = 'openai-codex-responses';

// OMP resolves the persistent wire mapping from the actual provider ID.
// Custom IDs (including ctx-* gateways) do not inherit it from the API name.
function applyOmpPersistentThinking(model, providerId, providerApi, metadataMode) {
  const thinking = model?.thinking;
  if (model?.id !== ASTRA_ID || !thinking?.efforts?.length) return model;
  const supported = providerId === CODEX_PROVIDER && (model.api || providerApi) === CODEX_API;
  if (supported === thinking.efforts.includes('persistent')) return model;
  if (!supported) {
    const efforts = thinking.efforts.filter(level => level !== 'persistent');
    return { ...model, thinking: efforts.length ? { ...thinking, efforts } : undefined };
  }
  // Upgrade only the full offline list. Preserve deliberate subsets and manual definitions.
  const original = MODEL_METADATA[ASTRA_ID]?.thinking?.efforts;
  if (metadataMode === 'manual' || thinking.mode !== 'effort'
      || thinking.efforts.length !== original?.length
      || !thinking.efforts.every(level => original.includes(level))) return model;
  return { ...model, thinking: { ...thinking, efforts: [...thinking.efforts, 'persistent'] } };
}

function getOmpSelectorEfforts(selector, modelsConfig) {
  const slash = selector.indexOf('/');
  const providerId = selector.slice(0, slash);
  const modelId = selector.slice(slash + 1);
  const provider = modelsConfig?.providers?.[providerId];
  const entry = Array.isArray(provider?.models) && provider.models.find(model => model?.id === modelId);
  const model = { ...entry, ...provider?.modelOverrides?.[modelId] };
  if (model.reasoning === false) return [];
  const codexAstra = providerId === CODEX_PROVIDER && modelId === ASTRA_ID
    && (model.api || provider?.api || CODEX_API) === CODEX_API;
  const levels = model.thinking?.efforts ?? model.thinking?.levels;
  if (Array.isArray(levels)) {
    return normalizeThinkingEfforts(levels).filter(level => level !== 'persistent' || codexAstra);
  }
  // Native Codex OAuth can use the bundled model without a models.yml row.
  if (codexAstra && !model.thinking) {
    return normalizeThinkingEfforts([...(MODEL_METADATA[ASTRA_ID]?.thinking?.efforts || []), 'persistent']);
  }
  return undefined;
}

module.exports = { applyOmpPersistentThinking, getOmpSelectorEfforts };
