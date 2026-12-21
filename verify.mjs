import { existsSync } from 'node:fs';
// Each test run owns one temporary loopback listener. Never leave a long-lived
// command in the editor, or reuse the user's running reader or browser storage.
import { once } from 'node:events';

const suites = {
  all: [
    'provider-check',
    ...(existsSync('models/qwen.gguf') ? ['check', 'flows'] : []),
    'math-check',
    'profile-check',
    'image-check',
    'shortcut-check',
    'attachment-check',
    'workspace-check',
    'migration-check',
  ],
  workspace: ['provider-check', 'workspace-check', 'migration-check'],
  analysis: ['full-analysis-check'],
  math: ['math-check'],
  profile: ['profile-check'],
  image: ['image-check'],
  shortcuts: ['shortcut-check'],
  attachments: ['attachment-check'],
};
const name = process.argv[2] || 'all';
if (name === 'analysis' && !existsSync('models/qwen.gguf'))
  throw Error('请先按 README 安装 models/qwen.gguf。');
if (!Object.hasOwn(suites, name)) throw Error('未知测试组。');
process.env.PDF_PORT = '0';
const { server } = await import('./server.mjs');
if (!server.listening) await once(server, 'listening');
process.env.PDF_PORT = String(server.address().port);
try {
  for (const check of suites[name]) await import('./' + check + '.mjs');
} finally {
  const closed = once(server, 'close');
  server.close();
  server.closeAllConnections();
  await closed;
  console.log('本次测试服务已关闭。');
}
