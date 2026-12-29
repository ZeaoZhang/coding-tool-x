'use strict';

const { execFileSync } = vi.hoisted(() => ({ execFileSync: vi.fn() }));

vi.mock('child_process', async () => ({
  ...(await vi.importActual('child_process')),
  execFileSync
}));

const channels = require('../../../src/platforms/drivers/omp/channels-implementation');
const { MODEL_METADATA } = require('../../../src/config/model-metadata');

describe('OMP offline catalog metadata', () => {
  beforeEach(() => {
    execFileSync.mockReset();
    vi.stubGlobal('fetch', vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test('filters the bundled OMP catalog without invoking CLI or network', () => {
    const result = channels.getCatalogMetadata({ providerKey: 'deepseek' });

    expect(result.source).toMatchObject({
      name: 'models.dev',
      url: 'https://models.dev/api.json'
    });
    expect(result.models.length).toBeGreaterThan(0);
    expect(result.models.every(model => MODEL_METADATA[model.id].toolTypes.includes('omp'))).toBe(true);
    expect(result.models.every(model => MODEL_METADATA[model.id].provider === 'deepseek')).toBe(true);
    expect(result.models.some(model => model.id === 'deepseek/deepseek-v4-pro')).toBe(true);
    expect(result.warnings).toEqual([]);
    expect(execFileSync).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  test('returns only explicitly requested models instead of provider-wide metadata', () => {
    const result = channels.getCatalogMetadata({
      providerKey: 'deepseek',
      models: [{ id: 'gpt-5.5' }]
    })

    expect(result.models).toHaveLength(1)
    expect(result.models[0].id).toBe('gpt-5.5')
  });

  test('preserves the user-entered upstream id when matching a catalog model by suffix', () => {
    const result = channels.getCatalogMetadata({
      providerKey: 'deepseek',
      models: [{ id: 'deepseek-v4-pro' }]
    });

    expect(result.models).toHaveLength(1);
    expect(result.models[0].id).toBe('deepseek-v4-pro');
    expect(result.models[0].name).toBe(MODEL_METADATA['deepseek/deepseek-v4-pro'].name);
    expect(result.models[0]).not.toHaveProperty('sourceId');
  });

  test('returns native OMP model fields and the declared efforts for selected models', () => {
    const ids = ['gpt-6-luna', 'gpt-6.2-sol', 'gpt-6.3-astra'];
    const result = channels.getCatalogMetadata({
      providerKey: 'openai_pro',
      model: 'gpt-6-luna:max',
      allowedModels: ids
    });

    expect(result.warnings).toEqual([]);
    expect(result.models.map(model => model.id)).toEqual(ids);
    for (const model of result.models) {
      expect(model.reasoning).toBe(true);
      expect(model.thinking).toEqual({
        mode: 'effort',
        efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
        defaultLevel: model.id === 'gpt-6-luna' ? 'medium' : 'high'
      });
      for (const field of ['limit', 'pricing', 'provider', 'sourceId', 'toolTypes', 'reasoningLevels']) {
        expect(model).not.toHaveProperty(field);
      }
    }
    const astra = MODEL_METADATA['gpt-6.3-astra'];
    expect(result.models[2]).toMatchObject({
      contextWindow: astra.limit.context,
      maxTokens: astra.limit.output,
      cost: {
        input: astra.pricing.input, output: astra.pricing.output,
        cacheRead: astra.pricing.cacheRead, cacheWrite: astra.pricing.cacheCreation
      }
    });
    expect(channels.getCatalogMetadata({ model: 'gpt-6-luna:max' }).models).toEqual([result.models[0]]);
    expect(fetch).not.toHaveBeenCalled();
    expect(execFileSync).not.toHaveBeenCalled();
  });

  test('does not fall back to the complete catalog for unknown providers', () => {
    const result = channels.getCatalogMetadata({ providerKey: 'siliconflow' });

    expect(result.models).toEqual([]);
  });

  test('offers persistent on Astra via the native Codex contract without changing the shared catalog', () => {
    const input = {
      providerKey: 'openai-codex',
      providerApi: 'openai-codex-responses',
      model: 'gpt-6.3-astra:persistent',
      allowedModels: ['gpt-6.3-astra', 'gpt-6.2-sol']
    };
    const { models } = channels.getCatalogMetadata(input);
    expect(models.map(model => model.id)).toEqual(['gpt-6.3-astra', 'gpt-6.2-sol']);
    expect(models[0].thinking).toEqual({
      mode: 'effort', efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'persistent'], defaultLevel: 'high'
    });
    expect(models[1].thinking.efforts).not.toContain('persistent');
    expect(MODEL_METADATA['gpt-6.3-astra'].thinking.efforts).not.toContain('persistent');
    for (const override of [{ providerKey: 'openai_pro' }, { providerApi: 'openai-responses' }]) {
      const other = channels.getCatalogMetadata({ ...input, ...override });
      expect(other.models[0].thinking.efforts).not.toContain('persistent');
    }
    expect(fetch).not.toHaveBeenCalled();
    expect(execFileSync).not.toHaveBeenCalled();
  });
});
