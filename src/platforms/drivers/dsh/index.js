'use strict';

const { createApiOperationsDriver } = require('../../../shared/driver-factories/api');
const { createStatisticsDriver } = require('./statistics');
const { inventory, parse } = require('./session-history-adapter');

const SOURCE = 'dsh';
const INDEXED_CAPABILITIES = new Set(['projects', 'sessions', 'statistics']);

function createDriver(context) {
  const { capability, manifest, runtime } = context;
  const apiRoute = context.context?.apiRoute === true;
  if (capability !== 'api' && !INDEXED_CAPABILITIES.has(capability)) {
    return require('./resources').createDshResourceDriver({ ...context, runtime, apiRoute });
  }
  const sessionHistoryIndex = context.sessionHistoryIndex || require('../../../server/services/session-history-index');
  if (capability === 'api' || apiRoute) {
    return createApiOperationsDriver({ ...context, runtime, sessionHistoryIndex });
  }
  if (capability === 'projects') {
    const listProjects = options => sessionHistoryIndex.listProjects(SOURCE, { force: options?.force });
    return {
      listProjects,
      async getProjectAndSessionCounts(options) {
        const projects = await listProjects(options);
        return {
          projectCount: projects.length,
          sessionCount: projects.reduce((total, project) => total + project.sessionCount, 0)
        };
      }
    };
  }
  if (capability === 'sessions') {
    return {
      preservePayloadUpdatedAt: true,
      inventory: () => inventory({ sessionsDir: manifest.paths.sessions }),
      parse,
      async listSessions(projectName, options) {
        const sessions = await sessionHistoryIndex.listSessions(SOURCE, projectName, { force: options?.force });
        const latest = sessions[0];
        const fullPath = latest?.projectFullPath || '';
        return {
          sessions,
          totalSize: sessions.reduce((total, session) => total + session.size, 0),
          projectInfo: latest ? { name: projectName, fullPath, path: fullPath, displayName: latest.projectDisplayName } : null
        };
      }
    };
  }
  return createStatisticsDriver(sessionHistoryIndex);
}

module.exports = { createDriver };
