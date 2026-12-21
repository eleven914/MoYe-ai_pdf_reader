import { spawn } from 'node:child_process';
import { once } from 'node:events';
const url = 'http://127.0.0.1:' + Number(process.env.PDF_PORT || 17836);
async function running() {
  let res;
  try {
    res = await fetch(url + '/status', { signal: AbortSignal.timeout(1500) });
  } catch {
    return false;
  }
  if (!res.ok || (await res.json()).app !== 'moye')
    throw Error('该端口已被其他应用占用，可修改 PDF_PORT 后重试。');
  return true;
}
if (!(await running())) {
  const { server } = await import('./server.mjs');
  if (!server.listening) await once(server, 'listening');
  if (!(await running())) throw Error('无法启动阅读器。');
  console.log('阅读期间请保留这个窗口。关闭此窗口或按 Ctrl+C 可停止服务。');
}
console.log('打开阅读器', url);
if (!process.env.PDF_NO_OPEN)
  spawn('explorer.exe', [url], { stdio: 'ignore', windowsHide: true }).on('error', () =>
    console.log('请手动访问上面的地址。'),
  );
