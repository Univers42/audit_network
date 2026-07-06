import { describe, expect, it } from 'vitest';
import { canReach, GATE_DEFS, type GateId } from './audit';
import { PRESETS } from './presets';

const preset = (id: string) => {
  const p = PRESETS.find((p) => p.id === id);
  if (!p) throw new Error(`no preset ${id}`);
  return p;
};
const gate = (r: ReturnType<typeof canReach>, id: GateId) => r.gates.find((g) => g.id === id)!;

describe('canReach — pipeline shape', () => {
  it('always returns all six gates, in pipeline order', () => {
    const r = canReach({ ip: 'garbage', mask: '/24' }, { ip: '1.2.3.4', mask: '/24' });
    expect(r.gates.map((g) => g.id)).toEqual(GATE_DEFS.map((d) => d.id));
  });
  it('marks every gate after the first failure as skipped', () => {
    const r = canReach({ ip: '192.168.1.10', mask: '255.0.255.0' }, { ip: '192.168.1.20', mask: '/24' });
    expect(gate(r, 'src-mask').status).toBe('fail');
    for (const id of ['src-host', 'dst-valid', 'subnet', 'gateway'] as const) {
      expect(gate(r, id).status).toBe('skip');
    }
  });
});

describe('canReach — happy paths', () => {
  it('delivers directly on the same subnet (preset: direct-ok)', () => {
    const { a, b } = preset('direct-ok');
    const r = canReach(a, b);
    expect(r.ok).toBe(true);
    expect(r.routed).toBe(false);
    expect(r.code).toBe('200 REACHED');
    expect(gate(r, 'subnet').status).toBe('pass');
    expect(gate(r, 'gateway').status).toBe('skip'); // router never touched
  });
  it('routes across subnets with valid gateways (preset: routed-ok)', () => {
    const { a, b } = preset('routed-ok');
    const r = canReach(a, b);
    expect(r.ok).toBe(true);
    expect(r.routed).toBe(true);
    expect(r.code).toBe('200 REACHED');
    expect(gate(r, 'subnet').status).toBe('warn'); // "needs routing" is a note, not a drop
    expect(gate(r, 'gateway').status).toBe('pass');
  });
  it('allows different masks when both directions still agree (/24 host with /25 peer in the low half)', () => {
    // A(.10) checks B(.100) against /24 -> 192.168.1.0, its own network: local.
    // B(.100) checks A(.10) against /25 -> 192.168.1.0, its own network: local.
    // Both sides agree, so direct delivery works even though the masks differ.
    const r = canReach({ ip: '192.168.1.10', mask: '/24' }, { ip: '192.168.1.100', mask: '/25' });
    expect(r.ok).toBe(true);
    expect(r.routed).toBe(false);
  });
});

describe('canReach — failure modes (one per preset)', () => {
  it('400 on malformed source IP', () => {
    const r = canReach({ ip: '999.1.1.1', mask: '/24' }, { ip: '1.2.3.4', mask: '/24' });
    expect(r.code).toBe('400 MALFORMED_SOURCE_IP');
    expect(gate(r, 'src-ip').status).toBe('fail');
  });
  it('422 on a non-contiguous mask (preset: bad-mask)', () => {
    const { a, b } = preset('bad-mask');
    const r = canReach(a, b);
    expect(r.code).toBe('422 INVALID_SOURCE_MASK');
    expect(gate(r, 'src-mask').detail).toContain('contiguous');
  });
  it('422 when the source IP is the network address (preset: network-addr)', () => {
    const { a, b } = preset('network-addr');
    const r = canReach(a, b);
    expect(r.code).toBe('422 SOURCE_IS_NETWORK');
  });
  it('422 when the destination IP is the broadcast address (preset: broadcast-addr)', () => {
    const { a, b } = preset('broadcast-addr');
    const r = canReach(a, b);
    expect(r.code).toBe('422 DEST_IS_BROADCAST');
    expect(gate(r, 'dst-valid').status).toBe('fail');
  });
  it('403 when subnets differ and no gateway is set (preset: no-route)', () => {
    const { a, b } = preset('no-route');
    const r = canReach(a, b);
    expect(r.code).toBe('403 DIFFERENT_SUBNET');
    expect(gate(r, 'subnet').status).toBe('warn');
    expect(gate(r, 'gateway').status).toBe('fail');
  });
  it('403 in the /30 trap: adjacent-looking IPs, different subnets (preset: slash30-trap)', () => {
    const { a, b } = preset('slash30-trap');
    const r = canReach(a, b);
    expect(r.ok).toBe(false);
    expect(r.code).toBe('403 DIFFERENT_SUBNET');
    expect(gate(r, 'subnet').detail).toContain('104.96.23.0/30');
    expect(gate(r, 'subnet').detail).toContain('104.96.23.4/30');
  });
  it('502 when a gateway is off-link (preset: bad-gateway)', () => {
    const { a, b } = preset('bad-gateway');
    const r = canReach(a, b);
    expect(r.code).toBe('502 BAD_GATEWAY');
    expect(gate(r, 'gateway').detail).toContain('OWN subnet');
  });
  it('502 when a gateway is the broadcast address of its subnet', () => {
    const r = canReach(
      { ip: '10.0.1.10', mask: '/24', gateway: '10.0.1.255' },
      { ip: '10.0.2.20', mask: '/24', gateway: '10.0.2.254' },
    );
    expect(r.code).toBe('502 BAD_GATEWAY');
  });
  it('502 when a gateway is the host itself', () => {
    const r = canReach(
      { ip: '10.0.1.10', mask: '/24', gateway: '10.0.1.10' },
      { ip: '10.0.2.20', mask: '/24', gateway: '10.0.2.254' },
    );
    expect(r.code).toBe('502 BAD_GATEWAY');
    expect(gate(r, 'gateway').detail).toContain('host itself');
  });
  it('403 with asymmetric masks where one side sees the other as foreign', () => {
    // A: 192.168.1.10/24 thinks .200 is local; B: 192.168.1.200/25 lives on
    // 192.168.1.128/25 and thinks .10 (in .0/25) is foreign — replies would drop.
    const r = canReach({ ip: '192.168.1.10', mask: '/24' }, { ip: '192.168.1.200', mask: '/25' });
    expect(r.ok).toBe(false);
    expect(gate(r, 'subnet').status).toBe('warn');
    expect(gate(r, 'subnet').detail).toContain('Asymmetric');
  });
});

describe('canReach — every gate result carries a human sentence', () => {
  it('non-skip gates always explain themselves', () => {
    for (const p of PRESETS) {
      const r = canReach(p.a, p.b);
      for (const g of r.gates) {
        expect(g.detail.length, `${p.id} / ${g.id}`).toBeGreaterThan(10);
      }
    }
  });
});
