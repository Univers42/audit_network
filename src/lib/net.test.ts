import { describe, expect, it } from 'vitest';
import {
  parseIp,
  parseMask,
  parseMaskAny,
  maskFromPrefix,
  prefixFromMask,
  isValidMask,
  networkAddress,
  broadcastAddress,
  isUsableHost,
  sameSubnet,
  hostRange,
  ipToString,
  toBinary,
} from './net';

const ip = (s: string) => parseIp(s)!; // test shorthand — inputs below are known-valid

describe('parseIp', () => {
  it('parses a dotted quad to a 32-bit unsigned integer', () => {
    expect(parseIp('192.168.1.10')).toBe(0xc0a8010a);
    expect(parseIp('0.0.0.0')).toBe(0);
    expect(parseIp('255.255.255.255')).toBe(0xffffffff);
  });
  it('tolerates surrounding whitespace', () => {
    expect(parseIp('  10.0.0.1 ')).toBe(0x0a000001);
  });
  it('rejects octets over 255', () => {
    expect(parseIp('256.0.0.1')).toBeNull();
    expect(parseIp('1.2.3.999')).toBeNull();
  });
  it('rejects wrong shapes', () => {
    expect(parseIp('1.2.3')).toBeNull();
    expect(parseIp('1.2.3.4.5')).toBeNull();
    expect(parseIp('a.b.c.d')).toBeNull();
    expect(parseIp('')).toBeNull();
    expect(parseIp('192.168.1.-1')).toBeNull();
  });
});

describe('parseMask / parseMaskAny', () => {
  it('accepts dotted-decimal masks', () => {
    expect(parseMask('255.255.255.0')).toBe(0xffffff00);
    expect(parseMask('255.255.255.252')).toBe(0xfffffffc);
  });
  it('accepts CIDR with or without the slash', () => {
    expect(parseMask('/24')).toBe(0xffffff00);
    expect(parseMask('24')).toBe(0xffffff00);
    expect(parseMask('/0')).toBe(0);
    expect(parseMask('/32')).toBe(0xffffffff);
  });
  it('rejects prefixes over 32 and garbage', () => {
    expect(parseMask('/33')).toBeNull();
    expect(parseMask('mask')).toBeNull();
  });
  it('strict parseMask rejects non-contiguous masks, parseMaskAny keeps them for diagnosis', () => {
    expect(parseMask('255.0.255.0')).toBeNull();
    expect(parseMaskAny('255.0.255.0')).toBe(0xff00ff00);
  });
});

describe('mask <-> prefix', () => {
  it('round-trips every prefix 0..32', () => {
    for (let p = 0; p <= 32; p++) {
      expect(prefixFromMask(maskFromPrefix(p))).toBe(p);
    }
  });
});

describe('isValidMask', () => {
  it('accepts contiguous masks', () => {
    expect(isValidMask(0xffffff00)).toBe(true); // /24
    expect(isValidMask(0xffffffff)).toBe(true); // /32
    expect(isValidMask(0)).toBe(true); // /0
    expect(isValidMask(0x80000000)).toBe(true); // /1
  });
  it('rejects masks with gaps in the 1-bits', () => {
    expect(isValidMask(0xff00ff00)).toBe(false); // 255.0.255.0
    expect(isValidMask(0x00ffffff)).toBe(false); // 0.255.255.255 (1s not leading)
    expect(isValidMask(0xfffffffd)).toBe(false); // ...11111101
  });
});

describe('network / broadcast', () => {
  it('computes IP AND mask', () => {
    expect(ipToString(networkAddress(ip('192.168.1.10'), maskFromPrefix(24)))).toBe('192.168.1.0');
    expect(ipToString(networkAddress(ip('104.96.23.5'), maskFromPrefix(30)))).toBe('104.96.23.4');
  });
  it('computes network OR NOT-mask', () => {
    expect(ipToString(broadcastAddress(ip('192.168.1.10'), maskFromPrefix(24)))).toBe('192.168.1.255');
    expect(ipToString(broadcastAddress(ip('104.96.23.1'), maskFromPrefix(30)))).toBe('104.96.23.3');
  });
  it('stays unsigned for high addresses (the JS sign-bit trap)', () => {
    expect(networkAddress(ip('211.191.0.75'), maskFromPrefix(24))).toBeGreaterThan(0);
    expect(ipToString(networkAddress(ip('211.191.0.75'), maskFromPrefix(24)))).toBe('211.191.0.0');
  });
});

describe('isUsableHost', () => {
  const m24 = maskFromPrefix(24);
  it('accepts an ordinary host', () => {
    expect(isUsableHost(ip('192.168.1.10'), m24)).toBe(true);
    expect(isUsableHost(ip('192.168.1.1'), m24)).toBe(true); // first usable
    expect(isUsableHost(ip('192.168.1.254'), m24)).toBe(true); // last usable
  });
  it('rejects the network address', () => {
    expect(isUsableHost(ip('192.168.1.0'), m24)).toBe(false);
  });
  it('rejects the broadcast address', () => {
    expect(isUsableHost(ip('192.168.1.255'), m24)).toBe(false);
  });
  it('rejects everything under /31 and /32 (classic rules)', () => {
    expect(isUsableHost(ip('10.0.0.0'), maskFromPrefix(31))).toBe(false);
    expect(isUsableHost(ip('10.0.0.1'), maskFromPrefix(31))).toBe(false);
    expect(isUsableHost(ip('10.0.0.1'), maskFromPrefix(32))).toBe(false);
  });
});

describe('sameSubnet', () => {
  it('matches when IP AND mask agrees', () => {
    expect(sameSubnet(ip('192.168.1.10'), ip('192.168.1.200'), maskFromPrefix(24))).toBe(true);
  });
  it('the /30 trap: neighbours 4 apart are in different subnets', () => {
    const m30 = maskFromPrefix(30);
    expect(sameSubnet(ip('104.96.23.1'), ip('104.96.23.5'), m30)).toBe(false);
    // ...but the same two IPs under /24 share a subnet — the mask decides everything
    expect(sameSubnet(ip('104.96.23.1'), ip('104.96.23.5'), maskFromPrefix(24))).toBe(true);
  });
});

describe('hostRange', () => {
  it('reports first/last usable and count for a /24', () => {
    const r = hostRange(ip('192.168.1.10'), maskFromPrefix(24))!;
    expect(ipToString(r.first)).toBe('192.168.1.1');
    expect(ipToString(r.last)).toBe('192.168.1.254');
    expect(r.count).toBe(254);
  });
  it('a /30 holds exactly 2 hosts', () => {
    const r = hostRange(ip('104.96.23.1'), maskFromPrefix(30))!;
    expect(ipToString(r.first)).toBe('104.96.23.1');
    expect(ipToString(r.last)).toBe('104.96.23.2');
    expect(r.count).toBe(2);
  });
  it('returns null for /31 and /32', () => {
    expect(hostRange(ip('10.0.0.1'), maskFromPrefix(31))).toBeNull();
    expect(hostRange(ip('10.0.0.1'), maskFromPrefix(32))).toBeNull();
  });
});

describe('formatting', () => {
  it('round-trips ip <-> string', () => {
    for (const s of ['0.0.0.0', '10.0.0.1', '192.168.1.10', '255.255.255.255']) {
      expect(ipToString(parseIp(s)!)).toBe(s);
    }
  });
  it('renders dotted binary', () => {
    expect(toBinary(ip('192.168.1.10'))).toBe('11000000.10101000.00000001.00001010');
    expect(toBinary(maskFromPrefix(24))).toBe('11111111.11111111.11111111.00000000');
  });
});
