/**
 * console.ts — client-side controller for the Packet Gateway console.
 *
 * All networking decisions come from src/lib (pure, unit-tested). This file
 * only reads the inputs, runs the audit, and choreographs the pipeline:
 * move packet -> scan gate -> light it green/amber/red -> continue or drop.
 * With prefers-reduced-motion the same final state is applied instantly.
 */

import { canReach, GATE_DEFS, type AuditResult, type GateId, type GateStatus } from '../lib/audit';
import { PRESETS } from '../lib/presets';
import {
  parseIp,
  parseMaskAny,
  isValidMask,
  networkAddress,
  broadcastAddress,
  prefixFromMask,
  ipToString,
  toBinary,
  hostRange,
} from '../lib/net';

type Side = 'a' | 'b';

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

const els = {
  form: $<HTMLFormElement>('console-form'),
  packet: $('packet'),
  packetCore: $('packet-core'),
  banner: $('banner'),
  bannerCode: $('banner-code'),
  bannerReason: $('banner-reason'),
  detail: $('gate-detail'),
  detailTitle: $('detail-title'),
  detailStatus: $('detail-status'),
  detailRule: $('detail-rule'),
  detailVerdict: $('detail-verdict'),
  detailMath: $<HTMLPreElement>('detail-math'),
  mathToggle: $<HTMLInputElement>('show-math'),
  mathStrip: $<HTMLPreElement>('math-strip'),
  nodeA: $('node-a'),
  nodeB: $('node-b'),
};

const input = (side: Side, field: 'ip' | 'mask' | 'gw') => $<HTMLInputElement>(`${side}-${field}`);
const gateEl = (id: GateId) => $(`gate-${id}`);

const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const STATUS_LABEL: Record<GateStatus, string> = { pass: 'PASS', warn: 'ROUTE', fail: 'BLOCKED', skip: 'SKIPPED' };

let lastResult: AuditResult | null = null;
let openGate: GateId | null = null;
/** Monotonic token: bumping it makes any in-flight animation loop bail out. */
let runToken = 0;
/** The element the packet currently sits on (for resize repositioning). */
let anchor: HTMLElement;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const readHost = (side: Side) => ({
  ip: input(side, 'ip').value,
  mask: input(side, 'mask').value,
  gateway: input(side, 'gw').value,
});

// ------------------------------------------------------------ packet motion

function packetX(el: HTMLElement): number {
  // Nodes and packet are direct children of the (position:relative) pipeline,
  // so offsetLeft is already in pipeline coordinates.
  return el.offsetLeft + el.offsetWidth / 2 - els.packet.offsetWidth / 2;
}

function placePacket(el: HTMLElement): void {
  anchor = el;
  els.packet.style.transition = 'none';
  els.packet.style.transform = `translateX(${packetX(el)}px)`;
}

async function glideTo(el: HTMLElement, speed = 1): Promise<void> {
  const dist = Math.abs(packetX(el) - packetX(anchor));
  anchor = el;
  const duration = Math.min(900, Math.max(220, dist * 1.4)) / speed;
  els.packet.style.transition = `transform ${duration}ms cubic-bezier(0.45, 0, 0.25, 1)`;
  els.packet.style.transform = `translateX(${packetX(el)}px)`;
  await sleep(duration + 40);
}

// ------------------------------------------------------------- visual state

function resetVisuals(): void {
  for (const def of GATE_DEFS) {
    gateEl(def.id).classList.remove('pass', 'warn', 'fail', 'skip', 'scanning');
  }
  els.nodeA.classList.remove('reached');
  els.nodeB.classList.remove('reached');
  els.packetCore.classList.remove('dropped');
  els.packet.classList.remove('reply');
}

function setBanner(kind: 'idle' | 'running' | 'ok' | 'fail', code: string, reason: string): void {
  els.banner.classList.remove('idle', 'running', 'ok', 'fail');
  els.banner.classList.add(kind);
  els.bannerCode.textContent = code;
  els.bannerReason.textContent = reason;
}

function bannerFromResult(r: AuditResult): void {
  setBanner(r.ok ? 'ok' : 'fail', `PKT/1.0 ${r.code}`, r.reason);
}

function markSkipped(r: AuditResult): void {
  for (const g of r.gates) {
    if (g.status === 'skip') gateEl(g.id).classList.add('skip');
  }
}

// ----------------------------------------------------------------- the run

async function runAudit(): Promise<void> {
  const my = ++runToken;
  const alive = () => my === runToken;

  const result = canReach(readHost('a'), readHost('b'));
  lastResult = result;
  resetVisuals();
  renderDetail();

  if (reduceMotion.matches) {
    // Instant, non-animated fallback: same information, zero motion.
    for (const g of result.gates) gateEl(g.id).classList.add(g.status);
    const failed = result.gates.find((g) => g.status === 'fail');
    placePacket(failed ? gateEl(failed.id) : els.nodeA);
    els.packetCore.classList.toggle('dropped', !result.ok);
    if (result.ok) {
      els.nodeA.classList.add('reached');
      els.nodeB.classList.add('reached');
    }
    bannerFromResult(result);
    renderDetail();
    return;
  }

  setBanner('running', 'PKT/1.0 ··· IN FLIGHT', 'packet traversing the gateway pipeline…');
  placePacket(els.nodeA);
  await sleep(180);
  if (!alive()) return;

  for (const g of result.gates) {
    if (g.status === 'skip') break; // pipeline done early (direct delivery skips the router)
    const el = gateEl(g.id);
    await glideTo(el);
    if (!alive()) return;
    el.classList.add('scanning');
    await sleep(430);
    if (!alive()) return;
    el.classList.remove('scanning');
    el.classList.add(g.status);
    renderDetail();
    if (g.status === 'fail') {
      markSkipped(result);
      els.packetCore.classList.add('dropped');
      bannerFromResult(result);
      return;
    }
    await sleep(90);
    if (!alive()) return;
  }

  markSkipped(result);
  await glideTo(els.nodeB);
  if (!alive()) return;
  els.nodeB.classList.add('reached');
  await sleep(320);
  if (!alive()) return;

  // NetPractice round trip: the destination answers, traffic flows back B -> A.
  els.packet.classList.add('reply');
  for (const def of [...GATE_DEFS].reverse()) {
    await glideTo(gateEl(def.id), 2.4);
    if (!alive()) return;
  }
  await glideTo(els.nodeA, 2.4);
  if (!alive()) return;
  els.nodeA.classList.add('reached');
  bannerFromResult(result);
}

// ------------------------------------------------------- live input feedback

function refreshInfo(side: Side): void {
  const ipEl = input(side, 'ip');
  const maskEl = input(side, 'mask');
  const gwEl = input(side, 'gw');
  const ip = parseIp(ipEl.value);
  const maskRaw = parseMaskAny(maskEl.value);
  const maskOk = maskRaw !== null && isValidMask(maskRaw);

  ipEl.classList.toggle('bad', ipEl.value.trim() !== '' && ip === null);
  maskEl.classList.toggle('bad', maskEl.value.trim() !== '' && !maskOk);

  const parts: string[] = [];
  let gwBad = false;
  if (ip !== null && maskOk) {
    const mask = maskRaw;
    const net = networkAddress(ip, mask);
    const range = hostRange(ip, mask);
    parts.push(`net ${ipToString(net)}/${prefixFromMask(mask)}`);
    parts.push(`bcast ${ipToString(broadcastAddress(ip, mask))}`);
    parts.push(range ? `hosts ${ipToString(range.first)}–${ipToString(range.last)} (${range.count})` : 'no usable hosts!');
    if (gwEl.value.trim()) {
      const gw = parseIp(gwEl.value);
      if (gw === null) {
        parts.push('gw invalid ✗');
        gwBad = true;
      } else if (networkAddress(gw, mask) !== net) {
        parts.push('gw off-link ✗');
        gwBad = true;
      } else {
        parts.push('gw on-link ✓');
      }
    }
  } else {
    parts.push('waiting for a valid ip + mask…');
  }
  gwEl.classList.toggle('bad', gwBad);
  $(`${side}-info`).textContent = parts.join('  ·  ');
}

function refreshMathStrip(): void {
  els.mathStrip.hidden = !els.mathToggle.checked;
  if (els.mathStrip.hidden) return;
  const lines: string[] = [];
  for (const side of ['a', 'b'] as const) {
    const label = side === 'a' ? 'HOST A' : 'HOST B';
    const ip = parseIp(input(side, 'ip').value);
    const maskRaw = parseMaskAny(input(side, 'mask').value);
    if (ip === null || maskRaw === null || !isValidMask(maskRaw)) {
      lines.push(`${label}  — enter a valid ip + mask to see the AND`);
    } else {
      const net = networkAddress(ip, maskRaw);
      lines.push(
        `${label}  ip    ${toBinary(ip)}  ${ipToString(ip)}`,
        `        mask  ${toBinary(maskRaw)}  /${prefixFromMask(maskRaw)}`,
        `        AND = ${toBinary(net)}  ${ipToString(net)}  <- network`,
      );
    }
    if (side === 'a') lines.push('');
  }
  els.mathStrip.textContent = lines.join('\n');
}

// ------------------------------------------------------------- gate details

function renderDetail(): void {
  for (const d of GATE_DEFS) {
    gateEl(d.id).setAttribute('aria-expanded', String(d.id === openGate));
  }
  if (!openGate) {
    els.detail.hidden = true;
    return;
  }
  const def = GATE_DEFS.find((d) => d.id === openGate)!;
  const res = lastResult?.gates.find((g) => g.id === openGate);
  els.detailTitle.textContent = `GATE ${def.num} · ${def.title}`;
  els.detailStatus.textContent = res ? STATUS_LABEL[res.status] : 'NOT RUN';
  els.detailStatus.className = `detail-badge ${res?.status ?? 'none'}`;
  els.detailRule.textContent = def.rule;
  els.detailVerdict.textContent = res
    ? res.detail
    : 'No audit yet — press AUDIT to push a packet through this gate.';
  const math = res?.math;
  els.detailMath.hidden = !math || math.length === 0;
  if (math && math.length > 0) els.detailMath.textContent = math.join('\n');
  els.detail.hidden = false;
}

// ----------------------------------------------------------------- presets

function applyPreset(id: string): void {
  const p = PRESETS.find((x) => x.id === id);
  if (!p) return;
  input('a', 'ip').value = p.a.ip;
  input('a', 'mask').value = p.a.mask;
  input('a', 'gw').value = p.a.gateway ?? '';
  input('b', 'ip').value = p.b.ip;
  input('b', 'mask').value = p.b.mask;
  input('b', 'gw').value = p.b.gateway ?? '';
  refreshInfo('a');
  refreshInfo('b');
  refreshMathStrip();
  void runAudit();
}

// ------------------------------------------------------------------ wiring

els.form.addEventListener('submit', (e) => {
  e.preventDefault(); // static site: the "request" never leaves the page
  void runAudit();
});

for (const side of ['a', 'b'] as const) {
  for (const field of ['ip', 'mask', 'gw'] as const) {
    input(side, field).addEventListener('input', () => {
      refreshInfo(side);
      refreshMathStrip();
    });
  }
}

els.mathToggle.addEventListener('change', refreshMathStrip);

for (const def of GATE_DEFS) {
  gateEl(def.id).addEventListener('click', () => {
    openGate = openGate === def.id ? null : def.id; // click again to close
    renderDetail();
  });
}

for (const btn of document.querySelectorAll<HTMLButtonElement>('[data-preset]')) {
  btn.addEventListener('click', () => applyPreset(btn.dataset.preset ?? ''));
}

window.addEventListener('resize', () => placePacket(anchor));

// ------------------------------------------------------------------- init

refreshInfo('a');
refreshInfo('b');
refreshMathStrip();
setBanner('idle', 'PKT/1.0 — IDLE', 'enter two interfaces (or pick a preset) and press AUDIT');
requestAnimationFrame(() => placePacket(els.nodeA)); // wait one frame for layout
