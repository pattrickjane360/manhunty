'use strict';
// Manhunty game server. No dependencies: Node's http module, Server-Sent Events
// for live updates, and JSON POSTs for player actions. All state is in memory.

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');
const MAX_PLAYERS = 100;
const ZONE_GRACE_MS = 30000;
const MAX_BODY = 16 * 1024;

const MODES = ['manhunt', 'family', 'hide'];
const VIEWS = ['compass', 'compassOnly', 'nothing', 'map', 'mapChasers'];
const POWERUPS = { scan: 'chaser', decoy: 'chaser', stealth: 'runner', map: 'runner', blackout: 'any' };
const DEFAULTS = {
  mode: 'manhunt',
  duration: 3600,
  pingInterval: 120,
  headStart: 120,
  runnerView: 'compass',
  convertCaught: false,
  powerups: true,
  powerupDuration: 120,
  zone: null,
  nearAlert: 0,
  floors: null,
  // Multi-floor games: after an update, seekers watch same-floor runners move live for this many seconds (0 = off, -1 = until the next update).
  chaseLive: 60
};

const games = new Map();
const joinFails = new Map();

const now = () => Date.now();
const newToken = () => crypto.randomBytes(18).toString('hex');
const newId = () => crypto.randomBytes(6).toString('hex');
const digits = (n) => Array.from({ length: n }, () => crypto.randomInt(10)).join('');
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const num = (v, d) => (typeof v === 'number' && Number.isFinite(v) ? v : d);

function haversine(a, b) {
  const R = 6371000;
  const r = Math.PI / 180;
  const dLat = (b.lat - a.lat) * r;
  const dLng = (b.lng - a.lng) * r;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}

function bearing(a, b) {
  const r = Math.PI / 180;
  const y = Math.sin((b.lng - a.lng) * r) * Math.cos(b.lat * r);
  const x = Math.cos(a.lat * r) * Math.sin(b.lat * r) - Math.sin(a.lat * r) * Math.cos(b.lat * r) * Math.cos((b.lng - a.lng) * r);
  return (Math.atan2(y, x) / r + 360) % 360;
}

function cleanName(s) {
  return String(s ?? '').replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, 20) || 'Player';
}

function sanitizeSettings(input, base) {
  const s = { ...base, zone: base.zone ? { ...base.zone } : null };
  const i = input && typeof input === 'object' ? input : {};
  if (MODES.includes(i.mode)) s.mode = i.mode;
  if (i.duration !== undefined) s.duration = clamp(Math.round(num(i.duration, s.duration)), 60, 172800);
  if (i.pingInterval !== undefined) s.pingInterval = clamp(Math.round(num(i.pingInterval, s.pingInterval)), 10, 3600);
  if (i.headStart !== undefined) s.headStart = clamp(Math.round(num(i.headStart, s.headStart)), 10, 300);
  if (VIEWS.includes(i.runnerView)) s.runnerView = i.runnerView;
  if (typeof i.convertCaught === 'boolean') s.convertCaught = i.convertCaught;
  if (typeof i.powerups === 'boolean') s.powerups = i.powerups;
  if (i.powerupDuration !== undefined) s.powerupDuration = clamp(Math.round(num(i.powerupDuration, s.powerupDuration)), 30, 600);
  if (i.zone === null) {
    s.zone = null;
  } else if (i.zone && typeof i.zone === 'object') {
    const lat = num(i.zone.lat, NaN);
    const lng = num(i.zone.lng, NaN);
    if (Math.abs(lat) <= 90 && Math.abs(lng) <= 180) {
      s.zone = {
        lat,
        lng,
        radius: clamp(num(i.zone.radius, 500), 25, 20000),
        shrink: i.zone.shrink !== false,
        finalPct: clamp(Math.round(num(i.zone.finalPct, 25)), 5, 100)
      };
    }
  }
  // Warn runners when a chaser is within this many metres (0 = off).
  if (i.nearAlert !== undefined) { const n = Math.round(num(i.nearAlert, 0)); s.nearAlert = n <= 0 ? 0 : clamp(n, 10, 100); }
  // Multi-floor venues: floors run from low (basements are negative) to high; 0 is the ground floor.
  if (i.floors === null) s.floors = null;
  else if (i.floors && typeof i.floors === 'object') {
    const low = clamp(Math.round(num(i.floors.low, 0)), -5, 0);
    const high = clamp(Math.round(num(i.floors.high, 2)), 0, 20);
    s.floors = { low, high: Math.max(low, high) };
  }
  if (i.chaseLive !== undefined) { const c = Math.round(num(i.chaseLive, 60)); s.chaseLive = [0, 30, 60, 120, -1].includes(c) ? c : 60; }
  if (s.mode === 'hide') {
    s.runnerView = 'nothing';
    s.powerups = false;
    if (s.zone) s.zone.shrink = true;
  }
  return s;
}

const freshInventory = () => ({ scan: 2, decoy: 2, blackout: 2, stealth: 2, map: 2 });

function createPlayer(name, profile) {
  return {
    id: newId(),
    token: newToken(),
    profileId: profile ? profile.id : null,
    catches: 0,
    reward: null,
    floor: 0,
    name: cleanName(profile ? profile.name : name),
    team: 'runner',
    ready: false,
    catchCode: digits(4),
    status: 'free',
    pos: null,
    lastDistPos: null,
    distance: 0,
    outsideSince: null,
    caughtAt: null,
    caughtBy: null,
    inventory: freshInventory(),
    conns: new Set(),
    catchTries: []
  };
}

function uniqueName(g, name) {
  const taken = new Set([...g.players.values()].map((p) => p.name.toLowerCase()));
  if (!taken.has(name.toLowerCase())) return name;
  for (let n = 2; n < 200; n++) {
    const c = `${name.slice(0, 17)} ${n}`;
    if (!taken.has(c.toLowerCase())) return c;
  }
  return name;
}

function assignCatchCodes(g) {
  const used = new Set();
  for (const p of g.players.values()) {
    let c;
    do { c = digits(4); } while (used.has(c));
    used.add(c);
    p.catchCode = c;
  }
}

function newCode() {
  let c;
  do { c = digits(5); } while (games.has(c) || c[0] === '0');
  return c;
}

function createGame(hostName, settings, profile) {
  const host = createPlayer(hostName, profile);
  host.team = 'chaser';
  host.ready = true;
  const g = {
    code: newCode(),
    hostId: host.id,
    settings: sanitizeSettings(settings, DEFAULTS),
    phase: 'lobby',
    players: new Map([[host.id, host]]),
    chat: [],
    events: [],
    createdAt: now(),
    touchedAt: now(),
    startAt: 0,
    liveAt: 0,
    endAt: 0,
    endedAt: 0,
    nextPingAt: 0,
    lastPing: null,
    stealthNext: false,
    effects: [],
    winner: null,
    endReason: '',
    seq: 0
  };
  games.set(g.code, g);
  return { g, host };
}

function addEvent(g, text, team = null) {
  g.events.push({ id: ++g.seq, at: now(), text, team });
  if (g.events.length > 60) g.events.splice(0, g.events.length - 60);
}

const playersOf = (g, team) => [...g.players.values()].filter((p) => p.team === team);
const freeRunners = (g) => playersOf(g, 'runner').filter((p) => p.status === 'free');
const activeChasers = (g) => playersOf(g, 'chaser').filter((p) => p.status === 'free');

function currentRadius(g, t) {
  const z = g.settings.zone;
  if (!z) return 0;
  if (!z.shrink || g.phase === 'lobby' || g.phase === 'headstart') return z.radius;
  const span = g.endAt - g.liveAt;
  const f = span > 0 ? clamp((t - g.liveAt) / span, 0, 1) : 1;
  return z.radius - (z.radius - (z.radius * z.finalPct) / 100) * f;
}

function doPing(g, t, scan = false) {
  if (g.settings.mode === 'hide') return;
  if (g.stealthNext) {
    g.stealthNext = false;
    addEvent(g, 'Runners used Stealth. This location update was skipped.');
    return;
  }
  const positions = {};
  for (const p of freeRunners(g)) if (p.pos) positions[p.id] = { lat: p.pos.lat, lng: p.pos.lng, acc: Math.round(p.pos.acc || 0), floor: p.floor };
  // A Scan shows runners on every floor; regular updates only show runners on the seeker's floor.
  g.lastPing = { at: t, positions, scan };
}

function endGame(g, winner, reason) {
  if (g.phase === 'ended') return;
  g.phase = 'ended';
  g.endedAt = now();
  g.winner = winner;
  g.endReason = reason;
  g.effects = [];
  addEvent(g, winner === 'runners' ? 'Runners win!' : 'Chasers win!');
  giveRewards(g);
}

function startGame(g) {
  const t = now();
  const s = g.settings;
  g.phase = 'headstart';
  g.startAt = t;
  g.liveAt = t + s.headStart * 1000;
  g.endAt = g.liveAt + s.duration * 1000;
  g.nextPingAt = 0;
  g.lastPing = null;
  g.stealthNext = false;
  g.effects = [];
  g.winner = null;
  g.endReason = '';
  g.chat = [];
  g.events = [];
  assignCatchCodes(g);
  for (const p of g.players.values()) {
    p.status = 'free';
    p.distance = 0;
    p.lastDistPos = null;
    p.outsideSince = null;
    p.caughtAt = null;
    p.caughtBy = null;
    p.catches = 0;
    p.reward = null;
    const prof = p.profileId ? profiles.get(p.profileId) : null;
    p.inventory = prof ? prof.inventory : freshInventory();
  }
  addEvent(g, 'Game on. Runners, hide!');
}

function tickGame(g, t) {
  const s = g.settings;
  if (g.phase === 'headstart' && t >= g.liveAt) {
    g.phase = 'live';
    addEvent(g, 'Chasers are out!');
    doPing(g, t);
    g.nextPingAt = g.liveAt + s.pingInterval * 1000;
  }
  if (g.phase === 'live') {
    let guard = 0;
    while (g.nextPingAt && t >= g.nextPingAt && guard++ < 100) {
      doPing(g, t);
      g.nextPingAt += s.pingInterval * 1000;
    }
    g.effects = g.effects.filter((e) => e.until > t);
    if (s.zone) {
      const center = { lat: s.zone.lat, lng: s.zone.lng };
      const r = currentRadius(g, t);
      for (const p of g.players.values()) {
        if (p.team === 'referee' || p.status !== 'free' || !p.pos) continue;
        // Only count someone as outside when they are clearly past the edge, given their GPS accuracy.
        const slack = Math.min(40, Math.max(0, p.pos.acc || 0));
        const d = haversine(p.pos, center);
        if (d - slack > r) {
          if (!p.outsideSince) p.outsideSince = t;
          else if (t - p.outsideSince >= ZONE_GRACE_MS) {
            p.status = 'out';
            p.outsideSince = null;
            addEvent(g, `${p.name} stayed outside the play zone and is out.`);
          }
        } else if (d < r) {
          p.outsideSince = null;
        }
      }
    }
    checkWin(g, t);
  }
}

function checkWin(g, t) {
  if (g.phase !== 'live' && g.phase !== 'headstart') return;
  if (freeRunners(g).length === 0) endGame(g, 'chasers', playersOf(g, 'runner').some((p) => p.status === 'left') ? 'No runners are left in the game.' : 'Every runner was caught.');
  else if (activeChasers(g).length === 0) endGame(g, 'runners', 'No chasers are left in the game.');
  else if (t >= g.endAt) endGame(g, 'runners', 'Time ran out with runners still free.');
}

// Is the live chase after the last update still running? Returns when it ends (Infinity = until the next update), or 0.
function chaseEnds(g, t) {
  const s = g.settings;
  if (!s.floors || !s.chaseLive || !g.lastPing || g.lastPing.scan || g.phase !== 'live') return 0;
  const end = s.chaseLive === -1 ? Infinity : g.lastPing.at + s.chaseLive * 1000;
  return t < end ? end : 0;
}
const freshPos = (p, t) => p.pos && t - p.pos.at <= 30000;

function buildView(g, me, t) {
  const s = g.settings;
  const inGame = g.phase === 'headstart' || g.phase === 'live';
  const isRef = me.team === 'referee';
  const isHost = me.id === g.hostId;
  const nameOf = (id) => (g.players.get(id) || {}).name || 'someone';
  const effect = (kind, team) => g.effects.find((e) => e.kind === kind && (!team || e.team === team) && e.until > t);
  const blackout = inGame && !isRef ? effect('blackout', me.team) : null;

  const players = [];
  for (const p of g.players.values()) {
    if (p.team === 'referee' && inGame && !isRef) continue;
    players.push({
      id: p.id,
      name: p.name,
      team: p.team,
      ready: p.ready,
      status: p.status,
      host: p.id === g.hostId,
      me: p.id === me.id,
      online: p.conns.size > 0,
      distance: g.phase === 'ended' ? Math.round(p.distance) : undefined,
      caughtAt: p.caughtAt,
      caughtBy: p.caughtBy ? nameOf(p.caughtBy) : null
    });
  }

  const markers = [];
  let compass = null;
  let pingFloor = null;
  if (inGame && !blackout) {
    const live = (p, kind = 'live') => (p.pos ? { id: p.id, name: p.name, team: p.team, lat: p.pos.lat, lng: p.pos.lng, acc: Math.round(p.pos.acc || 0), floor: p.floor, kind } : null);
    const push = (m) => { if (m) markers.push(m); };
    const decoys = g.effects.filter((e) => e.kind === 'decoy' && e.until > t);
    const decoyFor = (id) => decoys.find((d) => d.by === id);
    if (isRef) {
      for (const p of g.players.values()) if (p.id !== me.id && p.status !== 'left') push(live(p));
    } else if (me.status === 'free' && me.team === 'chaser') {
      for (const p of playersOf(g, 'chaser')) if (p.id !== me.id && p.status === 'free') push(live(p));
      if (s.mode !== 'hide' && g.phase === 'live' && g.lastPing) {
        let shown = 0;
        let chasing = 0;
        const elsewhere = new Set();
        const list = [];
        const chaseEnd = chaseEnds(g, t);
        for (const [id, pos] of Object.entries(g.lastPing.positions)) {
          const p = g.players.get(id);
          if (p && p.team === 'runner' && p.status === 'free') {
            const pf = Number.isFinite(pos.floor) ? pos.floor : 0;
            list.push({ name: p.name, floor: pf, same: pf === me.floor });
            // Multi-floor games: a seeker only sees runners who were on the seeker's floor at the last update.
            if (s.floors && !g.lastPing.scan && pf !== me.floor) { elsewhere.add(pf); continue; }
            // Live chase: right after an update, a runner who is still on the seeker's floor shows as a moving dot.
            if (chaseEnd && pf === me.floor && p.floor === me.floor && freshPos(p, t)) {
              markers.push({ id, name: p.name, team: 'runner', lat: p.pos.lat, lng: p.pos.lng, acc: Math.round(p.pos.acc || 0), floor: p.floor, kind: 'chase' });
              chasing += 1;
            } else {
              markers.push({ id, name: p.name, team: 'runner', lat: pos.lat, lng: pos.lng, acc: pos.acc || 0, floor: pf, kind: 'ping', at: g.lastPing.at });
            }
            shown += 1;
          }
        }
        list.sort((a, b) => (b.same - a.same) || (a.floor - b.floor) || a.name.localeCompare(b.name));
        if (s.floors) pingFloor = { floor: me.floor, shown, elsewhere: elsewhere.size > 0, scan: !!g.lastPing.scan, list, chasing, chaseUntil: chasing ? (chaseEnd === Infinity ? null : chaseEnd) : undefined };
      }
    } else if (me.status === 'free' && me.team === 'runner' && g.phase === 'live' && s.mode !== 'hide') {
      const mapPower = effect('map');
      const seeTeam = mapPower || s.runnerView === 'map' || s.runnerView === 'mapChasers';
      const seeChasers = mapPower || s.runnerView === 'mapChasers';
      if (seeTeam) for (const p of freeRunners(g)) if (p.id !== me.id) push(live(p));
      const chasers = activeChasers(g);
      if (seeChasers) {
        for (const p of chasers) {
          const d = decoyFor(p.id);
          if (d) markers.push({ id: p.id, name: p.name, team: 'chaser', lat: d.lat, lng: d.lng, floor: p.floor, kind: 'live' });
          else push(live(p));
        }
      }
      if ((s.runnerView === 'compass' || s.runnerView === 'compassOnly') && me.pos) {
        compass = [];
        for (const p of chasers) {
          const d = decoyFor(p.id);
          const pos = d ? { lat: d.lat, lng: d.lng } : p.pos;
          if (!pos) continue;
          compass.push({
            id: p.id,
            name: p.name,
            bearing: Math.round(bearing(me.pos, pos)),
            distance: s.runnerView === 'compassOnly' ? null : Math.round(haversine(me.pos, pos)),
            floorDiff: s.floors ? p.floor - me.floor : null
          });
        }
      }
    }
  }

  let danger = null;
  if (s.nearAlert && me.team === 'runner' && me.status === 'free' && g.phase === 'live' && me.pos && !blackout) {
    let same = Infinity;
    let other = null;
    for (const c of activeChasers(g)) {
      if (!c.pos || t - c.pos.at > 30000) continue;
      // Give the runner the benefit of the doubt: allow for both phones' GPS error.
      const slack = Math.min(25, ((me.pos.acc || 0) + (c.pos.acc || 0)) / 2);
      const d = Math.max(0, haversine(me.pos, c.pos) - slack);
      if (!s.floors || c.floor === me.floor) same = Math.min(same, d);
      else if (d <= s.nearAlert && (other == null || Math.abs(c.floor - me.floor) < Math.abs(other))) other = c.floor - me.floor;
    }
    if (same <= s.nearAlert) danger = { level: same <= s.nearAlert / 2 ? 'close' : 'near', within: s.nearAlert };
    else if (other != null) danger = { level: 'floor', floorDiff: other, within: s.nearAlert };
  }

  // Runners: tell them when a seeker on their floor can see them moving live.
  let spotted = null;
  if (me.team === 'runner' && me.status === 'free' && g.lastPing && g.lastPing.positions[me.id] && !effect('blackout', 'chaser')) {
    const end = chaseEnds(g, t);
    const pf = g.lastPing.positions[me.id].floor;
    if (end && pf === me.floor && freshPos(me, t) && activeChasers(g).some((c) => c.floor === me.floor)) spotted = { until: end === Infinity ? null : end, floor: me.floor };
  }

  const zone = s.zone ? { lat: s.zone.lat, lng: s.zone.lng, radius: Math.round(currentRadius(g, t)), startRadius: s.zone.radius } : null;
  const myTeam = me.team;
  const chat = g.chat
    .filter((m) => m.to === 'all' || isRef || m.to === myTeam)
    .slice(-100)
    .map((m) => ({ id: m.id, at: m.at, name: m.name, team: m.team, to: m.to, text: m.text, mine: m.from === me.id }));
  const events = g.events.filter((e) => !e.team || e.team === myTeam || isRef).slice(-30);

  return {
    code: g.code,
    phase: g.phase,
    serverNow: t,
    settings: s,
    hostId: g.hostId,
    me: {
      id: me.id,
      name: me.name,
      team: me.team,
      status: me.status,
      ready: me.ready,
      host: isHost,
      catchCode: me.team === 'runner' ? me.catchCode : null,
      inventory: me.inventory,
      outsideSince: me.outsideSince,
      distance: Math.round(me.distance),
      caughtBy: me.caughtBy ? nameOf(me.caughtBy) : null,
      floor: me.floor,
      catches: me.catches,
      reward: me.reward,
      hasProfile: !!me.profileId
    },
    players,
    zone,
    markers,
    compass,
    startAt: g.startAt,
    liveAt: g.liveAt,
    endAt: g.endAt,
    nextPingAt: s.mode === 'hide' ? null : g.nextPingAt || null,
    lastPingAt: g.lastPing ? g.lastPing.at : null,
    stealthPending: me.team === 'runner' ? g.stealthNext : undefined,
    blackoutUntil: blackout ? blackout.until : null,
    danger,
    spotted,
    pingFloor,
    mapPowerUntil: me.team === 'runner' && me.status === 'free' && effect('map') ? effect('map').until : null,
    myDecoy: (() => { const d = g.effects.find((e) => e.kind === 'decoy' && e.by === me.id && e.until > t); return d ? { lat: d.lat, lng: d.lng, until: d.until } : null; })(),
    decoyUntil: me.team === 'chaser' && g.effects.find((e) => e.kind === 'decoy' && e.by === me.id) ? g.effects.find((e) => e.kind === 'decoy' && e.by === me.id).until : null,
    chat,
    events,
    winner: g.winner,
    endReason: g.endReason
  };
}

function send(res, event, data) {
  try {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  } catch (e) { /* connection already gone */ }
}

function broadcast(g) {
  const t = now();
  for (const p of g.players.values()) {
    if (!p.conns.size) continue;
    const view = buildView(g, p, t);
    for (const res of p.conns) send(res, 'state', view);
  }
}

function dropPlayer(g, p, reason) {
  for (const res of p.conns) {
    send(res, 'gone', { reason });
    try { res.end(); } catch (e) { /* ignore */ }
  }
  p.conns.clear();
  g.players.delete(p.id);
}

// If the host has gone, hand the game to another player (online players first) so someone can start the next round.
function passHost(g) {
  const host = g.players.get(g.hostId);
  if (host && host.status !== 'left') return;
  const left = [...g.players.values()].filter((p) => p.status !== 'left' && p.team !== 'referee');
  const next = left.find((p) => p.conns.size > 0) || left[0] || [...g.players.values()].find((p) => p.status !== 'left');
  if (!next) return;
  g.hostId = next.id;
  next.ready = true;
  addEvent(g, `${next.name} is the host now.`);
}

function closeGame(g, reason) {
  for (const p of [...g.players.values()]) dropPlayer(g, p, reason);
  games.delete(g.code);
}

function randomTeams(g) {
  const pool = [...g.players.values()].filter((p) => p.team !== 'referee');
  for (let i = pool.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  const runners = Math.max(1, Math.round(pool.length / 3));
  pool.forEach((p, i) => { p.team = i < runners ? 'runner' : 'chaser'; });
}

function startProblem(g) {
  const s = g.settings;
  const players = [...g.players.values()];
  const playing = players.filter((p) => p.team !== 'referee');
  if (playing.length < 2) return 'You need at least 2 players.';
  if (!playing.some((p) => p.team === 'chaser')) return 'Put at least one player on chasers.';
  if (!playing.some((p) => p.team === 'runner')) return 'Put at least one player on runners.';
  if (s.mode === 'family' && !players.some((p) => p.team === 'referee')) return 'Family mode needs a referee.';
  if (s.mode === 'hide' && !s.zone) return 'Hide & Seek needs a play zone.';
  const waiting = players.filter((p) => !p.ready && p.id !== g.hostId);
  if (waiting.length) return `Waiting for ${waiting.length} player${waiting.length > 1 ? 's' : ''} to be ready.`;
  return null;
}

function handleAction(g, me, body) {
  const t = now();
  const s = g.settings;
  const isHost = me.id === g.hostId;
  const inGame = g.phase === 'headstart' || g.phase === 'live';
  const canRef = me.team === 'referee' || (isHost && s.mode === 'family');
  switch (body.type) {
    case 'name': {
      if (g.phase !== 'lobby') return 'You can only rename yourself in the lobby.';
      me.name = '';
      me.name = uniqueName(g, cleanName(body.name));
      return null;
    }
    case 'team': {
      if (!isHost || g.phase !== 'lobby') return 'Only the host can change teams.';
      const target = g.players.get(String(body.target));
      if (!target) return 'That player has left.';
      if (!['chaser', 'runner', 'referee'].includes(body.team)) return 'Unknown team.';
      if (body.team === 'referee') {
        if (s.mode !== 'family') return 'Referees are only in Family mode.';
        for (const p of g.players.values()) if (p.team === 'referee') p.team = 'runner';
      }
      target.team = body.team;
      return null;
    }
    case 'random': {
      if (!isHost || g.phase !== 'lobby') return 'Only the host can shuffle teams.';
      randomTeams(g);
      return null;
    }
    case 'ready': {
      if (g.phase !== 'lobby') return null;
      me.ready = !!body.ready;
      return null;
    }
    case 'settings': {
      if (!isHost || g.phase !== 'lobby') return 'Only the host can change the rules.';
      g.settings = sanitizeSettings(body.settings, g.settings);
      if (g.settings.mode !== 'family') for (const p of g.players.values()) if (p.team === 'referee') p.team = 'runner';
      return null;
    }
    case 'start': {
      if (!isHost || g.phase !== 'lobby') return 'Only the host can start.';
      const problem = startProblem(g);
      if (problem) return problem;
      startGame(g);
      return null;
    }
    case 'floor': {
      if (!s.floors) return 'This game has no floors.';
      me.floor = clamp(Math.round(num(body.floor, me.floor)), s.floors.low, s.floors.high);
      return null;
    }
    case 'loc': {
      if (me.status === 'left') return null;
      if (s.floors && Number.isFinite(body.floor)) me.floor = clamp(Math.round(body.floor), s.floors.low, s.floors.high);
      const lat = num(body.lat, NaN);
      const lng = num(body.lng, NaN);
      if (!(Math.abs(lat) <= 90 && Math.abs(lng) <= 180)) return 'Bad location.';
      const acc = clamp(num(body.acc, 50), 0, 10000);
      me.pos = { lat, lng, acc, at: t };
      if (inGame && me.status === 'free' && acc <= 60) {
        if (me.lastDistPos) {
          const d = haversine(me.lastDistPos, me.pos);
          if (d >= 4 && d < 250) { me.distance += d; me.lastDistPos = me.pos; }
          else if (d >= 250) me.lastDistPos = me.pos;
        } else {
          me.lastDistPos = me.pos;
        }
      }
      return null;
    }
    case 'catch': {
      if (g.phase !== 'live') return 'You can catch runners once the chasers are out.';
      if (me.team !== 'chaser' || me.status !== 'free') return 'Only chasers can catch.';
      me.catchTries = me.catchTries.filter((x) => t - x < 30000);
      if (me.catchTries.length >= 6) return 'Too many tries. Wait 30 seconds.';
      const code = String(body.catchCode || '').replace(/\D/g, '');
      const runner = freeRunners(g).find((p) => p.catchCode === code);
      if (!runner) {
        me.catchTries.push(t);
        return 'No free runner has that code. Check their screen and try again.';
      }
      runner.caughtAt = t;
      runner.caughtBy = me.id;
      me.catches += 1;
      runner.outsideSince = null;
      if (s.convertCaught) {
        runner.team = 'chaser';
        addEvent(g, `${me.name} caught ${runner.name}. ${runner.name} is a chaser now.`);
      } else {
        runner.status = 'caught';
        addEvent(g, `${me.name} caught ${runner.name}.`);
      }
      checkWin(g, t);
      return null;
    }
    case 'power': {
      const kind = String(body.kind);
      if (!Object.hasOwn(POWERUPS, kind)) return 'Unknown power-up.';
      if (g.phase !== 'live') return 'Power-ups work once the chasers are out.';
      if (!s.powerups || s.mode === 'hide') return 'Power-ups are off in this game.';
      if (me.status !== 'free' || me.team === 'referee') return 'You are not in play.';
      if (POWERUPS[kind] !== 'any' && POWERUPS[kind] !== me.team) return 'That power-up belongs to the other team.';
      if (!(me.inventory[kind] > 0)) return 'You have none of those left.';
      const until = t + s.powerupDuration * 1000;
      if (kind === 'scan') {
        const keepNext = g.nextPingAt;
        const stealth = g.stealthNext;
        g.stealthNext = false;
        doPing(g, t, true);
        g.stealthNext = stealth;
        g.nextPingAt = keepNext;
        addEvent(g, `${me.name} used Scan. Chasers can see every runner.`);
      } else if (kind === 'decoy') {
        const lat = num(body.lat, NaN);
        const lng = num(body.lng, NaN);
        if (!(Math.abs(lat) <= 90 && Math.abs(lng) <= 180)) return 'Tap the map where the decoy should go.';
        g.effects = g.effects.filter((e) => !(e.kind === 'decoy' && e.by === me.id));
        g.effects.push({ kind: 'decoy', by: me.id, lat, lng, until });
        addEvent(g, `${me.name} dropped a Decoy.`, 'chaser');
      } else if (kind === 'stealth') {
        if (g.stealthNext) return 'Stealth is already on for the next update.';
        g.stealthNext = true;
        addEvent(g, `${me.name} used Stealth. The next location update will be skipped.`, 'runner');
      } else if (kind === 'map') {
        g.effects.push({ kind: 'map', by: me.id, until });
        addEvent(g, `${me.name} used Map. Runners can see everyone.`, 'runner');
      } else if (kind === 'blackout') {
        const team = me.team === 'chaser' ? 'runner' : 'chaser';
        g.effects.push({ kind: 'blackout', by: me.id, team, until });
        addEvent(g, `${me.name} used Blackout on the ${team}s.`);
      }
      me.inventory[kind] -= 1;
      if (me.profileId) saveProfiles();
      return null;
    }
    case 'chat': {
      const text = String(body.text || '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim().slice(0, 500);
      if (!text) return null;
      const to = body.to === 'team' && (me.team === 'chaser' || me.team === 'runner') ? me.team : 'all';
      g.chat.push({ id: ++g.seq, at: t, from: me.id, name: me.name, team: me.team, to, text });
      if (g.chat.length > 200) g.chat.splice(0, g.chat.length - 200);
      return null;
    }
    case 'remove': {
      const target = g.players.get(String(body.target));
      if (!target || target.id === me.id) return 'Pick another player.';
      if (g.phase === 'lobby' ? !isHost : !(inGame && canRef)) return 'You can’t remove players right now.';
      addEvent(g, `${target.name} was removed from the game.`);
      dropPlayer(g, target, 'removed');
      passHost(g);
      checkWin(g, t);
      return null;
    }
    case 'end': {
      if (!inGame || !canRef) return 'Only the referee can end the game.';
      endGame(g, body.winner === 'chasers' ? 'chasers' : 'runners', 'The referee ended the game.');
      return null;
    }
    case 'again': {
      if (!isHost || g.phase !== 'ended') return 'Only the host can start another round.';
      g.phase = 'lobby';
      g.winner = null;
      g.endReason = '';
      g.lastPing = null;
      g.effects = [];
      g.chat = [];
      g.events = [];
      // Players who left during the last round are not carried into the next one.
      for (const p of [...g.players.values()]) if (p.status === 'left') dropPlayer(g, p, 'left');
      for (const p of g.players.values()) {
        p.status = 'free';
        p.ready = p.id === g.hostId;
        p.outsideSince = null;
        p.reward = null;
      }
      return null;
    }
    case 'leave': {
      if (g.phase === 'lobby' && isHost) {
        closeGame(g, 'host_left');
        return null;
      }
      if (inGame) {
        if (me.status === 'free') addEvent(g, `${me.name} left the game.`);
        me.status = 'left';
        me.pos = null;
        for (const res of me.conns) { try { res.end(); } catch (e) { /* ignore */ } }
        me.conns.clear();
        if (isHost) passHost(g);
        checkWin(g, t);
        return null;
      }
      dropPlayer(g, me, 'left');
      if (g.players.size === 0) { games.delete(g.code); return null; }
      if (isHost) passHost(g);
      return null;
    }
    default:
      return 'Unknown action.';
  }
}

// ---------- player profiles: coins, power-ups, friends, history ----------
// Saved to a JSON file so they survive server restarts.

const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, 'data', 'profiles.json');
const PRICES = { scan: 120, decoy: 80, stealth: 100, map: 90, blackout: 150 };
const DAILY_BONUS = 50;
const START_COINS = 100;
const FRIEND_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const profiles = new Map();
const byFriendCode = new Map();
const friendFails = new Map();
let saveTimer = null;

function loadProfiles() {
  try {
    const list = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    for (const p of list) {
      // Repair profiles damaged by bad shop requests before this was fixed.
      if (!Number.isFinite(p.coins)) p.coins = START_COINS;
      if (!Number.isFinite(p.xp)) p.xp = 0;
      const inv = freshInventory();
      for (const k of Object.keys(inv)) inv[k] = Number.isFinite(p.inventory && p.inventory[k]) ? p.inventory[k] : 0;
      p.inventory = inv;
      profiles.set(p.id, p);
      byFriendCode.set(p.friendCode, p.id);
    }
    console.log(`Loaded ${profiles.size} player profiles`);
  } catch (e) {
    if (e.code !== 'ENOENT') console.error('Could not read profiles:', e.message);
  }
}

function saveProfiles() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
      const tmp = DATA_FILE + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify([...profiles.values()]));
      fs.renameSync(tmp, DATA_FILE);
    } catch (e) {
      console.error('Could not save profiles:', e.message);
    }
  }, 800);
}

function newFriendCode() {
  let c;
  do {
    c = Array.from({ length: 6 }, () => FRIEND_ALPHABET[crypto.randomInt(FRIEND_ALPHABET.length)]).join('');
  } while (byFriendCode.has(c));
  return c;
}

function createProfile(name) {
  const p = {
    id: newId(),
    secret: newToken(),
    name: cleanName(name),
    friendCode: newFriendCode(),
    coins: START_COINS,
    xp: 0,
    inventory: freshInventory(),
    friends: [],
    invites: [],
    history: [],
    lastBonusDay: null,
    lastSeen: now(),
    createdAt: now()
  };
  profiles.set(p.id, p);
  byFriendCode.set(p.friendCode, p.id);
  saveProfiles();
  return p;
}

function authProfile(id, secret) {
  if (!id || !secret) return null;
  const p = profiles.get(String(id));
  return p && safeEqual(p.secret, secret) ? p : null;
}

const touch = (p) => { p.lastSeen = now(); };
const levelOf = (xp) => Math.floor(xp / 100) + 1;
const today = () => new Date().toISOString().slice(0, 10);

function activeGameOf(profileId) {
  for (const g of games.values()) {
    if (g.phase === 'ended') continue;
    for (const pl of g.players.values()) {
      if (pl.profileId === profileId && pl.status !== 'left') return { g, pl };
    }
  }
  return null;
}

function friendStatus(f) {
  const a = activeGameOf(f.id);
  if (a && a.pl.conns.size) return { online: true, status: a.g.phase === 'lobby' ? 'In a lobby' : 'In a game' };
  const online = now() - f.lastSeen < 60000;
  return { online, status: online ? 'Online' : 'Offline' };
}

function profileView(p) {
  const active = activeGameOf(p.id);
  return {
    id: p.id,
    name: p.name,
    friendCode: p.friendCode,
    coins: p.coins,
    xp: p.xp,
    level: levelOf(p.xp),
    levelProgress: p.xp % 100,
    inventory: p.inventory,
    prices: PRICES,
    dailyBonus: DAILY_BONUS,
    bonusReady: p.lastBonusDay !== today(),
    friends: p.friends
      .map((id) => profiles.get(id))
      .filter(Boolean)
      .map((f) => ({ id: f.id, name: f.name, level: levelOf(f.xp), lastSeen: f.lastSeen, ...friendStatus(f) }))
      .sort((a, b) => Number(b.online) - Number(a.online) || b.lastSeen - a.lastSeen),
    invites: p.invites.filter((i) => now() - i.at < 30 * 60000 && games.has(i.code) && games.get(i.code).phase === 'lobby'),
    history: p.history.slice(-50).reverse(),
    stats: {
      games: p.history.filter((h) => h.result !== 'referee').length,
      wins: p.history.filter((h) => h.result === 'win').length,
      distance: Math.round(p.history.reduce((a, h) => a + (h.distance || 0), 0))
    },
    activeGame: active ? active.g.code : null
  };
}

function giveRewards(g) {
  const t = now();
  const playing = [...g.players.values()].filter((p) => p.team !== 'referee').length;
  for (const p of g.players.values()) {
    const prof = p.profileId ? profiles.get(p.profileId) : null;
    if (!prof) continue;
    const isRef = p.team === 'referee';
    const won = (g.winner === 'runners' && p.team === 'runner') || (g.winner === 'chasers' && p.team === 'chaser');
    const coins = isRef ? 10 : 10 + (won ? 20 : 0) + 15 * (p.catches || 0);
    const before = levelOf(prof.xp);
    prof.coins += coins;
    prof.xp += coins;
    p.reward = { coins, levelUp: levelOf(prof.xp) > before ? levelOf(prof.xp) : null };
    prof.history.push({
      code: g.code,
      at: t,
      mode: g.settings.mode,
      team: p.team,
      result: isRef ? 'referee' : won ? 'win' : 'loss',
      players: playing,
      durationSec: Math.max(0, Math.round((t - g.liveAt) / 1000)),
      distance: Math.round(p.distance),
      catches: p.catches || 0,
      caught: p.status === 'caught'
    });
    if (prof.history.length > 100) prof.history.splice(0, prof.history.length - 100);
  }
  saveProfiles();
}

function handleProfile(body, ip) {
  const fail = (status, error) => ({ status, body: { error } });
  if (body.action === 'create') {
    const p = createProfile(body.name);
    return { body: { id: p.id, secret: p.secret, profile: profileView(p) } };
  }
  const p = authProfile(body.id, body.secret);
  if (!p) return fail(401, 'Your profile wasn’t found. It may have been deleted.');
  touch(p);
  switch (body.action) {
    case 'me':
      break;
    case 'name':
      p.name = cleanName(body.name);
      break;
    case 'bonus':
      if (p.lastBonusDay === today()) return fail(400, 'You already claimed today’s bonus. Come back tomorrow.');
      p.lastBonusDay = today();
      p.coins += DAILY_BONUS;
      break;
    case 'buy': {
      const kind = String(body.kind);
      if (!Object.hasOwn(PRICES, kind)) return fail(400, 'Unknown power-up.');
      if (p.coins < PRICES[kind]) return fail(400, `You need ${PRICES[kind] - p.coins} more coins.`);
      p.coins -= PRICES[kind];
      p.inventory[kind] = (p.inventory[kind] || 0) + 1;
      break;
    }
    case 'addFriend': {
      const f = friendFails.get(ip);
      if (f && f.until > now()) return fail(429, 'Too many wrong friend codes. Try again in a few minutes.');
      const code = String(body.friendCode || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
      const other = profiles.get(byFriendCode.get(code));
      if (!other) {
        const rec = f && f.until > now() - 600000 ? f : { count: 0, until: 0 };
        rec.count += 1;
        if (rec.count >= 10) { rec.until = now() + 600000; rec.count = 0; }
        friendFails.set(ip, rec);
        return fail(404, 'No player has that friend code.');
      }
      if (other.id === p.id) return fail(400, 'That’s your own code.');
      if (!p.friends.includes(other.id)) p.friends.push(other.id);
      if (!other.friends.includes(p.id)) other.friends.push(p.id);
      break;
    }
    case 'removeFriend': {
      const other = profiles.get(String(body.friendId));
      p.friends = p.friends.filter((id) => id !== String(body.friendId));
      if (other) other.friends = other.friends.filter((id) => id !== p.id);
      break;
    }
    case 'invite': {
      const other = profiles.get(String(body.friendId));
      if (!other || !p.friends.includes(other.id)) return fail(404, 'That friend wasn’t found.');
      const active = activeGameOf(p.id);
      if (!active || active.g.phase !== 'lobby') return fail(400, 'Open a lobby first, then invite friends.');
      other.invites = other.invites.filter((i) => i.code !== active.g.code && now() - i.at < 30 * 60000);
      other.invites.push({ code: active.g.code, from: p.name, fromId: p.id, mode: active.g.settings.mode, at: now() });
      break;
    }
    case 'dismissInvite':
      p.invites = p.invites.filter((i) => i.code !== String(body.code));
      break;
    case 'export': {
      const { secret, ...data } = p;
      return { body: { profile: profileView(p), export: data } };
    }
    case 'delete': {
      for (const fid of p.friends) {
        const f = profiles.get(fid);
        if (f) f.friends = f.friends.filter((id) => id !== p.id);
      }
      profiles.delete(p.id);
      byFriendCode.delete(p.friendCode);
      saveProfiles();
      return { body: { deleted: true } };
    }
    default:
      return fail(400, 'Unknown action.');
  }
  saveProfiles();
  return { body: { profile: profileView(p) } };
}

// ---------- HTTP ----------

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let tooBig = false;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (tooBig) { if (size > 1024 * 1024) req.destroy(); return; }
      // Too large: stop keeping the data but let the upload finish, so the client gets a clear answer instead of a cut connection.
      if (size > MAX_BODY) { tooBig = true; chunks.length = 0; return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (tooBig) { reject(new Error('too_big')); return; }
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        // Every request body must be a JSON object.
        if (!body || typeof body !== 'object' || Array.isArray(body)) { reject(new Error('bad_json')); return; }
        resolve(body);
      } catch (e) { reject(new Error('bad_json')); }
    });
    req.on('error', reject);
  });
}

function json(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function auth(code, id, token) {
  const g = games.get(String(code));
  if (!g) return {};
  const p = g.players.get(String(id));
  if (!p || !safeEqual(p.token, token)) return { g };
  return { g, p };
}

function clientIp(req) {
  const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return fwd || req.socket.remoteAddress || 'unknown';
}

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
  '.json': 'application/json; charset=utf-8'
};

// Google Maps is used when GOOGLE_MAPS_KEY is set (in Render: Environment). Without it the game uses OpenStreetMap.
// A Maps JavaScript key is meant to be visible to browsers; it is protected by restricting it to this site's address.
const GOOGLE_MAPS_KEY = String(process.env.GOOGLE_MAPS_KEY || '').trim();
const G = GOOGLE_MAPS_KEY ? {
  script: ' https://*.googleapis.com https://*.gstatic.com *.google.com https://*.ggpht.com *.googleusercontent.com blob: \'unsafe-eval\'',
  img: ' https://*.googleapis.com https://*.gstatic.com *.google.com *.googleusercontent.com',
  connect: ' https://*.googleapis.com *.google.com https://*.gstatic.com data: blob:',
  frame: '; frame-src *.google.com',
  worker: '; worker-src blob:'
} : { script: '', img: '', connect: '', frame: '', worker: '' };

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  // OpenStreetMap needs to see which site its map tiles are for, so send the site's address (never full page URLs).
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'geolocation=(self), accelerometer=(self), gyroscope=(self), magnetometer=(self)',
  'Content-Security-Policy': [
    "default-src 'self'",
    "script-src 'self' https://unpkg.com" + G.script,
    "style-src 'self' 'unsafe-inline' https://unpkg.com https://fonts.googleapis.com",
    "font-src https://fonts.gstatic.com",
    "img-src 'self' data: https://tile.openstreetmap.org" + G.img,
    "connect-src 'self'" + G.connect,
    "frame-ancestors 'none'" + G.frame + G.worker
  ].join('; ')
};

function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  else if (rel === '/site' || rel === '/site/') rel = '/site.html';
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) { res.writeHead(403); res.end(); return; }
  fs.readFile(file, (err, data) => {
    if (err) {
      // Single-page app: unknown paths get the app shell.
      fs.readFile(path.join(PUBLIC_DIR, 'index.html'), (e2, html) => {
        if (e2) { res.writeHead(404); res.end('Not found'); return; }
        res.writeHead(200, { 'Content-Type': TYPES['.html'], 'Cache-Control': 'no-cache', ...SECURITY_HEADERS });
        res.end(html);
      });
      return;
    }
    const type = TYPES[path.extname(file)] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache', ...SECURITY_HEADERS });
    res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;
  try {
    if (p === '/healthz') { json(res, 200, { ok: true, games: games.size }); return; }
    if (p === '/api/config') { json(res, 200, { googleMapsKey: GOOGLE_MAPS_KEY || null }); return; }

    if (req.method === 'POST' && p === '/api/create') {
      const body = await readJson(req);
      const prof = authProfile(body.profileId, body.profileSecret);
      if (prof) touch(prof);
      const { g, host } = createGame(body.name, body.settings, prof);
      addEvent(g, `${host.name} opened the lobby.`);
      json(res, 200, { code: g.code, pid: host.id, token: host.token });
      return;
    }

    if (req.method === 'POST' && p === '/api/join') {
      const ip = clientIp(req);
      const f = joinFails.get(ip);
      if (f && f.until > now()) { json(res, 429, { error: 'Too many wrong codes. Try again in a few minutes.' }); return; }
      const body = await readJson(req);
      const g = games.get(String(body.code || '').replace(/\D/g, ''));
      if (!g) {
        const rec = f && f.until > now() - 600000 ? f : { count: 0, until: 0 };
        rec.count += 1;
        if (rec.count >= 10) { rec.until = now() + 600000; rec.count = 0; }
        joinFails.set(ip, rec);
        json(res, 404, { error: 'No game with that code. Check it with the host.' });
        return;
      }
      if (g.phase !== 'lobby') { json(res, 409, { error: 'That game has already started.' }); return; }
      if (g.players.size >= MAX_PLAYERS) { json(res, 409, { error: 'That game is full.' }); return; }
      const prof = authProfile(body.profileId, body.profileSecret);
      if (prof) {
        touch(prof);
        prof.invites = prof.invites.filter((i) => i.code !== g.code);
        if ([...g.players.values()].some((x) => x.profileId === prof.id && x.status !== 'left')) { json(res, 409, { error: 'You are already in this game on another device.' }); return; }
      }
      const pl = createPlayer(body.name, prof);
      pl.name = uniqueName(g, pl.name);
      g.players.set(pl.id, pl);
      g.touchedAt = now();
      addEvent(g, `${pl.name} joined.`);
      broadcast(g);
      json(res, 200, { code: g.code, pid: pl.id, token: pl.token });
      return;
    }

    if (req.method === 'POST' && p === '/api/profile') {
      const body = await readJson(req);
      const out = handleProfile(body, clientIp(req));
      json(res, out.status || 200, out.body);
      return;
    }

    if (req.method === 'GET' && p === '/api/state') {
      // Polling fallback for networks or proxies that hold back the live stream.
      const { g, p: pl } = auth(url.searchParams.get('code'), url.searchParams.get('pid'), url.searchParams.get('token'));
      if (!g || !pl || pl.status === 'left') { json(res, 410, { gone: true, reason: g ? 'removed' : 'no_game' }); return; }
      if (pl.profileId && profiles.has(pl.profileId)) profiles.get(pl.profileId).lastSeen = now();
      json(res, 200, buildView(g, pl, now()));
      return;
    }

    if (req.method === 'GET' && p === '/api/stream') {
      const { g, p: pl } = auth(url.searchParams.get('code'), url.searchParams.get('pid'), url.searchParams.get('token'));
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no'
      });
      if (!g || !pl || pl.status === 'left') { send(res, 'gone', { reason: g ? 'removed' : 'no_game' }); res.end(); return; }
      res.write('retry: 2000\n\n');
      pl.conns.add(res);
      send(res, 'state', buildView(g, pl, now()));
      const ka = setInterval(() => { try { res.write(': ka\n\n'); } catch (e) { /* ignore */ } }, 20000);
      req.on('close', () => { clearInterval(ka); pl.conns.delete(res); });
      return;
    }

    if (req.method === 'POST' && p === '/api/action') {
      const body = await readJson(req);
      const { g, p: pl } = auth(body.code, body.pid, body.token);
      if (!g) { json(res, 410, { error: 'This game has ended or closed.', gone: true }); return; }
      if (!pl) { json(res, 403, { error: 'You are no longer in this game.', gone: true }); return; }
      g.touchedAt = now();
      if (pl.profileId && profiles.has(pl.profileId)) profiles.get(pl.profileId).lastSeen = now();
      const error = handleAction(g, pl, body);
      if (body.type !== 'loc' || g.phase === 'lobby') broadcast(g);
      if (error) { json(res, 400, { error }); return; }
      json(res, 200, { ok: true });
      return;
    }

    if (req.method === 'GET' || req.method === 'HEAD') { serveStatic(req, res, p); return; }
    res.writeHead(405); res.end();
  } catch (e) {
    if (!res.headersSent) json(res, 400, { error: e.message === 'too_big' ? 'Request too large.' : 'Bad request.' });
  }
});

setInterval(() => {
  const t = now();
  for (const g of games.values()) {
    tickGame(g, t);
    if (g.phase === 'headstart' || g.phase === 'live') broadcast(g);
    if (g.phase === 'ended') {
      if (t - g.endedAt > 5 * 60000 && (g.lastPing || [...g.players.values()].some((p) => p.pos))) {
        g.lastPing = null;
        for (const p of g.players.values()) { p.pos = null; p.lastDistPos = null; }
      }
      if (t - g.endedAt > 10 * 60000) g.chat = [];
      if (t - g.endedAt > 2 * 3600000) closeGame(g, 'expired');
    }
    if (g.phase === 'lobby' && t - g.touchedAt > 24 * 3600000) closeGame(g, 'expired');
  }
  for (const [ip, f] of joinFails) if (f.until < t - 600000) joinFails.delete(ip);
}, 1000);

loadProfiles();

server.listen(PORT, () => {
  console.log(`Manhunty running on http://localhost:${PORT}`);
});

module.exports = { sanitizeSettings, haversine, bearing };
