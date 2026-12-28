'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '../../..');

function readProjectFile(relativePath) {
  return fs.readFileSync(path.join(ROOT, relativePath), 'utf8');
}

describe('web log components source routing', () => {
  test('ProxyLogs routes logs and statistics by the requested source', () => {
    const source = readProjectFile('src/web/src/components/ProxyLogs.vue');

    expect(source).toContain('const source = String(props.source ||');
    expect(source).toContain('logsBySource.value[source]');
    expect(source).toContain('getPlatformTodayStatistics(props.source)');
    expect(source).not.toContain('logStreams.claude');
  });
});
