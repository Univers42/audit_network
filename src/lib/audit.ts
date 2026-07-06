/**
 * audit.ts — the gateway pipeline.
 *
 * `canReach(a, b)` pushes a virtual packet through six validation gates and
 * returns an ordered result for every gate: pass / warn / fail / skip, a
 * one-sentence human explanation, and (where it helps) the binary math.
 * The packet is dropped at the FIRST failing gate — every gate after it is
 * reported as "skip", mirroring how a real stack gives up early.
 *
 * Status codes are deliberately fake-HTTP: they give each failure mode a
 * memorable name, NetPractice-flashcard style.
 */

import {
  parseIp,
  parseMaskAny,
  isValidMask,
  networkAddress,
  broadcastAddress,
  isUsableHost,
  prefixFromMask,
  ipToString,
  toBinary,
} from './net';

// ------------------------------------------------------------------ types

export type GateId = 'src-ip' | 'src-mask' | 'src-host' | 'dst-valid' | 'subnet' | 'gateway';

/** warn = the packet keeps moving but learned something (e.g. "needs a router"). */
export type GateStatus = 'pass' | 'warn' | 'fail' | 'skip';

export interface HostInput {
  ip: string;
  mask: string;
  /** Default gateway, optional — only consulted when the subnets differ. */
  gateway?: string;
}

export interface GateResult {
  id: GateId;
  status: GateStatus;
  /** One-sentence human explanation of what this gate decided and why. */
  detail: string;
  /** Preformatted binary-math lines ("show the math"). */
  math?: string[];
}

export interface AuditResult {
  gates: GateResult[];
  ok: boolean;
  /** True when delivery needed the router (different subnets, valid gateways). */
  routed: boolean;
  /** Fake-HTTP status, e.g. "200 REACHED", "403 DIFFERENT_SUBNET". */
  code: string;
  /** One-sentence overall verdict. */
  reason: string;
}

// ------------------------------------------------------- gate definitions

/**
 * Static teaching material per gate — rendered by the UI both as pipeline
 * nodes and as the expanded "rule" text when you click a gate.
 */
export const GATE_DEFS: ReadonlyArray<{
  id: GateId;
  num: number;
  short: string;
  title: string;
  rule: string;
}> = [
  {
    id: 'src-ip',
    num: 1,
    short: 'SRC IP',
    title: 'Source IP format',
    rule:
      'An IPv4 address is four octets (8-bit numbers), each 0–255, in dotted decimal. ' +
      'The console converts it to a single 32-bit integer — all the subnet math ' +
      'downstream happens on that one number.',
  },
  {
    id: 'src-mask',
    num: 2,
    short: 'SRC MASK',
    title: 'Source mask contiguous',
    rule:
      'A subnet mask must be an unbroken run of 1s followed by an unbroken run of 0s. ' +
      'The 1s cover the network part of an address, the 0s the host part. ' +
      '255.255.255.0 (/24) is valid; 255.0.255.0 has a gap, so it cannot split an ' +
      'address into "network" and "host" — it is meaningless.',
  },
  {
    id: 'src-host',
    num: 3,
    short: 'SRC HOST',
    title: 'Source is a usable host',
    rule:
      'Two addresses in every subnet are reserved: host bits all 0 is the network’s ' +
      'own name, host bits all 1 is broadcast. A machine must sit strictly between ' +
      'them (network+1 … broadcast−1). Assigning either reserved address is a classic ' +
      'NetPractice trap.',
  },
  {
    id: 'dst-valid',
    num: 4,
    short: 'DST CHECK',
    title: 'Destination IP / mask / host',
    rule:
      'The destination interface must clear the same three checks as the source: ' +
      'well-formed IP, contiguous mask, and a usable host address (not the network ' +
      'or broadcast address of its subnet).',
  },
  {
    id: 'subnet',
    num: 5,
    short: 'SUBNET',
    title: 'Same network?',
    rule:
      'Direct delivery works only when each side computes IP AND mask — for itself ' +
      'AND for the peer — and lands on the same network, in BOTH directions. If either ' +
      'host sees the other as foreign, traffic must leave the subnet through a router. ' +
      'This single AND operation is the heart of NetPractice.',
  },
  {
    id: 'gateway',
    num: 6,
    short: 'GATEWAY',
    title: 'Route via gateway',
    rule:
      'To cross subnets, each host hands the packet to its default gateway — a router ' +
      'interface that must itself be a valid, usable address INSIDE that host’s own ' +
      'subnet (otherwise the host cannot even reach its router). This console assumes ' +
      'the two gateways are the two interfaces of one router bridging the networks, ' +
      'like NetPractice’s simple two-interface router.',
  },
];

// ---------------------------------------------------------------- helpers

/** "ip AND mask = network" as three aligned math lines. */
function andMath(label: string, ip: number, mask: number): string[] {
  const net = networkAddress(ip, mask);
  return [
    `${label} ip    ${toBinary(ip)}  ${ipToString(ip)}`,
    `${label} mask  ${toBinary(mask)}  /${prefixFromMask(mask)}`,
    `${label} AND = ${toBinary(net)}  ${ipToString(net)}  <- network`,
  ];
}

/** Network + broadcast math for the usable-host gates. */
function hostMath(label: string, ip: number, mask: number): string[] {
  const net = networkAddress(ip, mask);
  const bcast = broadcastAddress(ip, mask);
  return [
    ...andMath(label, ip, mask),
    `${label} OR ~m ${toBinary(bcast)}  ${ipToString(bcast)}  <- broadcast`,
  ];
}

/** "192.168.1.0/24" display form. */
function netName(ip: number, mask: number): string {
  return `${ipToString(networkAddress(ip, mask))}/${prefixFromMask(mask)}`;
}

// ------------------------------------------------------------- the audit

/**
 * Push a packet from host A toward host B and report every gate's verdict.
 * (Named after the spec's `canReach`; the UI calls this "the audit".)
 */
export function canReach(a: HostInput, b: HostInput): AuditResult {
  const gates: GateResult[] = [];

  /** Seal the audit as a failure: mark all remaining gates skipped. */
  const dropped = (code: string, reason: string): AuditResult => {
    for (const def of GATE_DEFS.slice(gates.length)) {
      gates.push({
        id: def.id,
        status: 'skip',
        detail: 'Not evaluated — the packet was dropped at an earlier gate.',
      });
    }
    return { gates, ok: false, routed: false, code, reason };
  };

  // ---- Gate 1: source IP parses -----------------------------------------
  const aIp = parseIp(a.ip);
  if (aIp === null) {
    gates.push({
      id: 'src-ip',
      status: 'fail',
      detail: `"${a.ip.trim() || '(empty)'}" is not a valid IPv4 address — need four numbers 0–255 separated by dots.`,
    });
    return dropped('400 MALFORMED_SOURCE_IP', `Host A's address "${a.ip.trim()}" is not a valid IPv4 address.`);
  }
  gates.push({
    id: 'src-ip',
    status: 'pass',
    detail: `${ipToString(aIp)} is well-formed (32-bit value ${aIp}).`,
    math: [`A ip    ${toBinary(aIp)}  ${ipToString(aIp)}`],
  });

  // ---- Gate 2: source mask valid ----------------------------------------
  const aMaskRaw = parseMaskAny(a.mask);
  if (aMaskRaw === null) {
    gates.push({
      id: 'src-mask',
      status: 'fail',
      detail: `"${a.mask.trim() || '(empty)'}" is not a mask — use dotted decimal (255.255.255.0) or CIDR (/24).`,
    });
    return dropped('422 INVALID_SOURCE_MASK', `Host A's mask "${a.mask.trim()}" cannot be read as a subnet mask.`);
  }
  if (!isValidMask(aMaskRaw)) {
    gates.push({
      id: 'src-mask',
      status: 'fail',
      detail: `${ipToString(aMaskRaw)} is not a legal mask — its 1-bits are not contiguous, so it cannot split an address into network + host parts.`,
      math: [`A mask  ${toBinary(aMaskRaw)}  ${ipToString(aMaskRaw)}  <- gap in the 1s!`],
    });
    return dropped('422 INVALID_SOURCE_MASK', `Host A's mask ${ipToString(aMaskRaw)} has non-contiguous 1-bits.`);
  }
  const aMask = aMaskRaw;
  gates.push({
    id: 'src-mask',
    status: 'pass',
    detail: `${ipToString(aMask)} = /${prefixFromMask(aMask)} — an unbroken run of ${prefixFromMask(aMask)} ones. Valid.`,
    math: [`A mask  ${toBinary(aMask)}  ${ipToString(aMask)} (/${prefixFromMask(aMask)})`],
  });

  // ---- Gate 3: source is a usable host ----------------------------------
  const aNet = networkAddress(aIp, aMask);
  const aBcast = broadcastAddress(aIp, aMask);
  if (!isUsableHost(aIp, aMask)) {
    const why =
      prefixFromMask(aMask) >= 31
        ? `a /${prefixFromMask(aMask)} leaves ${32 - prefixFromMask(aMask)} host bit(s) — only the network and broadcast addresses exist, no room for hosts (classic rules).`
        : aIp === aNet
          ? `${ipToString(aIp)} IS the network address of ${netName(aIp, aMask)} (host bits all 0) — it names the subnet, no machine can use it.`
          : `${ipToString(aIp)} IS the broadcast address of ${netName(aIp, aMask)} (host bits all 1) — it means "everyone here", no machine can use it.`;
    gates.push({ id: 'src-host', status: 'fail', detail: why, math: hostMath('A', aIp, aMask) });
    return dropped(
      aIp === aNet ? '422 SOURCE_IS_NETWORK' : '422 SOURCE_IS_BROADCAST',
      `Host A's address is reserved: ${why}`,
    );
  }
  gates.push({
    id: 'src-host',
    status: 'pass',
    detail: `${ipToString(aIp)} sits strictly between network ${ipToString(aNet)} and broadcast ${ipToString(aBcast)} — a usable host.`,
    math: hostMath('A', aIp, aMask),
  });

  // ---- Gate 4: destination IP + mask + usable host -----------------------
  const bIp = parseIp(b.ip);
  if (bIp === null) {
    gates.push({
      id: 'dst-valid',
      status: 'fail',
      detail: `"${b.ip.trim() || '(empty)'}" is not a valid IPv4 address — need four numbers 0–255 separated by dots.`,
    });
    return dropped('400 MALFORMED_DEST_IP', `Host B's address "${b.ip.trim()}" is not a valid IPv4 address.`);
  }
  const bMaskRaw = parseMaskAny(b.mask);
  if (bMaskRaw === null) {
    gates.push({
      id: 'dst-valid',
      status: 'fail',
      detail: `"${b.mask.trim() || '(empty)'}" is not a mask — use dotted decimal (255.255.255.0) or CIDR (/24).`,
    });
    return dropped('422 INVALID_DEST_MASK', `Host B's mask "${b.mask.trim()}" cannot be read as a subnet mask.`);
  }
  if (!isValidMask(bMaskRaw)) {
    gates.push({
      id: 'dst-valid',
      status: 'fail',
      detail: `${ipToString(bMaskRaw)} is not a legal mask — its 1-bits are not contiguous.`,
      math: [`B mask  ${toBinary(bMaskRaw)}  ${ipToString(bMaskRaw)}  <- gap in the 1s!`],
    });
    return dropped('422 INVALID_DEST_MASK', `Host B's mask ${ipToString(bMaskRaw)} has non-contiguous 1-bits.`);
  }
  const bMask = bMaskRaw;
  const bNet = networkAddress(bIp, bMask);
  const bBcast = broadcastAddress(bIp, bMask);
  if (!isUsableHost(bIp, bMask)) {
    const why =
      prefixFromMask(bMask) >= 31
        ? `a /${prefixFromMask(bMask)} has no usable host addresses under classic rules.`
        : bIp === bNet
          ? `${ipToString(bIp)} IS the network address of ${netName(bIp, bMask)} — it names the subnet, no machine can use it.`
          : `${ipToString(bIp)} IS the broadcast address of ${netName(bIp, bMask)} — it means "everyone here", no machine can use it.`;
    gates.push({ id: 'dst-valid', status: 'fail', detail: why, math: hostMath('B', bIp, bMask) });
    return dropped(bIp === bNet ? '422 DEST_IS_NETWORK' : '422 DEST_IS_BROADCAST', `Host B's address is reserved: ${why}`);
  }
  gates.push({
    id: 'dst-valid',
    status: 'pass',
    detail: `${ipToString(bIp)}/${prefixFromMask(bMask)} is well-formed, the mask is contiguous, and the address sits between ${ipToString(bNet)} and ${ipToString(bBcast)}.`,
    math: hostMath('B', bIp, bMask),
  });

  // ---- Gate 5: same subnet? ----------------------------------------------
  // Direct delivery must work from BOTH viewpoints: A checks B against A's
  // mask, B checks A against B's mask. If they disagree (possible when the
  // masks differ) the reply path breaks, so we require a router.
  const subnetMath = [...andMath('A', aIp, aMask), '', ...andMath('B', bIp, bMask)];
  const bLocalToA = networkAddress(bIp, aMask) === aNet; // A believes B is on-link
  const aLocalToB = networkAddress(aIp, bMask) === bNet; // B believes A is on-link

  if (bLocalToA && aLocalToB) {
    gates.push({
      id: 'subnet',
      status: 'pass',
      detail: `Both interfaces agree: A and B are on ${netName(aIp, aMask)} — direct delivery, no router needed.`,
      math: [...subnetMath, '', `=> networks match: ${ipToString(aNet)}`],
    });
    gates.push({
      id: 'gateway',
      status: 'skip',
      detail: 'Not needed — both hosts share a subnet, the packet never touches a router.',
    });
    return {
      gates,
      ok: true,
      routed: false,
      code: '200 REACHED',
      reason: `Host A and Host B both sit on ${netName(aIp, aMask)} — the packet is delivered directly.`,
    };
  }

  const asymmetric = bLocalToA !== aLocalToB;
  gates.push({
    id: 'subnet',
    status: 'warn',
    detail: asymmetric
      ? `Asymmetric masks: ${bLocalToA ? 'A thinks B is local but B thinks A is foreign' : 'B thinks A is local but A thinks B is foreign'} — the reply would be dropped, so a router is required.`
      : `A is on ${netName(aIp, aMask)}, B is on ${netName(bIp, bMask)} — different subnets, direct delivery impossible. Trying the gateway route…`,
    math: [...subnetMath, '', `=> networks differ: ${ipToString(aNet)} vs ${ipToString(bNet)}`],
  });

  // ---- Gate 6: gateway / router path -------------------------------------
  const aGwText = a.gateway?.trim() ?? '';
  const bGwText = b.gateway?.trim() ?? '';
  if (!aGwText || !bGwText) {
    const who = !aGwText && !bGwText ? 'neither host has' : !aGwText ? 'Host A has no' : 'Host B has no';
    gates.push({
      id: 'gateway',
      status: 'fail',
      detail: `The subnets differ and ${who} default gateway configured — the packet has no route out of its network.`,
    });
    return dropped(
      '403 DIFFERENT_SUBNET',
      `${netName(aIp, aMask)} and ${netName(bIp, bMask)} are different networks and ${who} gateway — a router is required.`,
    );
  }

  /** Validate one host's gateway; returns an error sentence or null if fine. */
  const gatewayProblem = (
    label: string,
    gwText: string,
    hostIp: number,
    mask: number,
    net: number,
  ): { error: string; gw: number | null } | { error: null; gw: number } => {
    const gw = parseIp(gwText);
    if (gw === null) return { error: `Host ${label}'s gateway "${gwText}" is not a valid IPv4 address.`, gw: null };
    if (gw === hostIp) return { error: `Host ${label}'s gateway is the host itself (${gwText}) — a gateway must be a different machine (the router).`, gw };
    if (!isUsableHost(gw, mask))
      return { error: `Host ${label}'s gateway ${gwText} is the network or broadcast address of ${ipToString(net)}/${prefixFromMask(mask)} — a router interface must be a usable host address.`, gw };
    if (networkAddress(gw, mask) !== net)
      return { error: `Host ${label}'s gateway ${gwText} is on network ${netName(gw, mask)}, but Host ${label} lives on ${ipToString(net)}/${prefixFromMask(mask)} — a host can only reach a gateway inside its OWN subnet.`, gw };
    return { error: null, gw };
  };

  const gwA = gatewayProblem('A', aGwText, aIp, aMask, aNet);
  const gwB = gatewayProblem('B', bGwText, bIp, bMask, bNet);
  const gatewayFail = (problem: string): AuditResult => {
    const gwMath: string[] = [];
    if (gwA.gw !== null) gwMath.push(...andMath('A.gw', gwA.gw, aMask));
    if (gwB.gw !== null) {
      if (gwMath.length) gwMath.push('');
      gwMath.push(...andMath('B.gw', gwB.gw, bMask));
    }
    gates.push({ id: 'gateway', status: 'fail', detail: problem, math: gwMath.length ? gwMath : undefined });
    return dropped('502 BAD_GATEWAY', problem);
  };
  if (gwA.error !== null) return gatewayFail(gwA.error);
  if (gwB.error !== null) return gatewayFail(gwB.error);

  gates.push({
    id: 'gateway',
    status: 'pass',
    detail:
      `A hands the packet to ${aGwText} (on-link in ${netName(aIp, aMask)}); the router forwards it into ` +
      `${netName(bIp, bMask)}; B replies through ${bGwText}. Round trip complete.`,
    math: [...andMath('A.gw', gwA.gw, aMask), '', ...andMath('B.gw', gwB.gw, bMask)],
  });
  return {
    gates,
    ok: true,
    routed: true,
    code: '200 REACHED',
    reason: `Different networks (${netName(aIp, aMask)} vs ${netName(bIp, bMask)}) bridged by the router — delivered via the gateways.`,
  };
}
