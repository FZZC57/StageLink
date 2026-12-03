import type { NetworkInterfaceInfo } from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Config } from '../../apps/server/src/config.js';
import { lanConfig } from '../../apps/server/src/network.js';

// 地址、网卡和配置均为虚构测试数据，不代表已完成手机真机联网验证。
const config: Config = {
  host: '127.0.0.1',
  port: 4321,
  publicBaseUrl: 'http://localhost:4321',
  allowedOrigins: ['http://localhost:4321', 'http://stage.example:4321'],
  secure: false,
  databasePath: ':memory:',
  webRoot: '/unused-test-web-root',
  syncIntervalMs: 30000,
  heartbeatMs: 15000,
  heartbeatTimeoutMs: 45000,
  sessionTtlMs: 43200000,
  inviteTtlMs: 1800000,
};

function address(ip: string, family: 'IPv4' | 4 = 'IPv4', internal = false): NetworkInterfaceInfo {
  return {
    address: ip,
    netmask: '255.255.255.0',
    // Node 不同版本曾分别用字符串或数字报告 IPv4；保留传入的运行时值。
    family: family as 'IPv4',
    mac: '00:00:00:00:00:00',
    internal,
    cidr: ip + '/24',
  };
}

describe('手机局域网模式的地址选择与来源配置', () => {
  beforeEach(() => vi.stubEnv('LAN_IP', ''));
  afterEach(() => vi.unstubAllEnvs());

  it.each(['IPv4', 4] as const)('自动采用唯一私网 IPv4，兼容 family=%s', (family) => {
    const result = lanConfig(config, { en0: [address('192.168.8.24', family)] });
    expect(result).toEqual({
      ...config,
      host: '0.0.0.0',
      publicBaseUrl: 'http://192.168.8.24:4321',
      allowedOrigins: [...config.allowedOrigins, 'http://192.168.8.24:4321', 'http://127.0.0.1:4321'],
    });
    expect(config.host).toBe('127.0.0.1');
    expect(config.allowedOrigins).toEqual(['http://localhost:4321', 'http://stage.example:4321']);
  });

  it.each([
    '10.0.0.1',
    '10.255.255.254',
    '172.16.0.1',
    '172.31.255.254',
    '192.168.0.1',
    '192.168.255.254',
  ])('RFC1918 私网范围内的 %s 可用于手机入口', (ip) => {
    expect(lanConfig(config, { Ethernet: [address(ip)] }).publicBaseUrl).toBe('http://' + ip + ':4321');
  });

  it('忽略 IPv6、回环、内部地址、VPN 和虚拟接口，不把它们算作歧义候选', () => {
    const excludedNames = [
      'lo0',
      'tun0',
      'tap0',
      'utun8',
      'docker0',
      'veth2',
      'vmnet1',
      'bridge0',
      'awdl0',
      'llw0',
    ];
    const interfaces = Object.fromEntries(
      excludedNames.map((name, i) => [name, [address('10.10.0.' + (i + 1))]]),
    );
    expect(
      lanConfig(config, {
        ...interfaces,
        en0: [
          address('192.168.8.24'),
          { ...address('fe80::1'), family: 'IPv6', scopeid: 1 },
          address('127.0.0.1'),
          address('192.168.8.25', 'IPv4', true),
        ],
        en1: undefined,
      }).publicBaseUrl,
    ).toBe('http://192.168.8.24:4321');
  });

  it('拒绝无私网地址的机器，不把公网、链路本地或 RFC1918 邻接网段当作局域网', () => {
    for (const ip of [
      '8.8.8.8',
      '172.15.255.254',
      '172.32.0.1',
      '192.167.255.254',
      '192.169.0.1',
      '100.64.0.1',
      '169.254.10.2',
      '127.0.0.1',
    ]) {
      expect(() => lanConfig(config, { en0: [address(ip)] })).toThrow();
    }
    expect(() => lanConfig(config, {})).toThrow();
  });

  it('多个可用地址时要求选择 LAN_IP，不能猜测手机所在网络', () => {
    const interfaces = { en0: [address('192.168.8.24')], en1: [address('10.1.2.3')] };
    expect(() => lanConfig(config, interfaces)).toThrow(/LAN_IP/);
    expect(lanConfig(config, interfaces, '10.1.2.3').publicBaseUrl).toBe('http://10.1.2.3:4321');
    vi.stubEnv('LAN_IP', '192.168.8.24');
    expect(lanConfig(config, interfaces).publicBaseUrl).toBe('http://192.168.8.24:4321');
  });

  it('Windows 的 Local Area Connection 可用于局域网启动', () => {
    expect(
      lanConfig(config, { 'Local Area Connection': [address('192.168.8.24')] }).publicBaseUrl,
    ).toBe('http://192.168.8.24:4321');
  });

  it('显式 LAN_IP 也必须属于本机非虚拟接口的可用私网地址', () => {
    const interfaces = {
      en0: [address('192.168.8.24'), address('8.8.8.8'), address('192.168.8.25', 'IPv4', true)],
      utun8: [address('10.9.0.2')],
    };
    for (const ip of ['192.168.8.99', '10.9.0.2', '8.8.8.8', '192.168.8.25', '127.0.0.1', 'not-an-ip']) {
      expect(() => lanConfig(config, interfaces, ip)).toThrow();
    }
  });

  it('来源只加入三个精确地址，保留原有授权并去重', () => {
    const result = lanConfig(
      {
        ...config,
        allowedOrigins: [
          'http://stage.example:4321',
          'http://192.168.8.24:4321',
          'http://127.0.0.1:4321',
          'http://localhost:4321',
        ],
      },
      { en0: [address('192.168.8.24')] },
    );
    expect(new Set(result.allowedOrigins)).toEqual(
      new Set([
        'http://stage.example:4321',
        'http://192.168.8.24:4321',
        'http://127.0.0.1:4321',
        'http://localhost:4321',
      ]),
    );
    expect(result.allowedOrigins).toHaveLength(4);
    expect(result.allowedOrigins.some((origin) => origin.includes('*'))).toBe(false);
  });

  it('生产 HTTPS 配置拒绝切换到明文 LAN 模式', () => {
    expect(() =>
      lanConfig(
        { ...config, secure: true, publicBaseUrl: 'https://stage.example' },
        { en0: [address('192.168.8.24')] },
      ),
    ).toThrow();
  });
});
