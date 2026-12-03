'use strict';

const Ajv = require('ajv');

const { hasRequestCodec, hasResponseCodec } = require('../server/api/platform-api-config');

const DRIVER_IDS = new Set([
  'unsupported',
  'generic-jsonl',
  'generic-filesystem',
  'generic-openai-compatible',
  'generic-mcp',
  'generic-prompt',
  'generic-native-config',
  'legacy:claude',
  'legacy:codex',
  'legacy:gemini',
  'legacy:opencode',
  'legacy:omp',
  'opencode-conversion',
  'claude-health',
  'dsh-api',
  'dsh-projects',
  'dsh-sessions',
  'dsh-native-config',
  'dsh-channels',
  'dsh-proxy',
  'dsh-statistics',
  'dsh-native-logs'
]);

const PATH_RESOLVER_IDS = new Set([
  'declarative',
  'claude',
  'codex',
  'gemini',
  'opencode',
  'omp',
  'dsh'
]);

const API_ROUTE_DESCRIPTOR_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['path', 'method', 'capability', 'operation', 'request', 'response'],
  properties: {
    path: { type: 'string', pattern: '^/(?:[a-zA-Z0-9_-]+|:[a-zA-Z][a-zA-Z0-9_]*)(?:/(?:[a-zA-Z0-9_-]+|:[a-zA-Z][a-zA-Z0-9_]*))*$' },
    method: { enum: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] },
    capability: { type: 'string', pattern: '^[a-zA-Z][a-zA-Z0-9_-]*$' },
    operation: { type: 'string', pattern: '^[a-zA-Z][a-zA-Z0-9_-]*$' },
    request: {},
    response: {}
  }
};

const API_ROUTE_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);

const CLI_CHANNEL_QUESTION_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['type', 'name', 'message'],
  properties: {
    type: { enum: ['input', 'password', 'number', 'confirm', 'list'] },
    name: { type: 'string', pattern: '^[a-zA-Z][a-zA-Z0-9_]*$' },
    message: { type: 'string', minLength: 1 },
    default: { type: ['string', 'number', 'boolean', 'null'] },
    validation: { enum: ['required', 'http_url'] },
    validationMessage: { type: 'string', minLength: 1 },
    choices: {
      type: 'array',
      items: {
        anyOf: [
          { type: 'string' },
          {
            type: 'object',
            additionalProperties: false,
            required: ['name', 'value'],
            properties: {
              name: { type: 'string' },
              value: { type: ['string', 'number', 'boolean', 'null'] }
            }
          }
        ]
      }
    }
  }
};

const CAPABILITY_OPERATIONS = Object.freeze({
  api: new Set([
    'getConfig',
    'getConfigAuthProviders',
    'getConfigCapabilities',
    'getConfigResources',
    'updateConfig',
    'listProfiles',
    'listPlugins',
    'listProfilePlugins',
    'listProfileCapabilities',
    'listProfileMcp',
    'listProfilePrompts',
    'listProfileAgentPresets',
    'installPlugin',
    'uninstallPlugin',
    'updatePlugin',
    'upsertMcp',
    'deleteMcp',
    'upsertPrompt',
    'deletePrompt',
    'upsertAgentPreset',
    'deleteAgentPreset',
    'listSkills',
    'getSkill',
    'createSkill',
    'updateSkill',
    'deleteSkill'
  ]),
  channels: new Set(['applyToSettings', 'bestForRestore', 'catalogMetadata', 'create', 'current', 'enabled', 'getAuth', 'getAuthQuota', 'list', 'models', 'modelsFromConfig', 'order', 'poolStatus', 'probeModels', 'remove', 'resetHealth', 'speedTest', 'sync', 'syncLocalAuth', 'update']),
  health: new Set(['healthCheck']),
  hooks: new Set(['getHooks', 'saveHooks', 'testHooks']),
  projects: new Set(['createProject', 'deleteProject', 'listProjects', 'saveProjectOrder']),
  sessions: new Set(['batchDelete', 'createSession', 'delete', 'fork', 'launch', 'listSessions', 'messages', 'outline', 'recent', 'saveSessionOrder', 'search', 'searchAcrossProjects', 'status']),
  proxy: new Set(['clearLogs', 'start', 'status', 'stop']),
  conversion: new Set(['convert', 'formats']),
  statistics: new Set(['daily', 'summary', 'today'])
});


const schema = {
  type: 'object',
  required: ['key', 'label', 'command', 'capabilities'],
  additionalProperties: false,
  properties: {
    key: { type: 'string', pattern: '^[a-z0-9][a-z0-9_-]*$' },
    label: { type: 'string', minLength: 1 },
    title: { type: 'string', minLength: 1 },
    command: { type: 'string', minLength: 1 },
    iconToken: { type: 'string', minLength: 1 },
    color: { type: 'string' },
    defaultVisible: { type: 'boolean' },
    defaultEnabled: { type: 'boolean' },
    sortOrder: { type: 'integer' },
    custom: { type: 'boolean' },
    helpLabel: { type: 'string', minLength: 1 },
    terminalColor: { type: 'string', minLength: 1 },
    cliSelectable: { type: 'boolean' },
    portLabel: { type: 'string', minLength: 1 },
    apiBasePath: { type: 'string', minLength: 1 },
    logFile: { type: 'string', minLength: 1 },
    logLayout: { enum: ['basic'] },
    logAliases: { type: 'array', items: { type: 'string', minLength: 1 } },
    logNote: { type: 'string' },
    logColor: { type: 'string', minLength: 1 },
    portKey: { type: 'string', minLength: 1 },
    defaultPort: { type: 'integer', minimum: 1 },
    proxyMode: { enum: ['standard', 'managed'] },
    proxyLabels: { type: 'object', additionalProperties: { type: 'string' } },
    channelCli: {
      type: 'object',
      additionalProperties: false,
      properties: {
        supportsCliCreate: { type: 'boolean' },
        supportsCliToggle: { type: 'boolean' },
        multiChannelDirect: { type: 'boolean' },
        createUnavailableMessage: { type: 'string' },
        createDefaults: { type: 'object', additionalProperties: true },
        createQuestions: { type: 'array', items: CLI_CHANNEL_QUESTION_SCHEMA, uniqueItems: true }
      }
    },
    modelConfig: {
      type: 'object',
      additionalProperties: false,
      properties: {
        catalogKey: { type: 'string', pattern: '^[a-z0-9][a-z0-9_-]*$' }
      }
    },
    channelModelType: { enum: ['claude', 'codex', 'gemini', 'openai_compatible'] },
    agentCapabilities: {
      type: 'object',
      additionalProperties: false,
      properties: {
        projectScope: { type: 'boolean' },
        repoOperations: { type: 'boolean' }
      }
    },
    resourceTypes: { type: 'object', additionalProperties: { type: 'boolean' } },
    resourceActions: {
      type: 'object',
      additionalProperties: {
        type: 'object',
        additionalProperties: { type: 'boolean' }
      }
    },
    skillActivation: {
      type: 'object',
      additionalProperties: false,
      required: ['user', 'project'],
      properties: {
        user: {
          type: 'object',
          additionalProperties: false,
          required: ['mode', 'format'],
          properties: {
            mode: { enum: ['native-symlink', 'native-copy', 'native-filter', 'unsupported'] },
            format: { anyOf: [{ type: 'null' }, { type: 'string', pattern: '^[a-z][a-z0-9-]*-skill-v[0-9]+$' }] }
          }
        },
        project: {
          type: 'object',
          additionalProperties: false,
          required: ['mode', 'format'],
          properties: {
            mode: { enum: ['native-symlink', 'native-copy', 'native-filter', 'unsupported'] },
            format: { anyOf: [{ type: 'null' }, { type: 'string', pattern: '^[a-z][a-z0-9-]*-skill-v[0-9]+$' }] }
          }
        }
      }
    },
    auth: {
      type: 'object',
      additionalProperties: false,
      properties: {
        modes: {
          type: 'array',
          minItems: 1,
          uniqueItems: true,
          items: { enum: ['api_key', 'oauth', 'none'] }
        },
        oauth: {
          type: 'object',
          additionalProperties: false,
          required: ['adapter', 'policy'],
          properties: {
            adapter: { type: 'string', pattern: '^[a-z][a-z0-9_-]*$' },
            policy: { enum: ['single-enabled', 'mixed'] },
            quota: { type: 'string', pattern: '^[a-z][a-z0-9_-]*$' }
          }
        }
      }
    },
    promptFile: { type: ['string', 'null'] },
    promptLabel: { type: 'string', minLength: 1 },
    mcpFormat: { enum: ['json'] },
    mcpTransports: {
      type: 'array',
      uniqueItems: true,
      items: { enum: ['stdio', 'streamable_http', 'sse'] }
    },
    statisticsPath: { type: 'string', minLength: 1 },
    paths: { type: 'object', additionalProperties: { type: 'string' } },
    pathResolverId: { enum: [...PATH_RESOLVER_IDS] },
    sessionMapping: { type: 'object', additionalProperties: { type: 'string' } },
    sessionGlob: { type: 'string', minLength: 1 },
    sessionIndex: {
      type: 'object',
      additionalProperties: false,
      properties: {
        parserVersion: { type: 'integer', minimum: 1 },
        projectsDirConfigKey: { type: 'string', pattern: '^[a-zA-Z][a-zA-Z0-9_]*$' }
      }
    },
    resourceMappings: { type: 'object', additionalProperties: { type: 'string' } },
    nativeConfigSnapshot: {
      type: 'object',
      additionalProperties: {
        type: 'object',
        additionalProperties: false,
        required: ['path', 'format'],
        properties: {
          path: { type: 'string', minLength: 1 },
          format: { enum: ['text', 'json', 'yaml', 'directory'] },
          mode: { type: 'integer', minimum: 0, maximum: 511 }
        }
      }
    },
    projectResources: {
      type: 'object',
      additionalProperties: false,
      required: ['instruction', 'skills', 'mcp'],
      properties: {
        instruction: {
          type: 'object',
          additionalProperties: false,
          required: ['path'],
          properties: {
            path: { type: ['string', 'null'] }
          }
        },
        skills: {
          type: 'object',
          additionalProperties: false,
          required: ['canonicalRoot', 'readRoots'],
          properties: {
            canonicalRoot: { type: 'string', minLength: 1 },
            readRoots: {
              type: 'array',
              minItems: 1,
              items: { type: 'string', minLength: 1 }
            }
          }
        },
        agents: {
          type: 'object',
          additionalProperties: false,
          required: ['canonicalRoot'],
          properties: {
            canonicalRoot: { type: ['string', 'null'] }
          }
        },
        commands: {
          type: 'object',
          additionalProperties: false,
          required: ['canonicalRoot', 'format'],
          properties: {
            canonicalRoot: { type: ['string', 'null'] },
            format: { type: 'string', minLength: 1 }
          }
        },
        plugins: {
          type: 'object',
          additionalProperties: false,
          required: ['path'],
          properties: {
            path: { type: ['string', 'null'] },
            format: { type: 'string', minLength: 1 }
          }
        },
        mcp: {
          type: 'object',
          additionalProperties: false,
          required: ['path', 'format'],
          properties: {
            path: { type: ['string', 'null'] },
            format: { enum: ['none', 'claude-json', 'codex-toml', 'gemini-json', 'opencode-json', 'omp-json'] }
          }
        }
      },
    },
    api: {
      type: 'object',
      additionalProperties: false,
      required: ['prefix'],
      properties: {
        prefix: { type: 'string', pattern: '^[a-z0-9][a-z0-9_-]*$' },
        rootAlias: { type: 'boolean' },
        rootAliasPaths: {
          type: 'array',
          items: { type: 'string', pattern: '^[a-z][a-z0-9_-]*$' }
        },
        routes: {
          type: 'array',
          items: API_ROUTE_DESCRIPTOR_SCHEMA
        }
      }
    },
    capabilities: { type: 'object', additionalProperties: { enum: [...DRIVER_IDS] } }
  },
  allOf: [{
    if: {
      properties: { channelCli: { properties: { supportsCliCreate: { const: true } }, required: ['supportsCliCreate'] } },
      required: ['channelCli']
    },
    then: {
      properties: { channelCli: { required: ['createQuestions'], properties: { createQuestions: { minItems: 1 } } } }
    }
  }]
};

const validate = new Ajv({ allErrors: true, strict: false }).compile(schema);

function isSafeRelativePath(value) {
  if (typeof value !== 'string' || !value.trim()) return false;
  const raw = value.trim().replace(/\\/g, '/');
  if (raw.startsWith('/') || /^[a-zA-Z]:\//.test(raw) || raw.includes('\0')) return false;
  const normalized = raw.replace(/^(\.\/)+/, '');
  const segments = normalized.split('/');
  return segments.every(segment => segment && segment !== '..');
}

function validateProjectResources(manifest, errors) {
  const resources = manifest?.projectResources;
  if (!resources) return;

  const instructionPath = resources.instruction?.path;
  if (instructionPath !== null && !isSafeRelativePath(instructionPath)) {
    errors.push({ instancePath: '/projectResources/instruction/path', message: 'must be a safe relative path or null' });
  }

  const skills = resources.skills;
  if (skills && !isSafeRelativePath(skills.canonicalRoot)) {
    errors.push({ instancePath: '/projectResources/skills/canonicalRoot', message: 'must be a safe relative path' });
  }
  for (const [index, root] of (skills?.readRoots || []).entries()) {
    if (!isSafeRelativePath(root)) {
      errors.push({ instancePath: `/projectResources/skills/readRoots/${index}`, message: 'must be a safe relative path' });
    }
  }

  for (const resourceType of ['agents', 'commands']) {
    const root = resources[resourceType]?.canonicalRoot;
    if (root !== null && root !== undefined && !isSafeRelativePath(root)) {
      errors.push({ instancePath: `/projectResources/${resourceType}/canonicalRoot`, message: 'must be a safe relative path or null' });
    }
  }

  const pluginPath = resources.plugins?.path;
  if (pluginPath !== null && pluginPath !== undefined && !isSafeRelativePath(pluginPath)) {
    errors.push({ instancePath: '/projectResources/plugins/path', message: 'must be a safe relative path or null' });
  }

  const mcpPath = resources.mcp?.path;
  if (mcpPath !== null && !isSafeRelativePath(mcpPath)) {
    errors.push({ instancePath: '/projectResources/mcp/path', message: 'must be a safe relative path or null' });
  }
  if (mcpPath === null && resources.mcp?.format !== 'none') {
    errors.push({ instancePath: '/projectResources/mcp/format', message: 'must be none when mcp path is null' });
  }
}

function validateNativeConfigSnapshot(manifest, errors) {
  for (const [key, spec] of Object.entries(manifest?.nativeConfigSnapshot || {})) {
    if (!isSafeRelativePath(spec?.path)) {
      errors.push({
        instancePath: `/nativeConfigSnapshot/${key}/path`,
        message: 'must be a safe relative path or a declared native path name'
      });
    }
  }
}

function validateApiRoutes(manifest, errors) {
  const api = manifest?.api;
  if (!api?.routes) return;

  const seen = new Set();
  const firstSegments = new Set();
  for (const [index, route] of api.routes.entries()) {
    if (!route || typeof route !== 'object') continue;
    const key = `${route.method} ${route.path}`;
    if (seen.has(key)) {
      errors.push({ instancePath: `/api/routes/${index}`, message: 'must not duplicate method and path' });
    }
    seen.add(key);

    const [firstSegment] = String(route.path || '').split('/').filter(Boolean);
    if (firstSegment && !firstSegment.startsWith(':')) firstSegments.add(firstSegment);
    if (!API_ROUTE_METHODS.has(route.method)) continue;
    if (!manifest.capabilities || !Object.prototype.hasOwnProperty.call(manifest.capabilities, route.capability)) {
      errors.push({
        instancePath: `/api/routes/${index}/capability`,
        message: 'must reference a declared capability'
      });
    }
    const operations = CAPABILITY_OPERATIONS[route.capability];
    if (!operations || !operations.has(route.operation)) {
      errors.push({
        instancePath: `/api/routes/${index}/operation`,
        message: `must be a supported operation for capability ${route.capability}`
      });
    }
    if (!hasRequestCodec(route.request)) {
      errors.push({
        instancePath: `/api/routes/${index}/request`,
        message: 'must reference a known request codec'
      });
    }
    if (!hasResponseCodec(route.response)) {
      errors.push({
        instancePath: `/api/routes/${index}/response`,
        message: 'must reference a known response codec'
      });
    }
  }

  for (const [index, alias] of (api.rootAliasPaths || []).entries()) {
    if (!firstSegments.has(alias)) {
      errors.push({
        instancePath: `/api/rootAliasPaths/${index}`,
        message: 'must reference a declared route path'
      });
    }
  }
}

function validateManifest(manifest) {
  const valid = validate(manifest);
  const errors = valid ? [] : (validate.errors || []).slice();
  const allowed = {
    'generic-jsonl': new Set(['sessions']),
    'generic-filesystem': new Set(['resourceSync']),
    'generic-openai-compatible': new Set(['channels']),
    'generic-mcp': new Set(['mcp']),
    'generic-prompt': new Set(['prompts']),
    'generic-native-config': new Set(['nativeConfig'])
  };

  for (const [capability, driver] of Object.entries(manifest && manifest.capabilities || {})) {
    if (allowed[driver] && !allowed[driver].has(capability)) {
      errors.push({
        instancePath: `/capabilities/${capability}`,
        message: `${driver} only supports ${[...allowed[driver]].join(', ')}`
      });
    }
    if (driver === 'generic-mcp') {
      if (manifest.mcpFormat !== 'json') {
        errors.push({ instancePath: '/mcpFormat', message: 'generic-mcp requires mcpFormat json' });
      }
      if (typeof manifest.resourceMappings?.mcp !== 'string' || !manifest.resourceMappings.mcp.trim()) {
        errors.push({ instancePath: '/resourceMappings/mcp', message: 'generic-mcp requires a non-empty resourceMappings.mcp' });
      }
    }
    if (driver === 'generic-prompt' && !(
      (typeof manifest.resourceMappings?.prompts === 'string' && manifest.resourceMappings.prompts.trim()) ||
      (typeof manifest.promptFile === 'string' && manifest.promptFile.trim())
    )) {
      errors.push({
        instancePath: '/resourceMappings/prompts',
        message: 'generic-prompt requires a non-empty resourceMappings.prompts or promptFile'
      });
    }
  }

  if (manifest?.capabilities?.nativeConfig === 'generic-native-config' && !manifest.nativeConfigSnapshot) {
    errors.push({
      instancePath: '/nativeConfigSnapshot',
      message: 'generic-native-config requires nativeConfigSnapshot declarations'
    });
  }
  validateNativeConfigSnapshot(manifest, errors);
  validateApiRoutes(manifest, errors);
  return { valid: errors.length === 0, errors };
}

function normalizeManifestError(errors = []) {
  return errors.map(error => {
    const property = error.params && error.params.additionalProperty ? ` ${error.params.additionalProperty}` : '';
    return `${error.instancePath || error.dataPath || '/'}${property} ${error.message}`;
  }).join('; ');
}

module.exports = { DRIVER_IDS, PATH_RESOLVER_IDS, CAPABILITY_OPERATIONS, schema, validateManifest, normalizeManifestError };
