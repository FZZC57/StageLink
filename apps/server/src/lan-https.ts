import { X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readConfig, root } from './config.js';
import { lanAddress } from './network.js';
import { startServer } from './start.js';

try {
  const config = readConfig();
  const host = lanAddress();
  const port = 3443;
  const publicBaseUrl = 'https://' + host + ':' + port;
  const directory = join(root, 'data', 'lan-https');
  const cert = readFileSync(join(directory, 'server.pem'));
  const certificate = new X509Certificate(cert);
  if (!certificate.checkIP(host)) {
    throw new Error('局域网证书未包含当前地址 ' + host + '，请按此地址重新签发证书。');
  }
  const now = Date.now();
  if (now < certificate.validFromDate.getTime() || now >= certificate.validToDate.getTime()) {
    throw new Error('局域网证书超出有效期，请核对系统时间或重新签发。');
  }
  const key = readFileSync(join(directory, 'server-key.pem'));
  await startServer(
    { ...config, host, port, publicBaseUrl, allowedOrigins: [publicBaseUrl], secure: true },
    { cert, key },
  );
  console.info('请在同一 Wi-Fi 上从上述 HTTPS 地址登录，生成岗位成员的邀请。');
} catch (error) {
  console.error(error instanceof Error ? error.message : '局域网 HTTPS 服务启动失败');
  process.exitCode = 1;
}
