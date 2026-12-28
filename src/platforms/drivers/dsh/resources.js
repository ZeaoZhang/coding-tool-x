'use strict';

const { createProjectAdapter } = require('../../../shared/project-config');
const { createMcpDriver } = require('./mcp');
const { createChannelsDriver } = require('./channels');

function createDshResourceDriver(context = {}) {
  switch (context.capability) {
    case 'mcp': return createMcpDriver(context);
    case 'channels': {
      const driver = createChannelsDriver(context);
      if (!(context.apiRoute || context.context?.apiRoute)) return driver;
      return {
        list: () => driver.list(),
        create: ({ body }) => driver.create(body),
        update: ({ params, body }) => driver.update(params.channelId, body),
        remove: ({ params }) => driver.remove(params.channelId)
      };
    }
    case 'projectConfig':
      return { createAdapter: options => createProjectAdapter({ manifest: context.manifest, ...options }) };
    default: return null;
  }
}

module.exports = { createDshResourceDriver };
