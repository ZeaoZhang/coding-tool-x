'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const {
  SkillArtifactStore,
  hashFileTree,
  hashLegacyFileTree,
  hashPreviousFileTree
} = require('../../../src/server/services/skill-artifact-store');

describe('SkillArtifactStore', () => {
  let tempDir;
  let store;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-artifacts-'));
    store = new SkillArtifactStore({ root: path.join(tempDir, 'artifacts'), fsImpl: fs });
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  test('publishes one complete native Skill artifact for one CLI platform', async () => {
    const result = await store.publishSkill({
      platform: 'codex',
      sourceKey: 'github:owner/repo:skills/demo',
      format: 'codex-skill-v1',
      files: [
        { relativePath: 'SKILL.md', content: '---\nname: demo\n---\nBody' },
        { relativePath: 'scripts/helper.sh', content: '#!/bin/sh\ntrue' }
      ],
      metadata: { name: 'demo', revision: 'commit-a' }
    });

    expect(result.state).toBe('ready');
    expect(result.format).toBe('codex-skill-v1');
    expect(fs.existsSync(path.join(result.root, 'SKILL.md'))).toBe(true);
    expect(fs.existsSync(path.join(result.root, 'scripts', 'helper.sh'))).toBe(true);
    expect(result.contentHash).toMatch(/^[a-f0-9]{64}$/);
  });

  test('a refresh leaves distributed links pinned to the approved file tree', () => {
    const source = { platform: 'claude', sourceKey: 'github:owner/repo:skills/shared', format: 'claude-skill-v1' };
    const publish = content => store.publishSkill({ ...source, files: [{ relativePath: 'SKILL.md', content }] });
    const approved = publish('reviewed');
    const target = path.join(tempDir, 'linked-skill');
    fs.symlinkSync(approved.root, target, process.platform === 'win32' ? 'junction' : 'dir');
    publish('pending review');
    expect(fs.readFileSync(path.join(target, 'SKILL.md'), 'utf8')).toBe('reviewed');
    expect(fs.readFileSync(path.join(store.get(source).root, 'SKILL.md'), 'utf8')).toBe('pending review');
  });

  test.skipIf(process.platform === 'win32')('preserves executable mode independently for each linked version', () => {
    const publish = mode => store.publishSkill({
      platform: 'omp', sourceKey: 'local:script', format: 'omp-skill-v1',
      files: [{ relativePath: 'SKILL.md', content: '# Script' }, { relativePath: 'run', content: 'exit 0', mode }]
    });
    const first = publish(0o644);
    const second = publish(0o755);
    expect(fs.statSync(path.join(first.root, 'run')).mode & 0o777).toBe(0o644);
    expect(fs.statSync(path.join(second.root, 'run')).mode & 0o777).toBe(0o755);
  });

  test('keeps artifacts isolated by platform and format', async () => {
    const sourceKey = 'github:owner/repo:skills/shared';
    const claude = await store.publishSkill({
      platform: 'claude',
      sourceKey,
      format: 'claude-skill-v1',
      files: [{ relativePath: 'SKILL.md', content: 'claude' }],
      metadata: { name: 'shared' }
    });
    const codex = await store.publishSkill({
      platform: 'codex',
      sourceKey,
      format: 'codex-skill-v1',
      files: [{ relativePath: 'SKILL.md', content: 'codex' }],
      metadata: { name: 'shared' }
    });

    expect(claude.root).not.toBe(codex.root);
    expect(fs.readFileSync(path.join(claude.root, 'SKILL.md'), 'utf8')).toBe('claude');
    expect(fs.readFileSync(path.join(codex.root, 'SKILL.md'), 'utf8')).toBe('codex');
  });

  test('rejects unsafe relative paths and symlink entries', () => {
    expect(() => store.publishSkill({
      platform: 'claude',
      sourceKey: 'github:owner/repo:skills/bad',
      format: 'claude-skill-v1',
      files: [{ relativePath: '../escape', content: 'bad' }],
      metadata: {}
    })).toThrow(/invalid|unsafe|symlink|escape/i);

    expect(() => store.publishSkill({
      platform: 'claude',
      sourceKey: 'github:owner/repo:skills/link',
      format: 'claude-skill-v1',
      files: [
        { relativePath: 'SKILL.md', content: 'valid' },
        { relativePath: 'scripts/link', type: 'symlink', target: '/tmp/secret' }
      ],
      metadata: {}
    })).toThrow(/symlink/i);
  });

  test('failed publication leaves the previous per-Skill artifact untouched', async () => {
    const sourceKey = 'github:owner/repo:skills/stable';
    const previous = await store.publishSkill({
      platform: 'claude',
      sourceKey,
      format: 'claude-skill-v1',
      files: [{ relativePath: 'SKILL.md', content: 'first-content' }],
      metadata: { name: 'stable', revision: 'commit-a' }
    });

    expect(() => store.publishSkill({
      platform: 'claude',
      sourceKey,
      format: 'claude-skill-v1',
      files: [{ relativePath: 'SKILL.md', content: '' }],
      metadata: { name: 'stable', revision: 'commit-b' }
    })).toThrow();
    expect(fs.readFileSync(path.join(previous.root, 'SKILL.md'), 'utf8')).toBe('first-content');
  });

  test('does not persist complete secret values in artifact metadata', () => {
    expect(() => store.publishSkill({
      platform: 'claude',
      sourceKey: 'github:owner/repo:skills/secret',
      format: 'claude-skill-v1',
      files: [{ relativePath: 'SKILL.md', content: 'valid' }],
      metadata: { name: 'secret', env: { TOKEN: 'value' } }
    })).toThrow(/secret/i);
  });

  test('non-executable permission bits do not change content identity', () => {
    const file = mode => [{ relativePath: 'SKILL.md', content: '# Mode', mode }];
    expect(hashFileTree(file(0o600))).toBe(hashFileTree(file(0o644)));
    expect(hashFileTree(file(0o600))).toBe(hashLegacyFileTree(file(0o600)));
    expect(hashFileTree(file(0o755))).not.toBe(hashFileTree(file(0o644)));
  });

  test('legacy digest artifacts keep their root when the stored tree is unchanged', () => {
    const sourceKey = 'github:owner/repo:skills/legacy';
    const format = 'claude-skill-v1';
    const files = [
      { relativePath: 'SKILL.md', content: '# Legacy' },
      { relativePath: 'asset.bin', content: Buffer.from('A\0B') }
    ];
    const sourceHash = crypto.createHash('sha256').update(sourceKey).digest('hex');
    const formatDir = path.join(store.root, 'claude', sourceHash, format);
    const legacyRoot = path.join(formatDir, 'content');
    fs.mkdirSync(legacyRoot, { recursive: true });
    fs.writeFileSync(path.join(legacyRoot, 'SKILL.md'), files[0].content);
    fs.writeFileSync(path.join(legacyRoot, 'asset.bin'), files[1].content);
    const legacyHash = hashLegacyFileTree(files);
    fs.writeFileSync(path.join(formatDir, 'metadata.json'), JSON.stringify({
      platform: 'claude',
      sourceKey,
      format,
      contentHash: legacyHash,
      state: 'ready',
      fetchedAt: 1
    }), 'utf8');

    const result = store.publishSkill({ platform: 'claude', sourceKey, format, files });

    expect(result.root).toBe(legacyRoot);
    expect(result.contentHash).toBe(legacyHash);
    expect(fs.existsSync(path.join(formatDir, hashFileTree(files)))).toBe(false);
  });

  test('legacy digest artifacts are republished when bytes or executable modes change', () => {
    const format = 'claude-skill-v1';
    const writeLegacy = (sourceKey, files) => {
      const sourceHash = crypto.createHash('sha256').update(sourceKey).digest('hex');
      const formatDir = path.join(store.root, 'claude', sourceHash, format);
      const legacyRoot = path.join(formatDir, 'content');
      fs.mkdirSync(path.join(legacyRoot, 'scripts'), { recursive: true });
      fs.writeFileSync(path.join(legacyRoot, 'SKILL.md'), files[0].content);
      fs.writeFileSync(path.join(legacyRoot, 'scripts', 'run.sh'), files[1].content);
      fs.writeFileSync(path.join(formatDir, 'metadata.json'), JSON.stringify({
        platform: 'claude',
        sourceKey,
        format,
        contentHash: hashLegacyFileTree(files),
        state: 'ready',
        fetchedAt: 1
      }), 'utf8');
      return legacyRoot;
    };
    const legacyFiles = [
      { relativePath: 'SKILL.md', content: '# Legacy' },
      { relativePath: 'scripts/run.sh', content: '#!/bin/sh\ntrue' }
    ];
    const legacyRoot = writeLegacy('github:owner/repo:skills/legacy-change', legacyFiles);

    const changedBytes = store.publishSkill({
      platform: 'claude',
      sourceKey: 'github:owner/repo:skills/legacy-change',
      format,
      files: [{ relativePath: 'SKILL.md', content: '# Changed' }]
    });
    expect(changedBytes.root).not.toBe(legacyRoot);
    expect(fs.readFileSync(path.join(legacyRoot, 'SKILL.md'), 'utf8')).toBe('# Legacy');

    const executableRoot = writeLegacy('github:owner/repo:skills/legacy-exec', legacyFiles);
    const executable = store.publishSkill({
      platform: 'claude',
      sourceKey: 'github:owner/repo:skills/legacy-exec',
      format,
      files: [
        { relativePath: 'SKILL.md', content: '# Legacy' },
        { relativePath: 'scripts/run.sh', content: '#!/bin/sh\ntrue', mode: 0o755 }
      ]
    });
    expect(executable.root).not.toBe(executableRoot);
    expect(fs.statSync(path.join(executable.root, 'scripts', 'run.sh')).mode & 0o777).toBe(0o755);
  });

  test('artifacts published with the first native-symlink digest keep their root and approvals', () => {
    const cases = [
      {
        sourceKey: 'github:owner/repo:skills/previous-mode',
        files: [{ relativePath: 'SKILL.md', content: '# Mode', mode: 0o600 }]
      },
      {
        sourceKey: 'github:owner/repo:skills/previous-binary',
        files: [
          { relativePath: 'SKILL.md', content: '# Binary' },
          { relativePath: 'asset.bin', content: Buffer.from('A\0B') }
        ]
      },
      {
        sourceKey: 'github:owner/repo:skills/previous-exec',
        files: [
          { relativePath: 'SKILL.md', content: '# Exec' },
          { relativePath: 'scripts/run.sh', content: '#!/bin/sh\ntrue', mode: 0o755 }
        ]
      }
    ];
    const format = 'claude-skill-v1';
    for (const { sourceKey, files } of cases) {
      const previousHash = hashPreviousFileTree(files);
      const currentHash = hashFileTree(files);
      expect(previousHash).not.toBe(currentHash);
      const formatDir = path.join(
        store.root,
        'claude',
        crypto.createHash('sha256').update(sourceKey).digest('hex'),
        format
      );
      const previousRoot = path.join(formatDir, previousHash);
      fs.mkdirSync(previousRoot, { recursive: true });
      for (const file of files) {
        const destination = path.join(previousRoot, file.relativePath);
        fs.mkdirSync(path.dirname(destination), { recursive: true });
        fs.writeFileSync(destination, file.content);
        if (Number.isInteger(file.mode)) fs.chmodSync(destination, file.mode);
      }
      fs.writeFileSync(path.join(formatDir, 'metadata.json'), JSON.stringify({
        platform: 'claude',
        sourceKey,
        format,
        contentHash: previousHash,
        layoutVersion: 2,
        state: 'ready',
        fetchedAt: 1
      }), 'utf8');

      const result = store.publishSkill({ platform: 'claude', sourceKey, format, files });
      expect(result.root).toBe(previousRoot);
      expect(result.contentHash).toBe(previousHash);
      expect(result.verifiedContentHash).toBe(currentHash);
      expect(JSON.parse(fs.readFileSync(path.join(formatDir, 'metadata.json'), 'utf8')))
        .toEqual(expect.objectContaining({ verifiedContentHash: currentHash }));

      let reads = 0;
      const countingFs = {
        ...fs,
        readdirSync: (...args) => {
          reads++;
          return fs.readdirSync(...args);
        }
      };
      const repeated = new SkillArtifactStore({ root: store.root, fsImpl: countingFs })
        .publishSkill({ platform: 'claude', sourceKey, format, files });
      expect(repeated.root).toBe(previousRoot);
      expect(reads).toBe(0);
    }
  });

  test('previous-digest artifacts are republished when bytes or stored modes differ', () => {
    const format = 'claude-skill-v1';
    const sourceKey = 'github:owner/repo:skills/previous-change';
    const previousFiles = [{ relativePath: 'SKILL.md', content: '# Before' }];
    const previousHash = hashPreviousFileTree(previousFiles);
    const formatDir = path.join(
      store.root,
      'claude',
      crypto.createHash('sha256').update(sourceKey).digest('hex'),
      format
    );
    const previousRoot = path.join(formatDir, previousHash);
    fs.mkdirSync(previousRoot, { recursive: true });
    fs.writeFileSync(path.join(previousRoot, 'SKILL.md'), '# Before');
    fs.writeFileSync(path.join(formatDir, 'metadata.json'), JSON.stringify({
      platform: 'claude',
      sourceKey,
      format,
      contentHash: previousHash,
      layoutVersion: 2,
      state: 'ready',
      fetchedAt: 1
    }), 'utf8');

    const changed = store.publishSkill({
      platform: 'claude',
      sourceKey,
      format,
      files: [{ relativePath: 'SKILL.md', content: '# After' }]
    });
    expect(changed.root).not.toBe(previousRoot);
    expect(fs.readFileSync(path.join(previousRoot, 'SKILL.md'), 'utf8')).toBe('# Before');

    const modeSourceKey = 'github:owner/repo:skills/previous-mode-mismatch';
    const executableFiles = [
      { relativePath: 'SKILL.md', content: '# Exec' },
      { relativePath: 'scripts/run.sh', content: '#!/bin/sh\ntrue', mode: 0o755 }
    ];
    const claimedHash = hashPreviousFileTree(executableFiles);
    const claimedDir = path.join(
      store.root,
      'claude',
      crypto.createHash('sha256').update(modeSourceKey).digest('hex'),
      format
    );
    const claimedRoot = path.join(claimedDir, claimedHash);
    fs.mkdirSync(path.join(claimedRoot, 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(claimedRoot, 'SKILL.md'), '# Exec');
    fs.writeFileSync(path.join(claimedRoot, 'scripts', 'run.sh'), '#!/bin/sh\ntrue');
    fs.writeFileSync(path.join(claimedDir, 'metadata.json'), JSON.stringify({
      platform: 'claude',
      sourceKey: modeSourceKey,
      format,
      contentHash: claimedHash,
      layoutVersion: 2,
      state: 'ready',
      fetchedAt: 1
    }), 'utf8');

    const modeChanged = store.publishSkill({
      platform: 'claude',
      sourceKey: modeSourceKey,
      format,
      files: executableFiles
    });
    expect(modeChanged.root).not.toBe(claimedRoot);
    expect(modeChanged.contentHash).toBe(hashFileTree(executableFiles));
  });
});
