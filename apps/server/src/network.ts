import { networkInterfaces, type NetworkInterfaceInfo } from 'node:os';
import { isIP } from 'node:net';
import type { Config } from './config.js';

function privateIPv4(address: string) {
  if (isIP(address) !== 4) return false;
  const [first, second] = address.split('.').map(Number);
  return (
    first === 10 || (first === 172 && second >= 16 && second <= 31) || (first === 192 && second === 168)
  );
}

export function lanConfig(
  config: Config,
  interfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces(),
  preferredIp = process.env.LAN_IP,
): Config {
  if (config.secure) throw new Error('生产环境请使用 HTTPS 部署和 npm start，不能使用局域网 HTTP 模式');
  const origin = 'http://' + lanAddress(interfaces, preferredIp) + ':' + config.port;
  return {
    ...config,
    host: '0.0.0.0',
    publicBaseUrl: origin,
    allowedOrigins: [
      ...new Set([
        ...config.allowedOrigins,
        origin,
        'http://localhost:' + config.port,
        'http://127.0.0.1:' + config.port,
      ]),
    ],
  };
}

export function lanAddress(
  interfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces(),
  preferredIp = process.env.LAN_IP,
) {
  const addresses = new Set<string>();
  for (const [name, entries] of Object.entries(interfaces)) {
    if (
      /^(lo\d*$|tun|tap|utun|docker|veth|vmnet|bridge|awdl|llw|wg|tailscale|zt|ppp|ipsec|vEthernet)/i.test(
        name,
      )
    )
      continue;
    for (const entry of entries ?? []) {
      if (
        !entry.internal &&
        ['IPv4', '4'].includes(String(entry.family)) &&
        privateIPv4(entry.address)
      ) {
        addresses.add(entry.address);
      }
    }
  }
  const candidates = [...addresses].sort();
  const requested = preferredIp?.trim() || undefined;
  if (requested && !addresses.has(requested)) {
    throw new Error(
      'LAN_IP 必须是本机当前可用网卡的私有 IPv4 地址，可选：' + (candidates.join('、') || '未检测到'),
    );
  }
  if (!requested && candidates.length !== 1) {
    throw new Error(
      candidates.length === 0
        ? '未检测到可用的局域网 IPv4，请先连接 Wi-Fi 或有线网络，再运行 npm run start:lan'
        : '检测到多个局域网地址，请设置 LAN_IP 选择手机所在网络：' + candidates.join('、'),
    );
  }
  return requested ?? candidates[0];
}
