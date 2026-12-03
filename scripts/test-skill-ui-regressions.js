const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

function read(file) {
  return fs.readFileSync(path.join(__dirname, '..', file), 'utf-8');
}

async function run() {
  const libraryPanel = read('src/web/src/components/SkillLibraryPanel.vue');
  const libraryDrawer = read('src/web/src/components/SkillLibraryDrawer.vue');
  const layout = read('src/web/src/components/Layout.vue');
  const skillManager = read('src/web/src/views/SkillManager.vue');
  const skillsApi = read('src/web/src/api/skills.js');
  const helperUrl = pathToFileURL(
    path.join(__dirname, '..', 'src/web/src/utils/skill-source.js')
  ).href;
  const {
    canInstallSkill,
    formatSkillSourceText,
    getSkillSourceLink,
    getSkillSourceLocation,
    getSkillSourceTag
  } = await import(helperUrl);
  const localRepoSkill = {
    source: 'local-repo',
    repoProvider: 'local',
    repoLocalPath: '/Users/zhangzeao/workspace/sxf/ai_native/spec'
  };
  const githubSkill = {
    repoProvider: 'github',
    repoOwner: 'openai',
    repoName: 'skills',
    readmeUrl: 'https://github.com/openai/skills/tree/main/skills/.curated'
  };

  assert(
    skillsApi.includes("'/skills/library'"),
    'Skills API 应提供统一技能库读取接口'
  );
  assert(
    skillsApi.includes("'/skills/distribution'"),
    'Skills API 应提供按平台分发接口'
  );
  assert(
    skillsApi.includes("scope: 'user'"),
    '统一技能库接口应显式请求 user scope'
  );

  assert(
    libraryPanel.includes('getSkillLibrary') && libraryPanel.includes('setSkillDistribution'),
    '技能库面板应消费统一技能库与分发接口'
  );
  assert(
    libraryPanel.includes('targets') && libraryPanel.includes('skill.targets'),
    '技能库面板应按行 targets 渲染每个 CLI 平台的分发开关'
  );
  assert(
    libraryPanel.includes("status === 'native'") || libraryPanel.includes("'native'"),
    '技能库面板应识别原生目录状态且不可关闭'
  );

  assert(
    libraryDrawer.includes('SkillLibraryPanel'),
    '全局技能库抽屉应复用统一技能库面板'
  );
  assert(
    layout.includes('SkillLibraryDrawer') && layout.includes('Skills 技能库管理'),
    '主界面应像 MCP 一样提供全局 Skills 技能库入口'
  );
  assert(
    skillManager.includes('SkillLibraryPanel') && !skillManager.includes('SkillsPanel'),
    '/skills 路由应展示统一技能库而不是单平台面板'
  );

  assert.strictEqual(canInstallSkill(localRepoSkill), true, 'local-repo skill 应可安装');
  assert.strictEqual(getSkillSourceTag(localRepoSkill), '本地仓库', 'local-repo skill 来源标签应为本地仓库');
  assert.strictEqual(
    getSkillSourceLocation(localRepoSkill),
    '/Users/zhangzeao/workspace/sxf/ai_native/spec',
    'local-repo skill 应展示本地仓库路径'
  );
  assert.strictEqual(getSkillSourceLink(localRepoSkill), null, 'local-repo skill 不应暴露可点击外链');
  assert.strictEqual(
    formatSkillSourceText(localRepoSkill),
    '本地仓库 · /Users/zhangzeao/workspace/sxf/ai_native/spec',
    'local-repo skill 来源文案应区分本地仓库'
  );

  assert.strictEqual(getSkillSourceTag(githubSkill), 'GitHub', 'GitHub skill 来源标签应为 GitHub');
  assert.strictEqual(
    getSkillSourceLink(githubSkill),
    'https://github.com/openai/skills/tree/main/skills/.curated',
    'GitHub skill 应保留外链'
  );

  console.log('skill UI regression 测试通过');
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
