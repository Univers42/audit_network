/**
 * presets.ts — canned NetPractice-style scenarios, one per failure mode
 * (plus the happy paths). Each preset is a flashcard: load it, watch where
 * the packet dies, read the rule.
 */

import type { HostInput } from './audit';

export interface Preset {
  id: string;
  label: string;
  /** What this scenario teaches — shown as the button's tooltip. */
  hint: string;
  a: HostInput;
  b: HostInput;
}

export const PRESETS: readonly Preset[] = [
  {
    id: 'direct-ok',
    label: 'same subnet · OK',
    hint: 'Both hosts on 192.168.1.0/24 — IP AND mask matches, direct delivery.',
    a: { ip: '192.168.1.10', mask: '255.255.255.0' },
    b: { ip: '192.168.1.20', mask: '/24' },
  },
  {
    id: 'routed-ok',
    label: 'via router · OK',
    hint: 'Different /24s, each host has an on-link gateway — the router bridges them.',
    a: { ip: '10.0.1.10', mask: '/24', gateway: '10.0.1.254' },
    b: { ip: '10.0.2.20', mask: '/24', gateway: '10.0.2.254' },
  },
  {
    id: 'no-route',
    label: 'no gateway · 403',
    hint: 'Different subnets and no gateway configured — the packet has no way out.',
    a: { ip: '104.96.23.7', mask: '/24' },
    b: { ip: '211.191.0.75', mask: '/24' },
  },
  {
    id: 'bad-mask',
    label: 'broken mask · 422',
    hint: '255.0.255.0 has a gap in its 1-bits — not a legal mask.',
    a: { ip: '192.168.1.10', mask: '255.0.255.0' },
    b: { ip: '192.168.1.20', mask: '/24' },
  },
  {
    id: 'network-addr',
    label: 'IP = network · 422',
    hint: '192.168.1.0/24 is the subnet’s own name (host bits all 0) — no machine can use it.',
    a: { ip: '192.168.1.0', mask: '/24' },
    b: { ip: '192.168.1.20', mask: '/24' },
  },
  {
    id: 'broadcast-addr',
    label: 'IP = broadcast · 422',
    hint: '192.168.1.255/24 has host bits all 1 — it means "everyone", not a host.',
    a: { ip: '192.168.1.10', mask: '/24' },
    b: { ip: '192.168.1.255', mask: '/24' },
  },
  {
    id: 'slash30-trap',
    label: '/30 trap · 403',
    hint: '.1 and .5 look adjacent, but /30 makes 4-address subnets: .0–.3 and .4–.7 differ.',
    a: { ip: '104.96.23.1', mask: '/30' },
    b: { ip: '104.96.23.5', mask: '/30' },
  },
  {
    id: 'bad-gateway',
    label: 'off-link gateway · 502',
    hint: 'Host A’s gateway is not inside A’s own subnet — A can’t even reach its router.',
    a: { ip: '10.0.1.10', mask: '/24', gateway: '10.0.9.254' },
    b: { ip: '10.0.2.20', mask: '/24', gateway: '10.0.2.254' },
  },
] as const;
