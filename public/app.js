/* global preact, preactHooks, htm, L */
'use strict';

const { h, render } = preact;
const { useState, useEffect, useRef, useCallback } = preactHooks;
const html = htm.bind(h);

// ---------- small helpers ----------
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* storage off */ } },
  del(k) { try { localStorage.removeItem(k); } catch (e) { /* storage off */ } }
};
// In test mode each browser tab is its own player, so the session lives in sessionStorage.
const session = {
  area() { return store.get('mh_sim', false) ? sessionStorage : localStorage; },
  get() { try { return JSON.parse(this.area().getItem('mh_session')); } catch (e) { return null; } },
  set(v) { try { this.area().setItem('mh_session', JSON.stringify(v)); } catch (e) { /* storage off */ } },
  del() { try { sessionStorage.removeItem('mh_session'); localStorage.removeItem('mh_session'); } catch (e) { /* storage off */ } }
};
const params = new URLSearchParams(location.search);
if (params.get('sim') === '1') store.set('mh_sim', true);
if (params.get('sim') === '0') store.set('mh_sim', false);

const pad = (n) => String(n).padStart(2, '0');
function clock(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const hh = Math.floor(s / 3600);
  const mm = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  return hh ? `${hh}:${pad(mm)}:${pad(ss)}` : `${mm}:${pad(ss)}`;
}
let UNITS = store.get('mh_units', 'metric');
function dist(m) {
  if (m == null) return '';
  if (UNITS === 'imperial') {
    const ft = m * 3.28084;
    return ft < 1000 ? `${Math.round(ft)} ft` : `${(m / 1609.34).toFixed(m < 16093 ? 1 : 0)} mi`;
  }
  return m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(m < 10000 ? 1 : 0)} km`;
}
function durLabel(sec) {
  if (sec < 60) return `${sec} s`;
  if (sec < 3600) return `${Math.round(sec / 60)} min`;
  const hh = Math.floor(sec / 3600);
  const mm = Math.round((sec % 3600) / 60);
  return mm ? `${hh} h ${mm} min` : `${hh} h`;
}
const initials = (n) => (n || '?').trim().split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();
const AVATAR = [['#A0E1E1', '#0E0F0C'], ['#FFC091', '#320707'], ['#FFD7EF', '#260A2F'], ['#FFEB69', '#3A341C'], ['#E2F6D5', '#163300']];
const avatarColor = (id) => AVATAR[[...String(id)].reduce((a, c) => a + c.charCodeAt(0), 0) % AVATAR.length];
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function haversine(a, b) {
  const R = 6371000; const r = Math.PI / 180;
  const dLat = (b.lat - a.lat) * r; const dLng = (b.lng - a.lng) * r;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}
function bearing(a, b) {
  const r = Math.PI / 180;
  const y = Math.sin((b.lng - a.lng) * r) * Math.cos(b.lat * r);
  const x = Math.cos(a.lat * r) * Math.sin(b.lat * r) - Math.sin(a.lat * r) * Math.cos(b.lat * r) * Math.cos((b.lng - a.lng) * r);
  return (Math.atan2(y, x) / r + 360) % 360;
}
function offsetPos(p, dNorth, dEast) {
  return { lat: p.lat + dNorth / 111320, lng: p.lng + dEast / (111320 * Math.cos((p.lat * Math.PI) / 180)), acc: 5 };
}
const compassWord = (b) => ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'][Math.round(b / 45) % 8];

async function api(path, body) {
  let r;
  try {
    r = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  } catch (e) {
    throw new Error('No connection to the game server. Check your signal.');
  }
  let data = {};
  try { data = await r.json(); } catch (e) { /* empty body */ }
  if (!r.ok) {
    const err = new Error(data.error || 'Something went wrong. Try again.');
    err.gone = !!data.gone;
    throw err;
  }
  return data;
}

// ---------- icons ----------
const c = (cx, cy, r) => `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`;
const ICONS = {
  close: ['M6 6l12 12M18 6 6 18'],
  back: ['m15 6-6 6 6 6'],
  chat: ['M4 5h16v11H9l-5 4z'],
  share: ['M12 3v12M7 8l5-5 5 5M5 14v6h14v-6'],
  shuffle: ['M3 7h4l10 10h4M3 17h4l3-3M14 10l3-3h4M18 4l3 3-3 3M18 14l3 3-3 3'],
  scan: [c(12, 12, 9), c(12, 12, 5), 'M12 12 18 6'],
  decoy: ['M12 21s7-6.2 7-12a7 7 0 0 0-14 0c0 5.8 7 12 7 12z', c(12, 9, 2.5)],
  blackout: ['M3 3l18 18', 'M10.6 5.1A10 10 0 0 1 12 5c5 0 9 4.5 10 7-.4 1-1.2 2.3-2.4 3.5M6.6 6.6C4.3 8 2.6 10.2 2 12c1 2.5 5 7 10 7 1.8 0 3.4-.5 4.8-1.3'],
  stealth: ['M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z'],
  map: ['M9 4 3 6v14l6-2 6 2 6-2V4l-6 2z', 'M9 4v14M15 6v14'],
  hand: ['M8 12V5a2 2 0 0 1 4 0v6M12 10V4a2 2 0 0 1 4 0v7M16 8a2 2 0 0 1 4 0v6a7 7 0 0 1-7 7h-1a7 7 0 0 1-6-3.4L3.5 14a2 2 0 0 1 3.4-2L8 13.5'],
  logo: [c(12, 12, 8), 'M12 1.5v4M12 18.5v4M1.5 12h4M18.5 12h4'],
  send: ['M4 12 20 4l-6 16-3-7z'],
  flag: ['M5 21V4M5 4h11l-2 4 2 4H5'],
  locate: [c(12, 12, 7), 'M12 2v3M12 19v3M2 12h3M19 12h3'],
  pin: ['M12 21s7-6.2 7-12a7 7 0 0 0-14 0c0 5.8 7 12 7 12z', c(12, 9, 2.5)],
  exit: ['M15 4h4v16h-4M10 8l-4 4 4 4M6 12h10'],
  warn: ['M12 3 2 20h20zM12 10v4M12 17v.5'],
  compass: [c(12, 12, 9), 'm15.5 8.5-2 5-5 2 2-5z'],
  copy: ['M8 8h12v12H8z', 'M16 8V4H4v12h4'],
  users: [c(9, 8, 3.5), 'M2.5 20c.8-3.6 3.4-5.5 6.5-5.5s5.7 1.9 6.5 5.5M16 4.6a3.5 3.5 0 0 1 0 6.8M18 14.8c2 .7 3.2 2.5 3.6 5.2'],
  clock: [c(12, 12, 9), 'M12 7v5l3 2'],
  bolt: ['M13 2 4 14h7l-1 8 9-12h-7z'],
  sliders: ['M4 6h9M19 6h1M4 12h3M13 12h7M4 18h11M21 18h-1', c(16, 6, 2.5), c(10, 12, 2.5), c(18, 18, 2.5)],
  gift: ['M3 8h18v13H3z', 'M12 8v13M3 12h18M12 8c-1.5-3-5-4-5-1.5S10 8 12 8zM12 8c1.5-3 5-4 5-1.5S14 8 12 8z'],
  plus: ['M12 5v14M5 12h14'],
  more: ['M5 12h.01M12 12h.01M19 12h.01'],
  shield: ['M12 3 4 6v6c0 4.5 3.4 8 8 9 4.6-1 8-4.5 8-9V6z'],
  crown: ['M3 8l4 4 5-7 5 7 4-4-2 11H5z'],
  chevron: ['m9 6 6 6-6 6']
};
function Icon({ name, size = 22, stroke = 2 }) {
  return html`<svg width=${size} height=${size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width=${stroke} stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    ${(ICONS[name] || []).map((d) => html`<path d=${d} />`)}
  </svg>`;
}
function Logo({ color = '#163300' }) {
  return html`<div class="logo" style=${{ color }}><svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true">${ICONS.logo.map((d) => html`<path d=${d} />`)}<path d=${c(12, 12, 1.6)} fill="currentColor" /></svg>manhunty</div>`;
}
function Avatar({ id, name, online }) {
  const [bg, fg] = avatarColor(id);
  return html`<span class="avatar" style=${{ background: bg, color: fg }}>${initials(name)}${online === undefined ? null : html`<span class=${'dot' + (online ? '' : ' off')}></span>`}</span>`;
}
function Switch({ on, onChange, label }) {
  return html`<button type="button" class="switch" role="switch" aria-checked=${on ? 'true' : 'false'} aria-label=${label} onClick=${() => onChange(!on)}><span></span></button>`;
}

// ---------- device hooks ----------
const DEFAULT_SIM_POS = { lat: 40.7812, lng: -73.9665, acc: 5 }; // Central Park, used only in test mode without GPS
// Test mode only: ?at=lat,lng starts the simulated player at that spot (kept for this tab).
const SIM_AT = (() => {
  try {
    const m = (params.get('at') || '').match(/^\s*(-?\d{1,2}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)\s*$/);
    if (m && Math.abs(+m[1]) <= 90 && Math.abs(+m[2]) <= 180) sessionStorage.setItem('mh_sim_at', JSON.stringify({ lat: +m[1], lng: +m[2], acc: 5 }));
    return JSON.parse(sessionStorage.getItem('mh_sim_at'));
  } catch (e) { return null; }
})();

// Indoor GPS (malls, stations) jumps around. This filter keeps positions steady:
// it drops fixes that imply impossible speed, ignores very rough fixes when a good one is recent,
// and smooths the rest with a simple Kalman filter weighted by each fix's accuracy.
function makeGpsFilter() {
  let est = null; // { lat, lng, variance (m^2), t }
  let rejected = 0;
  const MAX_SPEED = 7; // m/s, a fast run
  return function filter(raw) {
    const t = raw.t;
    const acc = Math.max(3, raw.acc || 50);
    if (!est) {
      est = { lat: raw.lat, lng: raw.lng, variance: acc * acc, t };
      return { ...raw, acc: Math.round(acc), rawAcc: raw.acc, weak: acc > 35 };
    }
    const dt = Math.max(0.2, (t - est.t) / 1000);
    const d = haversine(est, raw);
    const estAcc = Math.sqrt(est.variance);
    // A rough fix while we recently had a good one: keep the good one.
    if (acc > 80 && estAcc < 40 && dt < 20) {
      return { lat: est.lat, lng: est.lng, acc: Math.round(estAcc), rawAcc: raw.acc, heading: raw.heading, t: est.t, weak: true };
    }
    // A jump faster than anyone can run, not explained by the accuracy: skip it, unless it keeps happening.
    if (d - acc - estAcc > MAX_SPEED * dt && rejected < 3) {
      rejected += 1;
      return { lat: est.lat, lng: est.lng, acc: Math.round(estAcc), rawAcc: raw.acc, heading: raw.heading, t: est.t, weak: acc > 35 };
    }
    if (rejected >= 3) est.variance = acc * acc * 4; // we really moved: trust the new fixes
    rejected = 0;
    est.variance += dt * MAX_SPEED * MAX_SPEED * 0.25;
    const k = est.variance / (est.variance + acc * acc);
    est.lat += k * (raw.lat - est.lat);
    est.lng += k * (raw.lng - est.lng);
    est.variance = (1 - k) * est.variance;
    est.t = t;
    return { lat: est.lat, lng: est.lng, acc: Math.round(Math.sqrt(est.variance)), rawAcc: raw.acc, heading: raw.heading, t, weak: acc > 35 };
  };
}

function useGeo(sim) {
  const [geo, setGeo] = useState({ pos: null, error: null, status: 'idle' });
  const watch = useRef(null);
  const filterRef = useRef(makeGpsFilter());
  const start = useCallback(() => {
    if (!window.isSecureContext) {
      setGeo((g) => ({ ...g, status: 'error', error: 'Real GPS only works on an https link. On this local link, turn on Test mode in Settings and move by tapping the map.' }));
      return;
    }
    if (!('geolocation' in navigator)) {
      setGeo((g) => ({ ...g, status: 'error', error: 'This browser can’t share location.' }));
      return;
    }
    if (watch.current != null) return;
    setGeo((g) => ({ ...g, status: g.pos ? 'on' : 'asking' }));
    watch.current = navigator.geolocation.watchPosition(
      (p) => setGeo({ pos: { ...filterRef.current({ lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy, heading: Number.isFinite(p.coords.heading) && p.coords.speed > 0.5 ? p.coords.heading : null, t: Date.now() }), alt: p.coords.altitude, altAcc: p.coords.altitudeAccuracy }, error: null, status: 'on' }),
      (err) => {
        if (err.code === 1) {
          navigator.geolocation.clearWatch(watch.current);
          watch.current = null;
          setGeo((g) => ({ ...g, status: 'denied', error: 'Location is blocked. Allow location for this site in your browser settings, then reload the page.' }));
        } else {
          setGeo((g) => ({ ...g, status: g.pos ? 'on' : 'waiting', error: g.pos ? null : 'Looking for GPS. Step outside or wait a moment.' }));
        }
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 }
    );
  }, []);
  useEffect(() => {
    if (navigator.permissions && navigator.permissions.query) {
      navigator.permissions.query({ name: 'geolocation' }).then((r) => { if (r.state === 'granted') start(); }).catch(() => {});
    }
    return () => { if (watch.current != null) navigator.geolocation.clearWatch(watch.current); };
  }, [start]);

  const [simPos, setSimPos] = useState(null);
  useEffect(() => {
    if (sim && !simPos) setSimPos(SIM_AT ? { ...SIM_AT } : geo.pos ? { ...geo.pos } : { ...DEFAULT_SIM_POS });
  }, [sim, geo.pos, simPos]);

  return { ...geo, pos: sim ? simPos : geo.pos, realPos: geo.pos, start, setSimPos };
}

function useHeading() {
  const [heading, setHeading] = useState(null);
  const [needsTap, setNeedsTap] = useState(typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function');
  const listen = useCallback(() => {
    const onAbs = (e) => { if (e.absolute && e.alpha != null) setHeading((360 - e.alpha) % 360); };
    const onRel = (e) => { if (e.webkitCompassHeading != null) setHeading(e.webkitCompassHeading); };
    window.addEventListener('deviceorientationabsolute', onAbs);
    window.addEventListener('deviceorientation', onRel);
  }, []);
  useEffect(() => { if (!needsTap) listen(); }, [needsTap, listen]);
  const enable = useCallback(async () => {
    try {
      const r = await DeviceOrientationEvent.requestPermission();
      if (r === 'granted') { setNeedsTap(false); }
    } catch (e) { setNeedsTap(false); }
  }, []);
  return { heading, needsTap, enable };
}

function useWakeLock(active) {
  useEffect(() => {
    if (!active || !('wakeLock' in navigator)) return undefined;
    let lock = null;
    const get = () => navigator.wakeLock.request('screen').then((l) => { lock = l; }).catch(() => {});
    get();
    const onVis = () => { if (document.visibilityState === 'visible') get(); };
    document.addEventListener('visibilitychange', onVis);
    return () => { document.removeEventListener('visibilitychange', onVis); if (lock) lock.release().catch(() => {}); };
  }, [active]);
}

let audioCtx = null;
function unlockAudio() {
  try { if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)(); if (audioCtx.state === 'suspended') audioCtx.resume(); } catch (e) { /* no audio */ }
}
function beep(freq = 880, ms = 180) {
  try {
    if (!audioCtx) return;
    const o = audioCtx.createOscillator(); const g = audioCtx.createGain();
    o.frequency.value = freq; o.type = 'square'; g.gain.value = 0.08;
    o.connect(g); g.connect(audioCtx.destination); o.start(); o.stop(audioCtx.currentTime + ms / 1000);
  } catch (e) { /* no audio */ }
}

// ---------- map ----------
const TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const TILE_ATTR = '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors';

function OsmMapView({ myPos, myTeam, myHeading, markers = [], zone, onMapClick, recenterKey, now, decoy, follow = true, myFloor = 0, floorsOn = false }) {
  const el = useRef(null);
  const map = useRef(null);
  const zoneLayer = useRef(null);
  const others = useRef(new Map());
  const me = useRef(null);
  const accCircle = useRef(null);
  const following = useRef(follow);
  const [isFollowing, setIsFollowing] = useState(follow);
  const centered = useRef(false);

  useEffect(() => {
    const start = myPos ? [myPos.lat, myPos.lng] : zone ? [zone.lat, zone.lng] : [51.505, -0.09];
    const startZoom = zone && zone.radius < 200 ? 19 : 18;
    const m = L.map(el.current, { zoomControl: false, attributionControl: true }).setView(start, myPos || zone ? startZoom : 13);
    L.tileLayer(TILE_URL, { maxZoom: 21, maxNativeZoom: 19, attribution: TILE_ATTR }).addTo(m);
    m.setMaxZoom(21);
    zoneLayer.current = L.layerGroup().addTo(m);
    map.current = m;
    if (myPos) centered.current = true;
    // Stop following when the player drags the map; the locate button turns it back on.
    m.on('dragstart', () => { following.current = false; setIsFollowing(false); });
    // Markers glide between GPS fixes, but not while the map zooms.
    let t = null;
    m.on('zoomstart', () => { clearTimeout(t); if (el.current) el.current.classList.add('mh-nosmooth'); });
    m.on('zoomend', () => { t = setTimeout(() => { if (el.current) el.current.classList.remove('mh-nosmooth'); }, 80); });
    const ro = new ResizeObserver(() => m.invalidateSize());
    ro.observe(el.current);
    return () => { ro.disconnect(); m.remove(); map.current = null; others.current = new Map(); me.current = null; accCircle.current = null; };
  }, []);

  useEffect(() => {
    const m = map.current;
    if (!m || !onMapClick) return undefined;
    const fn = (e) => onMapClick({ lat: e.latlng.lat, lng: e.latlng.lng });
    m.on('click', fn);
    return () => m.off('click', fn);
  }, [onMapClick]);

  // Follow the player as they move.
  useEffect(() => {
    const m = map.current;
    if (!m || !myPos) return;
    if (!centered.current) { m.setView([myPos.lat, myPos.lng], zone && zone.radius < 200 ? 19 : 18); centered.current = true; return; }
    if (following.current) m.panTo([myPos.lat, myPos.lng], { animate: true, duration: 0.8, easeLinearity: 1 });
  }, [myPos && myPos.lat, myPos && myPos.lng]);

  useEffect(() => {
    if (!recenterKey || !map.current || !myPos) return;
    following.current = true;
    setIsFollowing(true);
    map.current.setView([myPos.lat, myPos.lng], Math.max(map.current.getZoom(), 18));
  }, [recenterKey]);

  // Play zone
  useEffect(() => {
    const g = zoneLayer.current;
    if (!g) return;
    g.clearLayers();
    if (zone) {
      L.circle([zone.lat, zone.lng], { radius: zone.radius, color: '#163300', weight: 3, dashArray: '10 8', fillColor: '#9FE870', fillOpacity: 0.12, interactive: false }).addTo(g);
      if (zone.startRadius && zone.startRadius !== zone.radius) L.circle([zone.lat, zone.lng], { radius: zone.startRadius, color: '#163300', weight: 1, opacity: 0.35, fill: false, interactive: false }).addTo(g);
    }
  }, [zone && zone.lat, zone && zone.lng, zone && zone.radius, zone && zone.startRadius]);

  // Other players: one marker each, moved in place so it glides.
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    const list = [...markers];
    if (decoy) list.push({ id: 'my-decoy', name: 'Your decoy', team: 'chaser', kind: 'ping', lat: decoy.lat, lng: decoy.lng, label: 'Your decoy' });
    const seen = new Set();
    for (const mk of list) {
      const key = `${mk.id}:${mk.kind}`;
      seen.add(key);
      const age = mk.kind === 'ping' && mk.at ? ` · ${clock(now - mk.at)} ago` : '';
      const fuzzy = mk.acc && mk.acc > 25 ? ` · ±${dist(mk.acc)}` : '';
      const floorTag = floorsOn && Number.isFinite(mk.floor) ? ` · ${floorLabel(mk.floor)}` : '';
      const otherFloor = floorsOn && Number.isFinite(mk.floor) && mk.floor !== myFloor ? ' otherfloor' : '';
      const label = mk.label || `${mk.name}${floorTag}${mk.kind === 'chase' ? ' · live' : ''}${age}${fuzzy}`;
      const htmlStr = `<div class="pin ${esc(mk.team)} ${mk.kind === 'ping' ? 'ping' : mk.kind === 'chase' ? 'chase' : ''}${otherFloor}"><div class="b">${esc(mk.id === 'my-decoy' ? 'D' : initials(mk.name))}</div><div class="l">${esc(label)}</div></div>`;
      let rec = others.current.get(key);
      if (!rec) {
        const marker = L.marker([mk.lat, mk.lng], { icon: L.divIcon({ className: 'mh-smooth', iconSize: [0, 0], html: htmlStr }), keyboard: false, interactive: false }).addTo(m);
        rec = { marker, html: htmlStr, ring: null };
        others.current.set(key, rec);
      } else {
        const ll = rec.marker.getLatLng();
        if (ll.lat !== mk.lat || ll.lng !== mk.lng) rec.marker.setLatLng([mk.lat, mk.lng]);
        if (rec.html !== htmlStr) { rec.marker.setIcon(L.divIcon({ className: 'mh-smooth', iconSize: [0, 0], html: htmlStr })); rec.html = htmlStr; }
      }
      // How sure the position is: a soft ring sized by GPS accuracy.
      const ringColor = mk.team === 'chaser' ? '#320707' : '#163300';
      if (mk.acc && mk.acc > 12) {
        if (!rec.ring) rec.ring = L.circle([mk.lat, mk.lng], { radius: mk.acc, color: ringColor, weight: 1, opacity: 0.4, fillOpacity: 0.07, interactive: false }).addTo(m);
        else { rec.ring.setLatLng([mk.lat, mk.lng]); rec.ring.setRadius(mk.acc); }
      } else if (rec.ring) { rec.ring.remove(); rec.ring = null; }
    }
    for (const [key, rec] of others.current) {
      if (!seen.has(key)) { rec.marker.remove(); if (rec.ring) rec.ring.remove(); others.current.delete(key); }
    }
  }, [markers, decoy, Math.floor(now / 1000), myFloor, floorsOn]);

  // You: a dot that moves with your phone and points the way you face.
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    if (!myPos) {
      if (me.current) { me.current.marker.remove(); me.current = null; }
      if (accCircle.current) { accCircle.current.remove(); accCircle.current = null; }
      return;
    }
    const ll = [myPos.lat, myPos.lng];
    const rot = myHeading == null ? null : Math.round(myHeading / 5) * 5;
    const cone = rot == null ? '' : `<span class="me-cone" style="transform:rotate(${rot}deg)"></span>`;
    const htmlStr = `<div class="me-dot ${esc(myTeam || 'runner')}">${cone}</div>`;
    if (!me.current) {
      const marker = L.marker(ll, { icon: L.divIcon({ className: 'mh-smooth', iconSize: [0, 0], html: htmlStr }), interactive: false, keyboard: false, zIndexOffset: 1000 }).addTo(m);
      me.current = { marker, html: htmlStr };
    } else {
      me.current.marker.setLatLng(ll);
      if (me.current.html !== htmlStr) { me.current.marker.setIcon(L.divIcon({ className: 'mh-smooth', iconSize: [0, 0], html: htmlStr })); me.current.html = htmlStr; }
    }
    const acc = myPos.acc || 0;
    if (acc > 12) {
      if (!accCircle.current) accCircle.current = L.circle(ll, { radius: acc, color: '#163300', weight: 0, fillOpacity: 0.08, interactive: false }).addTo(m);
      else { accCircle.current.setLatLng(ll); accCircle.current.setRadius(acc); }
    } else if (accCircle.current) { accCircle.current.remove(); accCircle.current = null; }
  }, [myPos && myPos.lat, myPos && myPos.lng, myPos && myPos.acc, myTeam, myHeading == null ? null : Math.round(myHeading / 5)]);

  return html`<div class="map" ref=${el} role="application" aria-label=${isFollowing ? 'Game map, following you' : 'Game map'}></div>`;
}

// ---------- Google Maps (used when the server has GOOGLE_MAPS_KEY; otherwise OpenStreetMap) ----------
const MAPS = { provider: 'osm', failed: false };
let gmLoad = null;
function loadGoogleMaps() {
  if (gmLoad) return gmLoad;
  gmLoad = fetch('/api/config', { cache: 'no-store' })
    .then((r) => r.json())
    .then((cfg) => {
      if (!cfg.googleMapsKey) return false;
      return new Promise((resolve) => {
        const fail = () => {
          MAPS.provider = 'osm';
          MAPS.failed = true;
          window.dispatchEvent(new Event('mh-maps'));
          resolve(false);
        };
        // Google calls this when the key is wrong, not allowed on this site, or billing is off.
        window.gm_authFailure = fail;
        window.__mhMapsReady = () => {
          google.maps.importLibrary('maps').then(() => {
            if (MAPS.failed) return;
            MAPS.provider = 'google';
            window.dispatchEvent(new Event('mh-maps'));
            resolve(true);
          }).catch(fail);
        };
        const s = document.createElement('script');
        s.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(cfg.googleMapsKey)}&v=weekly&loading=async&callback=__mhMapsReady`;
        s.async = true;
        s.onerror = fail;
        document.head.appendChild(s);
        setTimeout(() => { if (MAPS.provider !== 'google') fail(); }, 15000);
      });
    })
    .catch(() => false);
  return gmLoad;
}

function useMapProvider() {
  const [provider, setProvider] = useState(MAPS.provider);
  useEffect(() => {
    const on = () => setProvider(MAPS.provider);
    window.addEventListener('mh-maps', on);
    loadGoogleMaps();
    on();
    return () => window.removeEventListener('mh-maps', on);
  }, []);
  return provider;
}

function MapView(props) {
  const provider = useMapProvider();
  return provider === 'google' ? html`<${GoogleMapView} key="google" ...${props} />` : html`<${OsmMapView} key="osm" ...${props} />`;
}

// An HTML marker on a Google map (players, decoys, you), so markers look the same on both maps.
let HtmlOverlay = null;
function htmlOverlayClass() {
  if (HtmlOverlay) return HtmlOverlay;
  HtmlOverlay = class extends google.maps.OverlayView {
    constructor(pos, htmlStr, z) {
      super();
      this.pos = pos;
      this.htmlStr = htmlStr;
      this.z = z || 0;
      this.div = null;
    }
    onAdd() {
      this.div = document.createElement('div');
      this.div.className = 'gm-html mh-smooth';
      this.div.style.zIndex = String(this.z);
      this.div.innerHTML = this.htmlStr;
      this.getPanes().overlayMouseTarget.appendChild(this.div);
    }
    draw() {
      if (!this.div) return;
      const p = this.getProjection().fromLatLngToDivPixel(new google.maps.LatLng(this.pos.lat, this.pos.lng));
      if (p) this.div.style.transform = `translate(${p.x}px, ${p.y}px)`;
    }
    onRemove() {
      if (this.div) { this.div.remove(); this.div = null; }
    }
    setPos(pos) { this.pos = pos; this.draw(); }
    setHtml(h) { this.htmlStr = h; if (this.div) this.div.innerHTML = h; }
  };
  return HtmlOverlay;
}

function GoogleMapView({ myPos, myTeam, myHeading, markers = [], zone, onMapClick, recenterKey, now, decoy, follow = true, myFloor = 0, floorsOn = false }) {
  const el = useRef(null);
  const map = useRef(null);
  const zoneCircles = useRef([]);
  const others = useRef(new Map());
  const me = useRef(null);
  const accCircle = useRef(null);
  const following = useRef(follow);
  const centered = useRef(false);

  useEffect(() => {
    const start = myPos ? { lat: myPos.lat, lng: myPos.lng } : zone ? { lat: zone.lat, lng: zone.lng } : { lat: 51.505, lng: -0.09 };
    const zoom = myPos || zone ? (zone && zone.radius < 200 ? 19 : 18) : 13;
    const m = new google.maps.Map(el.current, {
      center: start,
      zoom,
      maxZoom: 21,
      disableDefaultUI: true,
      clickableIcons: false,
      gestureHandling: 'greedy',
      keyboardShortcuts: false
    });
    map.current = m;
    if (myPos) centered.current = true;
    const ls = [
      m.addListener('dragstart', () => { following.current = false; }),
      m.addListener('zoom_changed', () => { if (el.current) el.current.classList.add('mh-nosmooth'); }),
      m.addListener('idle', () => { if (el.current) el.current.classList.remove('mh-nosmooth'); })
    ];
    return () => {
      ls.forEach((l) => l.remove());
      others.current.forEach((r) => { r.ov.setMap(null); if (r.ring) r.ring.setMap(null); });
      others.current = new Map();
      if (me.current) { me.current.ov.setMap(null); me.current = null; }
      if (accCircle.current) { accCircle.current.setMap(null); accCircle.current = null; }
      zoneCircles.current.forEach((c) => c.setMap(null));
      zoneCircles.current = [];
      map.current = null;
    };
  }, []);

  useEffect(() => {
    const m = map.current;
    if (!m || !onMapClick) return undefined;
    const l = m.addListener('click', (e) => onMapClick({ lat: e.latLng.lat(), lng: e.latLng.lng() }));
    return () => l.remove();
  }, [onMapClick]);

  useEffect(() => {
    const m = map.current;
    if (!m || !myPos) return;
    const ll = { lat: myPos.lat, lng: myPos.lng };
    if (!centered.current) { m.setCenter(ll); m.setZoom(zone && zone.radius < 200 ? 19 : 18); centered.current = true; return; }
    if (following.current) m.panTo(ll);
  }, [myPos && myPos.lat, myPos && myPos.lng]);

  useEffect(() => {
    if (!recenterKey || !map.current || !myPos) return;
    following.current = true;
    map.current.panTo({ lat: myPos.lat, lng: myPos.lng });
    if (map.current.getZoom() < 18) map.current.setZoom(18);
  }, [recenterKey]);

  useEffect(() => {
    const m = map.current;
    if (!m) return;
    zoneCircles.current.forEach((c) => c.setMap(null));
    zoneCircles.current = [];
    if (zone) {
      zoneCircles.current.push(new google.maps.Circle({ map: m, center: { lat: zone.lat, lng: zone.lng }, radius: zone.radius, strokeColor: '#163300', strokeWeight: 3, strokeOpacity: 0.9, fillColor: '#9FE870', fillOpacity: 0.12, clickable: false }));
      if (zone.startRadius && zone.startRadius !== zone.radius) {
        zoneCircles.current.push(new google.maps.Circle({ map: m, center: { lat: zone.lat, lng: zone.lng }, radius: zone.startRadius, strokeColor: '#163300', strokeWeight: 1, strokeOpacity: 0.35, fillOpacity: 0, clickable: false }));
      }
    }
  }, [zone && zone.lat, zone && zone.lng, zone && zone.radius, zone && zone.startRadius]);

  useEffect(() => {
    const m = map.current;
    if (!m) return;
    const Overlay = htmlOverlayClass();
    const list = [...markers];
    if (decoy) list.push({ id: 'my-decoy', name: 'Your decoy', team: 'chaser', kind: 'ping', lat: decoy.lat, lng: decoy.lng, label: 'Your decoy' });
    const seen = new Set();
    for (const mk of list) {
      const key = `${mk.id}:${mk.kind}`;
      seen.add(key);
      const age = mk.kind === 'ping' && mk.at ? ` · ${clock(now - mk.at)} ago` : '';
      const fuzzy = mk.acc && mk.acc > 25 ? ` · ±${dist(mk.acc)}` : '';
      const floorTag = floorsOn && Number.isFinite(mk.floor) ? ` · ${floorLabel(mk.floor)}` : '';
      const otherFloor = floorsOn && Number.isFinite(mk.floor) && mk.floor !== myFloor ? ' otherfloor' : '';
      const label = mk.label || `${mk.name}${floorTag}${mk.kind === 'chase' ? ' · live' : ''}${age}${fuzzy}`;
      const htmlStr = `<div class="pin ${esc(mk.team)} ${mk.kind === 'ping' ? 'ping' : mk.kind === 'chase' ? 'chase' : ''}${otherFloor}"><div class="b">${esc(mk.id === 'my-decoy' ? 'D' : initials(mk.name))}</div><div class="l">${esc(label)}</div></div>`;
      let rec = others.current.get(key);
      if (!rec) {
        const ov = new Overlay({ lat: mk.lat, lng: mk.lng }, htmlStr, 10);
        ov.setMap(m);
        rec = { ov, html: htmlStr, ring: null };
        others.current.set(key, rec);
      } else {
        if (rec.ov.pos.lat !== mk.lat || rec.ov.pos.lng !== mk.lng) rec.ov.setPos({ lat: mk.lat, lng: mk.lng });
        if (rec.html !== htmlStr) { rec.ov.setHtml(htmlStr); rec.html = htmlStr; }
      }
      const ringColor = mk.team === 'chaser' ? '#320707' : '#163300';
      if (mk.acc && mk.acc > 12) {
        if (!rec.ring) rec.ring = new google.maps.Circle({ map: m, center: { lat: mk.lat, lng: mk.lng }, radius: mk.acc, strokeColor: ringColor, strokeWeight: 1, strokeOpacity: 0.4, fillColor: ringColor, fillOpacity: 0.07, clickable: false });
        else { rec.ring.setCenter({ lat: mk.lat, lng: mk.lng }); rec.ring.setRadius(mk.acc); }
      } else if (rec.ring) { rec.ring.setMap(null); rec.ring = null; }
    }
    for (const [key, rec] of others.current) {
      if (!seen.has(key)) { rec.ov.setMap(null); if (rec.ring) rec.ring.setMap(null); others.current.delete(key); }
    }
  }, [markers, decoy, Math.floor(now / 1000), myFloor, floorsOn]);

  useEffect(() => {
    const m = map.current;
    if (!m) return;
    if (!myPos) {
      if (me.current) { me.current.ov.setMap(null); me.current = null; }
      if (accCircle.current) { accCircle.current.setMap(null); accCircle.current = null; }
      return;
    }
    const ll = { lat: myPos.lat, lng: myPos.lng };
    const rot = myHeading == null ? null : Math.round(myHeading / 5) * 5;
    const cone = rot == null ? '' : `<span class="me-cone" style="transform:rotate(${rot}deg)"></span>`;
    const htmlStr = `<div class="me-dot ${esc(myTeam || 'runner')}">${cone}</div>`;
    if (!me.current) {
      const Overlay = htmlOverlayClass();
      const ov = new Overlay(ll, htmlStr, 1000);
      ov.setMap(m);
      me.current = { ov, html: htmlStr };
    } else {
      me.current.ov.setPos(ll);
      if (me.current.html !== htmlStr) { me.current.ov.setHtml(htmlStr); me.current.html = htmlStr; }
    }
    const acc = myPos.acc || 0;
    if (acc > 12) {
      if (!accCircle.current) accCircle.current = new google.maps.Circle({ map: m, center: ll, radius: acc, strokeWeight: 0, fillColor: '#163300', fillOpacity: 0.08, clickable: false });
      else { accCircle.current.setCenter(ll); accCircle.current.setRadius(acc); }
    } else if (accCircle.current) { accCircle.current.setMap(null); accCircle.current = null; }
  }, [myPos && myPos.lat, myPos && myPos.lng, myPos && myPos.acc, myTeam, myHeading == null ? null : Math.round(myHeading / 5)]);

  return html`<div class="map" ref=${el} role="application" aria-label="Game map"></div>`;
}

// ---------- compass ----------
function Compass({ items, heading }) {
  const rot = heading == null ? 0 : heading;
  const R = 118;
  const pt = (deg, r) => {
    const a = ((deg - rot) * Math.PI) / 180;
    return { x: 150 + r * Math.sin(a), y: 150 - r * Math.cos(a) };
  };
  const n = pt(0, 132);
  return html`<svg class="compass" viewBox="0 0 300 300" role="img" aria-label=${items.length ? items.map((i) => `${i.name} ${compassWord(i.bearing)}${i.distance != null ? ', ' + dist(i.distance) : ''}`).join('; ') : 'No chasers to show'}>
    <circle cx="150" cy="150" r="148" fill="#163300" />
    <circle cx="150" cy="150" r=${R} fill="none" stroke="#9FE870" stroke-opacity="0.25" stroke-width="1.5" />
    <circle cx="150" cy="150" r="70" fill="none" stroke="#9FE870" stroke-opacity="0.18" stroke-width="1.5" />
    <text x=${n.x} y=${n.y + 5} text-anchor="middle" fill="#9FE870" font-family="Inter, sans-serif" font-weight="800" font-size="15">N</text>
    ${items.map((i) => {
      const p = pt(i.bearing, R);
      const lp = pt(i.bearing, 78);
      return html`<g>
        <line x1="150" y1="150" x2=${p.x} y2=${p.y} stroke="#FFC091" stroke-width="3" stroke-dasharray="6 6" />
        <circle cx=${p.x} cy=${p.y} r="18" fill="#FFC091" stroke="#fff" stroke-width="3" />
        <text x=${p.x} y=${p.y + 4} text-anchor="middle" fill="#320707" font-family="Inter, sans-serif" font-weight="800" font-size="11">${initials(i.name)}</text>
        <text x=${lp.x} y=${lp.y + 4} text-anchor="middle" fill="#fff" font-family="Inter, sans-serif" font-weight="700" font-size="12">${i.distance != null ? dist(i.distance) : ''}</text>
        ${i.floorDiff ? html`<text x=${lp.x} y=${lp.y + 19} text-anchor="middle" fill="#FFC091" font-family="Inter, sans-serif" font-weight="800" font-size="11">${Math.abs(i.floorDiff)} ${i.floorDiff > 0 ? 'up' : 'down'}</text>` : null}
      </g>`;
    })}
    <circle cx="150" cy="150" r="12" fill="#9FE870" stroke="#fff" stroke-width="4" />
  </svg>`;
}

// ---------- screens: before a game ----------
function GeoStatus({ geo, sim }) {
  if (sim) {
    return html`<div class="geo"><span class="chip test">Test mode</span><span class="grow">GPS is simulated. Tap the map or use the arrows to move.</span></div>`;
  }
  if (geo.status === 'on' && geo.realPos) {
    return html`<div class="geo ok"><${Icon} name="locate" /><span class="grow">GPS on · accurate to ${dist(geo.realPos.acc)}</span></div>`;
  }
  if (geo.status === 'denied' || geo.status === 'error') {
    return html`<div class="geo bad" role="alert"><${Icon} name="warn" /><span class="grow">${geo.error}</span></div>`;
  }
  return html`<div class="geo"><${Icon} name="locate" /><span class="grow">${geo.status === 'idle' ? 'Manhunty needs your location during a game.' : geo.error || 'Finding your location…'}</span>
    ${geo.status === 'idle' ? html`<button class="btn dark small" type="button" onClick=${geo.start}>Turn on</button>` : null}</div>`;
}

// ---------- profile tabs: Play, Friends, History, Shop, Settings ----------
const TABS = [
  ['play', 'Play', 'logo'],
  ['friends', 'Friends', 'users'],
  ['history', 'History', 'clock'],
  ['shop', 'Shop', 'bolt'],
  ['settings', 'Settings', 'sliders']
];
const POWER_INFO = {
  scan: ['Scan', 'Every runner’s position, right now', 'chaser'],
  decoy: ['Decoy', 'Runners see a fake chaser where you drop it', 'chaser'],
  stealth: ['Stealth', 'Your team skips the next location update', 'runner'],
  map: ['Map', 'All runners see everyone on the map', 'runner'],
  blackout: ['Blackout', 'The other team’s screens go dark', 'any']
};
const MODE_NAMES = { manhunt: 'Manhunt', family: 'Family', hide: 'Hide & Seek' };

function ago(t) {
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 7 * 86400) return `${Math.floor(s / 86400)} d ago`;
  return new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function TabBar({ tab, setTab }) {
  return html`<nav class="tabbar" aria-label="Sections">
    ${TABS.map(([id, label, icon]) => html`<button type="button" class=${'tab' + (tab === id ? ' on' : '')} aria-current=${tab === id ? 'page' : null} onClick=${() => setTab(id)}>
      <span class="tab-ic"><${Icon} name=${icon} /></span>${label}</button>`)}
  </nav>`;
}

function CoinPill({ coins, onClick }) {
  return html`<button type="button" class="coin-pill" aria-label=${`${coins} coins, open shop`} onClick=${onClick}>
    <svg width="22" height="22" viewBox="0 0 24 24" fill="#FFEB69" stroke="#3A341C" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d=${c(12, 12, 9)} /><path d="M12 7.5v9M9.5 9.5h3.75a1.75 1.75 0 0 1 0 3.5h-2.5a1.75 1.75 0 0 0 0 3.5H14.5" fill="none" /></svg>
    ${coins.toLocaleString()}</button>`;
}

function PlayTab({ profile, name, setName, saveName, onHost, onJoin, geo, sim, profileApi, goTab, joinCode, toast, onGpsCheck }) {
  const needsName = !profile || profile.name === 'Player';
  const online = profile ? profile.friends.filter((f) => f.online).slice(0, 4) : [];
  return html`<div class="scroll tab-scroll">
    <div class="row between">
      <div class="row" style="gap:10px">
        <${Avatar} id=${profile ? profile.id : 'me'} name=${profile ? profile.name : name || '?'} />
        <div><div class="muted small" style="font-weight:600">Level ${profile ? profile.level : 1}</div><div style="font-weight:700;font-size:16px">${profile ? profile.name : 'Welcome'}</div></div>
      </div>
      ${profile ? html`<${CoinPill} coins=${profile.coins} onClick=${() => goTab('shop')} />` : null}
    </div>
    <h1 class="display" style="font-size:46px">Ready to<br />hunt?</h1>
    ${needsName ? html`<div class="card stack">
      <label for="name" style="font-weight:700">What should others call you?</label>
      <div class="row"><input id="name" class="input grow" maxlength="20" autocomplete="nickname" value=${name} onInput=${(e) => setName(e.target.value)} onKeyDown=${(e) => { if (e.key === 'Enter') saveName(); }} placeholder="Your name" />
        <button type="button" class="btn dark small" onClick=${saveName} disabled=${!name.trim()}>Save</button></div>
    </div>` : null}
    <div class="grid2">
      <button type="button" class="big-card lime" onClick=${onHost}>
        <span class="big-ic dark"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg></span>
        <span><span class="big-t">Host a game</span><span class="big-d">Set the rules, share a code</span></span>
      </button>
      <button type="button" class="big-card forest" onClick=${onJoin}>
        <span class="big-ic lime"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12h12M12 6l6 6-6 6" /></svg></span>
        <span><span class="big-t">Join game</span><span class="big-d" style="color:#fff">Got a 5-digit code?</span></span>
      </button>
    </div>
    ${profile && profile.invites.map((i) => html`<div class="row card" style="padding:12px 14px">
      <${Avatar} id=${i.fromId} name=${i.from} />
      <span class="grow"><strong style="display:block;font-size:14px">${i.from} invited you</strong><span class="muted small">${MODE_NAMES[i.mode] || 'Manhunt'} · code ${i.code}</span></span>
      <button type="button" class="btn dark small" onClick=${() => joinCode(i.code)}>Join</button>
      <button type="button" class="icon-btn" style="background:none;width:36px" aria-label="Dismiss invite" onClick=${() => profileApi('dismissInvite', { code: i.code })}><${Icon} name="close" size=${16} /></button>
    </div>`)}
    ${profile && profile.bonusReady ? html`<div class="row card" style="padding:14px">
      <span class="avatar" style="background:var(--yellow);color:var(--gold)"><${Icon} name="gift" /></span>
      <span class="grow"><strong style="display:block;font-size:15px">Daily bonus</strong><span class="muted small">+${profile.dailyBonus} coins for power-ups</span></span>
      <button type="button" class="btn dark small" onClick=${async () => { const r = await profileApi('bonus'); if (r) toast(`+${profile.dailyBonus} coins`); }}>Claim</button>
    </div>` : null}
    <section class="stack">
      <div class="row between"><h2 style="margin:0;font-size:18px">Friends online</h2><button type="button" class="link-btn" onClick=${() => goTab('friends')}>See all</button></div>
      <div class="row" style="gap:14px;align-items:flex-start">
        ${online.map((f) => html`<div class="friend-mini"><${Avatar} id=${f.id} name=${f.name} online=${true} /><span>${f.name}</span></div>`)}
        <button type="button" class="friend-mini add" onClick=${() => goTab('friends')}><span class="avatar dashed"><${Icon} name="plus" /></span><span>Add</span></button>
      </div>
      ${online.length ? null : html`<p class="muted small">No friends online right now.</p>`}
    </section>
    <${GeoStatus} geo=${geo} sim=${sim} />
    ${sim ? null : html`<button type="button" class="btn ghost small" style="align-self:flex-start" onClick=${onGpsCheck}><${Icon} name="locate" size=${18} />Check GPS at this venue</button>`}
    <section class="stack">
      <h2 style="margin:0;font-size:18px">Game modes</h2>
      <div class="mode-strip">
        <div class="mode-tile"><span class="chip runner">Free</span><strong>Manhunt</strong><span>Chasers get updates, runners get a compass</span></div>
        <div class="mode-tile"><span class="chip runner">Free</span><strong>Family</strong><span>An adult referee sees everyone live</span></div>
        <div class="mode-tile dark"><span class="chip dark" style="background:var(--lime);color:var(--forest)">Pro</span><strong style="color:var(--lime)">Hide & Seek</strong><span>No updates, a shrinking zone</span></div>
      </div>
    </section>
  </div>`;
}

function FriendsTab({ profile, profileApi, toast }) {
  const [code, setCode] = useState('');
  const [removing, setRemoving] = useState(null);
  if (!profile) return html`<div class="scroll tab-scroll"><p class="muted">Loading…</p></div>`;
  const link = `${location.origin}/?friend=${profile.friendCode}`;
  const add = async (e) => {
    e.preventDefault();
    const r = await profileApi('addFriend', { friendCode: code });
    if (r) { setCode(''); toast('Friend added'); }
  };
  const share = async () => {
    try { if (navigator.share) { await navigator.share({ title: 'Add me on Manhunty', text: `My friend code is ${profile.friendCode}`, url: link }); return; } } catch (e) { return; }
    try { await navigator.clipboard.writeText(link); toast('Friend link copied'); } catch (e) { toast(`Friend code: ${profile.friendCode}`); }
  };
  const online = profile.friends.filter((f) => f.online);
  const offline = profile.friends.filter((f) => !f.online);
  const row = (f) => html`<div class="list-row">
    <${Avatar} id=${f.id} name=${f.name} online=${f.online} />
    <span class="grow"><span class="t" style="display:block">${f.name}</span><span class="d">${f.online ? f.status : `Seen ${ago(f.lastSeen)}`} · Level ${f.level}</span></span>
    ${removing === f.id
      ? html`<button type="button" class="btn danger small" onClick=${async () => { await profileApi('removeFriend', { friendId: f.id }); setRemoving(null); }}>Remove</button>
        <button type="button" class="icon-btn" style="background:none;width:36px" aria-label="Keep friend" onClick=${() => setRemoving(null)}><${Icon} name="close" size=${16} /></button>`
      : html`<button type="button" class="icon-btn" style="background:none" aria-label=${`Remove ${f.name}`} onClick=${() => setRemoving(f.id)}><${Icon} name="more" size=${18} /></button>`}
  </div>`;
  return html`<div class="scroll tab-scroll">
    <h1 class="display" style="font-size:42px">Friends</h1>
    <div class="card forest stack" style="gap:14px">
      <div><div class="small" style="font-weight:600;color:var(--lime)">Your friend code</div>
        <div class="num" style="font-size:36px;letter-spacing:.08em;color:var(--lime);margin-top:4px">${profile.friendCode}</div></div>
      <div class="grid2">
        <button type="button" class="btn primary small" onClick=${async () => { try { await navigator.clipboard.writeText(profile.friendCode); toast('Code copied'); } catch (e) { toast(`Friend code: ${profile.friendCode}`); } }}><${Icon} name="copy" size=${18} />Copy code</button>
        <button type="button" class="btn small" style="background:transparent;color:var(--lime);box-shadow:inset 0 0 0 2px var(--lime)" onClick=${share}><${Icon} name="share" size=${18} />Share link</button>
      </div>
    </div>
    <form class="field" onSubmit=${add}>
      <label for="friend-code">Add a friend by code</label>
      <div class="row"><input id="friend-code" class="input grow" maxlength="6" autocomplete="off" autocapitalize="characters" placeholder="e.g. KX92PL" value=${code} onInput=${(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))} style="letter-spacing:.08em" />
        <button type="submit" class="btn primary small" style="height:52px" disabled=${code.length !== 6}>Add</button></div>
      <p class="muted small" style="display:flex;gap:8px"><${Icon} name="shield" size=${16} />Adding is instant, with no request to accept. Only share your code with people you know.</p>
    </form>
    ${profile.friends.length === 0 ? html`<div class="card" style="text-align:center"><strong>No friends yet</strong><p class="muted" style="margin-top:6px">Share your code or link. When a friend adds you, they show up here and you can invite them from your lobby.</p></div>` : null}
    ${online.length ? html`<section><p class="label">Online · ${online.length}</p>${online.map(row)}</section>` : null}
    ${offline.length ? html`<section><p class="label">Offline · ${offline.length}</p>${offline.map(row)}</section>` : null}
  </div>`;
}

function HistoryTab({ profile }) {
  if (!profile) return html`<div class="scroll tab-scroll"><p class="muted">Loading…</p></div>`;
  const s = profile.stats;
  return html`<div class="scroll tab-scroll">
    <h1 class="display" style="font-size:42px">History</h1>
    <div class="grid3">
      <div class="stat dark"><span>Games</span><strong class="num">${s.games}</strong></div>
      <div class="stat"><span>Wins</span><strong class="num">${s.wins}</strong></div>
      <div class="stat"><span>Distance</span><strong class="num">${dist(s.distance)}</strong></div>
    </div>
    ${profile.history.length === 0 ? html`<div class="card" style="text-align:center"><strong>No games yet</strong><p class="muted" style="margin-top:6px">Finished games show up here with your role, result, distance and time played.</p></div>` : null}
    <div class="stack">
      ${profile.history.map((h) => html`<div class="hist">
        <span class=${'hist-badge ' + h.result}>${h.result === 'win' ? 'W' : h.result === 'loss' ? 'L' : 'R'}</span>
        <span class="grow"><strong style="display:block;font-size:15px">${MODE_NAMES[h.mode] || 'Manhunt'} · ${h.team === 'referee' ? 'Referee' : h.team === 'runner' ? 'Runner' : 'Chaser'}</strong>
          <span class="muted small">${ago(h.at)} · ${h.players} players · ${durLabel(Math.max(60, h.durationSec))} · ${dist(h.distance)}${h.catches ? ` · ${h.catches} catch${h.catches > 1 ? 'es' : ''}` : ''}</span></span>
      </div>`)}
    </div>
    <p class="muted small">History keeps roles, results, distance and play time. Routes, positions and chat are never saved.</p>
  </div>`;
}

function ShopTab({ profile, profileApi, toast }) {
  if (!profile) return html`<div class="scroll tab-scroll"><p class="muted">Loading…</p></div>`;
  const group = (label, kinds) => html`<section class="stack">
    <p class="label" style="margin-top:6px">${label}</p>
    ${kinds.map((k) => {
      const [name, desc, team] = POWER_INFO[k];
      const price = profile.prices[k];
      return html`<div class="row card line" style="padding:14px">
        <span class=${'power-ic ' + team}><${Icon} name=${k} size=${24} /></span>
        <span class="grow"><strong style="display:block;font-size:15px">${name}</strong><span class="muted small">${desc}</span></span>
        <span style="display:flex;flex-direction:column;align-items:flex-end;gap:4px">
          <button type="button" class="btn dark small" style="height:36px;font-size:13px;padding:0 12px" disabled=${profile.coins < price} onClick=${async () => { const r = await profileApi('buy', { kind: k }); if (r) toast(`${name} added`); }}>Buy · ${price}</button>
          <span class="muted small">You own ${profile.inventory[k] || 0}</span></span>
      </div>`;
    })}
  </section>`;
  return html`<div class="scroll tab-scroll">
    <h1 class="display" style="font-size:42px">Power-ups</h1>
    <div class="row card" style="background:var(--yellow);color:var(--gold);padding:18px">
      <svg width="48" height="48" viewBox="0 0 24 24" fill="#fff" stroke="#3A341C" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d=${c(12, 12, 9)} /><path d="M12 7.5v9M9.5 9.5h3.75a1.75 1.75 0 0 1 0 3.5h-2.5a1.75 1.75 0 0 0 0 3.5H14.5" fill="none" /></svg>
      <span class="grow"><span class="num" style="font-size:32px;display:block">${profile.coins.toLocaleString()}</span><span class="small" style="font-weight:600">coins · earned by playing</span></span>
      ${profile.bonusReady ? html`<button type="button" class="btn small" style="background:var(--gold);color:var(--yellow)" onClick=${async () => { const r = await profileApi('bonus'); if (r) toast(`+${profile.dailyBonus} coins`); }}>+${profile.dailyBonus} daily</button>` : html`<span class="small" style="font-weight:600;text-align:right">Bonus claimed<br />Back tomorrow</span>`}
    </div>
    <p class="muted small">Coins can’t be bought. Earn 10 per game, 20 more for a win and 15 for every catch, plus the daily bonus. Power-ups you buy are used in your games.</p>
    ${group('For chasers', ['scan', 'decoy'])}
    ${group('For runners', ['stealth', 'map'])}
    ${group('For both teams', ['blackout'])}
  </div>`;
}

function SettingsTab({ profile, profileApi, sim, setSim, units, setUnits, alarm, setAlarm, toast, onDeleted, onGpsCheck }) {
  const [name, setName] = useState(profile ? profile.name : '');
  const [editing, setEditing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  if (!profile) return html`<div class="scroll tab-scroll"><p class="muted">Loading…</p></div>`;
  const exportData = async () => {
    const r = await profileApi('export', {}, true);
    if (!r) return;
    const blob = new Blob([JSON.stringify(r.export, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'manhunty-my-data.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    toast('Your data was downloaded');
  };
  return html`<div class="scroll tab-scroll">
    <h1 class="display" style="font-size:42px">Settings</h1>
    <div class="row">
      <span class="avatar" style=${{ width: '64px', height: '64px', borderRadius: '32px', fontSize: '20px', background: avatarColor(profile.id)[0], color: avatarColor(profile.id)[1] }}>${initials(profile.name)}</span>
      ${editing ? html`<form class="row grow" onSubmit=${async (e) => { e.preventDefault(); const r = await profileApi('name', { name }); if (r) { setEditing(false); toast('Name saved'); } }}>
          <label class="sr" for="set-name">Your name</label>
          <input id="set-name" class="input grow" maxlength="20" value=${name} onInput=${(e) => setName(e.target.value)} />
          <button type="submit" class="btn dark small" disabled=${!name.trim()}>Save</button></form>`
        : html`<div class="grow"><div style="font-weight:700;font-size:18px">${profile.name}</div>
          <div class="row" style="gap:8px;margin-top:4px"><span class="muted small">Level ${profile.level}</span><span class="bar" style="flex:1;max-width:120px;height:6px"><span style=${{ width: profile.levelProgress + '%' }}></span></span></div></div>
          <button type="button" class="btn ghost small" onClick=${() => { setName(profile.name); setEditing(true); }}>Edit</button>`}
    </div>
    <div class="row card forest" style="padding:16px">
      <span class="avatar" style="background:var(--lime);color:var(--forest)"><${Icon} name="crown" /></span>
      <span class="grow"><strong style="display:block;color:var(--lime)">Manhunty Pro</strong><span class="small">Unlocked for everyone in this test build: up to 100 players, Hide & Seek and play zones.</span></span>
    </div>
    <button type="button" class="row card line" style="width:100%;text-align:left;padding:14px;cursor:pointer;font:inherit" onClick=${onGpsCheck}>
      <span class="avatar" style="background:var(--tint);color:var(--forest)"><${Icon} name="locate" /></span>
      <span class="grow"><strong style="display:block">Check GPS here</strong><span class="muted small">See how accurate location is at your venue before you play</span></span>
      <${Icon} name="chevron" size=${18} />
    </button>
    <section>
      <p class="label">Game</p>
      <div class="list-row"><span class="grow"><span class="t" style="display:block">Alarm sound and vibration</span><span class="d">Warns you when you leave the play zone</span></span><${Switch} on=${alarm} onChange=${setAlarm} label="Alarm sound and vibration" /></div>
      <div class="list-row"><span class="grow"><span class="t" style="display:block">Distances</span><span class="d">On the compass, map and results</span></span>
        <div class="seg" role="tablist" style="width:170px"><button type="button" role="tab" aria-selected=${units === 'metric' ? 'true' : 'false'} onClick=${() => setUnits('metric')}>Metres</button><button type="button" role="tab" aria-selected=${units === 'imperial' ? 'true' : 'false'} onClick=${() => setUnits('imperial')}>Feet</button></div></div>
      <div class="list-row"><span class="grow"><span class="t" style="display:block">Test mode</span><span class="d">Move by tapping the map instead of walking. Each browser tab is its own player.</span></span><${Switch} on=${sim} onChange=${setSim} label="Test mode" /></div>
    </section>
    <section>
      <p class="label">Privacy & safety</p>
      <div class="list-row"><span class="grow"><span class="t" style="display:block">When we share your location</span><span class="d">From the moment you tap Ready until your game ends, you’re caught, you leave or you’re removed. Never outside a game.</span></span></div>
      <div class="list-row"><span class="grow"><span class="t" style="display:block">After a game</span><span class="d">Positions are deleted about 5 minutes after it ends and chat about 10 minutes after. History keeps no routes.</span></span></div>
    </section>
    <section class="stack">
      <p class="label">Account</p>
      <button type="button" class="list-row" onClick=${exportData}><span class="grow t">Export my data</span><${Icon} name="chevron" size=${18} /></button>
      ${confirmDelete
        ? html`<div class="card stack"><strong>Delete your profile?</strong><span class="muted">Your coins, power-ups, friends and history are removed for good. This can’t be undone.</span>
            <div class="grid2"><button type="button" class="btn ghost small" onClick=${() => setConfirmDelete(false)}>Keep it</button>
            <button type="button" class="btn small" style="background:var(--red);color:#fff" onClick=${async () => { const r = await profileApi('delete', {}, true); if (r) onDeleted(); }}>Delete for good</button></div></div>`
        : html`<button type="button" class="btn danger" onClick=${() => setConfirmDelete(true)}>Delete profile</button>`}
      <p class="muted small" style="text-align:center">Manhunty test build · ages 13+</p>
    </section>
  </div>`;
}

// Walk around a venue before playing and see how well GPS works there.
function gpsRating(acc) {
  if (acc == null) return null;
  if (acc <= 10) return ['Excellent', 'runner', 'Positions will be spot on.'];
  if (acc <= 25) return ['Good to play', 'runner', 'Fine for chasing. Positions can be a shop or two off.'];
  if (acc <= 50) return ['Fair', 'chaser', 'Playable. Use a bigger zone and update every 1 to 2 minutes.'];
  return ['Weak', 'chaser', 'Too rough to tell where people are. Move near the entrance or windows, or play outside.'];
}

function GpsCheck({ geo, heading, onClose }) {
  const [samples, setSamples] = useState([]);
  const [recenter, setRecenter] = useState(0);
  useEffect(() => { geo.start(); }, []);
  const p = geo.realPos;
  useEffect(() => {
    if (p && p.rawAcc != null) setSamples((s) => [...s.slice(-29), p.rawAcc]);
  }, [p && p.t]);
  const fresh = p && Date.now() - p.t < 20000;
  const rating = fresh ? gpsRating(p.acc) : null;
  const best = samples.length ? Math.round(Math.min(...samples)) : null;
  const typical = samples.length ? Math.round([...samples].sort((a, b) => a - b)[Math.floor(samples.length / 2)]) : null;
  return html`<div class="overlay" style="background:#fff" role="dialog" aria-modal="true" aria-labelledby="gps-title">
    <div style="position:relative;flex:1;min-height:260px">
      ${p ? html`<${MapView} myPos=${p} myTeam="runner" myHeading=${heading.heading != null ? heading.heading : p.heading} recenterKey=${recenter} now=${Date.now()} />`
        : html`<div class="map" style="display:flex;align-items:center;justify-content:center"><p class="muted" style="padding:0 24px;text-align:center">${geo.status === 'denied' || geo.status === 'error' ? 'The map appears once location is allowed.' : 'Finding your location…'}</p></div>`}
      <div class="float-right" style="top:calc(var(--top) + 12px)">
        <button type="button" class="icon-btn white" aria-label="Close GPS check" onClick=${onClose}><${Icon} name="close" /></button>
        ${p ? html`<button type="button" class="icon-btn white" aria-label="Center on me" onClick=${() => setRecenter((n) => n + 1)}><${Icon} name="locate" /></button>` : null}
      </div>
    </div>
    <div class="panel" style="border-radius:var(--r-xl) var(--r-xl) 0 0;box-shadow:0 -4px 20px rgba(14,15,12,.10);margin-top:-24px;position:relative;z-index:600">
      <span class="grabber"></span>
      <div class="row between">
        <h2 id="gps-title" class="display m">GPS check</h2>
        ${rating ? html`<span class=${'chip ' + rating[1]}>${rating[0]}</span>` : html`<span class="chip neutral">${geo.status === 'denied' || geo.status === 'error' ? 'No GPS' : 'Waiting'}</span>`}
      </div>
      ${geo.status === 'denied' || geo.status === 'error' ? html`<p class="muted" style="font-size:15px">${geo.error}</p>` : null}
      <div class="grid3">
        <div class="stat"><span>Now</span><strong class="num">${fresh ? '±' + dist(p.rawAcc) : '–'}</strong></div>
        <div class="stat"><span>Typical</span><strong class="num">${typical != null ? '±' + dist(typical) : '–'}</strong></div>
        <div class="stat"><span>Best</span><strong class="num">${best != null ? '±' + dist(best) : '–'}</strong></div>
      </div>
      ${rating ? html`<p style="margin:0;font-size:15px">${rating[2]}</p>` : null}
      ${fresh ? html`<p class="muted" style="margin:0;font-size:14px">${altitudeUsable(p) ? `Floors: this phone reports height to ±${Math.round(p.altAcc)} m, so it can switch floors automatically.` : 'Floors: this phone doesn’t report a reliable height, so set your floor by hand in multi-floor games.'}</p>` : null}
      <details>
        <summary style="font-weight:700;cursor:pointer">Tips for malls and indoors</summary>
        <ul class="muted" style="margin:8px 0 0;padding-left:20px;display:flex;flex-direction:column;gap:6px;font-size:14px">
          <li>Keep Wi-Fi switched on, even on mobile data. Phones use nearby Wi-Fi to place you indoors.</li>
          <li>Turn on Precise Location. iPhone: Settings › Privacy & Security › Location Services › Safari Websites. Android: Location › Google Location Accuracy.</li>
          <li>GPS can’t measure floors well. In multi-floor games, check your floor in the top bar when you take stairs or escalators.</li>
          <li>Pick a zone a bit bigger than the area you’ll use, so drift doesn’t knock anyone out.</li>
          <li>Walk around for a minute: the reading usually gets better after the first fixes.</li>
        </ul>
      </details>
      <button type="button" class="btn primary" onClick=${onClose}>Done</button>
    </div>
  </div>`;
}

function InviteFriends({ profile, profileApi, onClose, toast }) {
  const [sent, setSent] = useState({});
  const friends = profile ? profile.friends : [];
  return html`<div class="overlay dim" role="dialog" aria-modal="true" aria-labelledby="inv-title" onClick=${(e) => { if (e.target === e.currentTarget) onClose(); }}>
    <div class="panel"><span class="grabber"></span>
      <div class="row between"><h2 id="inv-title" class="display m">Invite friends</h2><button type="button" class="icon-btn" aria-label="Close" onClick=${onClose}><${Icon} name="close" /></button></div>
      ${friends.length === 0 ? html`<p class="muted">No friends yet. Add friends by code in the Friends tab, or share the join code.</p>` : null}
      <div style="overflow-y:auto;max-height:50vh">
        ${friends.map((f) => html`<div class="list-row"><${Avatar} id=${f.id} name=${f.name} online=${f.online} />
          <span class="grow"><span class="t" style="display:block">${f.name}</span><span class="d">${f.online ? f.status : `Seen ${ago(f.lastSeen)}`}</span></span>
          <button type="button" class="btn small ${sent[f.id] ? 'ghost' : 'dark'}" disabled=${!!sent[f.id]} onClick=${async () => { const r = await profileApi('invite', { friendId: f.id }); if (r) { setSent((s) => ({ ...s, [f.id]: true })); toast(`Invite sent to ${f.name}`); } }}>${sent[f.id] ? 'Sent' : 'Invite'}</button></div>`)}
      </div>
    </div></div>`;
}

function JoinScreen({ initialCode, onBack, onJoined, name, setName, toast, geo, creds, saveName }) {
  const [code, setCode] = useState(initialCode || '');
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    if (code.length !== 5 || busy) return;
    if (!name.trim()) { toast('Add your name first', true); return; }
    unlockAudio();
    geo.start();
    setBusy(true);
    try {
      await saveName();
      const r = await api('/api/join', { code, name, ...creds });
      onJoined(r);
    } catch (err) { toast(err.message, true); }
    setBusy(false);
  };
  return html`<main class="screen">
    <form class="scroll" onSubmit=${submit}>
      <div class="row between"><button type="button" class="icon-btn" aria-label="Back" onClick=${onBack}><${Icon} name="back" /></button><strong>Join game</strong><span style="width:44px"></span></div>
      <h1 class="display l">Enter the<br />join code</h1>
      <p class="muted" style="font-size:15px">Ask the host for the 5-digit code on their lobby screen.</p>
      <label class="sr" for="code">Join code</label>
      <input id="code" class="input code-input" inputmode="numeric" pattern="[0-9]*" autocomplete="one-time-code" maxlength="5" value=${code} onInput=${(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 5))} />
      <div class="field">
        <label for="join-name">Your name</label>
        <input id="join-name" class="input" maxlength="20" autocomplete="nickname" value=${name} onInput=${(e) => setName(e.target.value)} placeholder="What should others call you?" />
      </div>
      <${GeoStatus} geo=${geo} sim=${!!store.get('mh_sim', false)} />
      <div style="flex:1"></div>
      <button class="btn primary" type="submit" disabled=${code.length !== 5 || busy}>${busy ? 'Joining…' : 'Join game'}</button>
    </form>
  </main>`;
}

const LENGTHS = [[900, '15 min'], [1800, '30 min'], [3600, '1 h'], [7200, '2 h']];
const PINGS = [[30, '30 s'], [60, '1 min'], [120, '2 min'], [300, '5 min']];
const HEADS = [10, 20, 30, 45, 60, 90, 120, 180, 240, 300];
const POWER_LENGTHS = [[60, '1 min'], [120, '2 min'], [180, '3 min'], [300, '5 min']];
const RUNNER_VIEWS = [
  ['compass', 'Compass and distance', 'Points at each chaser · default'],
  ['compassOnly', 'Compass only', 'Direction, no distance'],
  ['nothing', 'Nothing', 'Runners play blind'],
  ['map', 'Map', 'Runners see the map and their team'],
  ['mapChasers', 'Map with chasers', 'Easiest for runners']
];
const MODE_INFO = [
  ['manhunt', 'Manhunt', 'Chasers see runners at every update. Runners get a compass.'],
  ['family', 'Family', 'Manhunt plus an adult referee who sees everyone live.'],
  ['hide', 'Hide & Seek', 'No updates, no power-ups. Find them inside a shrinking zone.']
];
const DEFAULT_SETTINGS = { mode: 'manhunt', duration: 3600, pingInterval: 120, headStart: 120, runnerView: 'compass', convertCaught: false, powerups: true, powerupDuration: 120, zone: null, nearAlert: 0, floors: null, chaseLive: 60 };

function ChoiceRow({ options, value, onChange, customLabel, customUnit, customMin, customMax }) {
  const isCustom = !options.some(([v]) => v === value);
  const [custom, setCustom] = useState(isCustom);
  return html`<div class="stack">
    <div class="pill-row">
      ${options.map(([v, l]) => html`<button type="button" class="choice" aria-pressed=${!custom && value === v ? 'true' : 'false'} onClick=${() => { setCustom(false); onChange(v); }}>${l}</button>`)}
      <button type="button" class="choice" aria-pressed=${custom ? 'true' : 'false'} onClick=${() => setCustom(true)}>Custom</button>
    </div>
    ${custom ? html`<div class="row"><label class="small" style="font-weight:600" for=${'c-' + customLabel}>${customLabel}</label>
      <input id=${'c-' + customLabel} class="input" style="width:120px;height:44px" type="number" inputmode="numeric" min=${customMin} max=${customMax} value=${Math.round(value / customUnit)} onChange=${(e) => { const n = Math.max(customMin, Math.min(customMax, Number(e.target.value) || customMin)); onChange(n * customUnit); }} /></div>` : null}
  </div>`;
}

function ZoneEditor({ zone, setZone, myPos, mode }) {
  const center = zone || (myPos ? { lat: myPos.lat, lng: myPos.lng, radius: 500, shrink: true, finalPct: 25 } : null);
  const onMapClick = useCallback((p) => setZone({ ...(zone || center), lat: p.lat, lng: p.lng }), [zone, center]);
  if (!center) return html`<p class="muted">Waiting for your location to place the zone…</p>`;
  const z = zone || center;
  return html`<div class="stack">
    <div style="position:relative;height:240px;border-radius:20px;overflow:hidden;border:1px solid var(--line)">
      <${MapView} myPos=${myPos} zone=${{ lat: z.lat, lng: z.lng, radius: z.radius }} onMapClick=${onMapClick} now=${0} follow=${false} />
    </div>
    <p class="muted small">Tap the map to move the middle of the zone.</p>
    <div class="pill-row">${[[75, 'Mall floor · 150 m'], [150, 'Big mall · 300 m'], [400, 'Park · 800 m'], [1000, 'Town · 2 km']].map(([r, l]) => html`<button type="button" class="choice" style="height:38px;font-size:13px" aria-pressed=${z.radius === r ? 'true' : 'false'} onClick=${() => setZone({ ...z, radius: r })}>${l}</button>`)}</div>
    <div class="field"><div class="row between"><label for="zr">Size across</label><strong>${dist(z.radius * 2)}</strong></div>
      <input id="zr" type="range" min="25" max="3000" step="25" value=${z.radius} onInput=${(e) => setZone({ ...z, radius: Number(e.target.value) })} /></div>
    <div class="row"><div class="grow"><div style="font-weight:600">Shrink during the game</div><div class="muted small">Moves toward the middle until time's up</div></div>
      ${mode === 'hide' ? html`<span class="chip neutral">Always</span>` : html`<${Switch} on=${z.shrink} onChange=${(v) => setZone({ ...z, shrink: v })} label="Shrink during the game" />`}</div>
    ${z.shrink || mode === 'hide' ? html`<div class="field"><div class="row between"><label for="zf">Final size</label><strong>${z.finalPct}%</strong></div>
      <input id="zf" type="range" min="5" max="90" step="5" value=${z.finalPct} onInput=${(e) => setZone({ ...z, finalPct: Number(e.target.value) })} /></div>` : null}
  </div>`;
}

function Setup({ initial, onBack, onSubmit, submitLabel, myPos }) {
  const [s, setS] = useState({ ...DEFAULT_SETTINGS, ...initial });
  const [busy, setBusy] = useState(false);
  const set = (patch) => setS((o) => ({ ...o, ...patch }));
  const hide = s.mode === 'hide';
  const hi = Math.max(0, HEADS.indexOf(s.headStart));
  const submit = async () => {
    const final = hide && !s.zone && myPos ? { ...s, zone: { lat: myPos.lat, lng: myPos.lng, radius: 400, shrink: true, finalPct: 25 } } : s;
    setBusy(true);
    try { await onSubmit(final); } finally { setBusy(false); }
  };
  return html`<main class="screen">
    <div class="scroll">
      <div class="row between"><button type="button" class="icon-btn" aria-label="Back" onClick=${onBack}><${Icon} name="close" /></button><strong>Game rules</strong><span style="width:44px"></span></div>
      <h1 class="display l">Set the rules</h1>
      <section class="stack">
        <h2 style="margin:0;font-size:16px">Mode</h2>
        ${MODE_INFO.map(([id, t, d]) => html`<button type="button" class="mode-card" aria-pressed=${s.mode === id ? 'true' : 'false'} onClick=${() => set({ mode: id, zone: id === 'hide' && !s.zone && myPos ? { lat: myPos.lat, lng: myPos.lng, radius: 400, shrink: true, finalPct: 25 } : s.zone })}>
          <span class="grow"><span class="t">${t}${id === 'hide' ? html`<span class="chip dark">Pro</span>` : null}</span><span class="d" style="display:block">${d}</span></span><span class="radio"></span></button>`)}
      </section>
      <section class="stack"><h2 style="margin:0;font-size:16px">Game length</h2>
        <${ChoiceRow} options=${LENGTHS} value=${s.duration} onChange=${(v) => set({ duration: v })} customLabel="Minutes" customUnit=${60} customMin=${1} customMax=${2880} /></section>
      ${hide ? null : html`<section class="stack"><h2 style="margin:0;font-size:16px">Chasers see runners every</h2>
        <${ChoiceRow} options=${PINGS} value=${s.pingInterval} onChange=${(v) => set({ pingInterval: v })} customLabel="Seconds" customUnit=${1} customMin=${10} customMax=${3600} /></section>`}
      <section class="row">
        <div class="grow"><h2 style="margin:0;font-size:16px">Head start</h2><p class="muted small">Runners hide before chasers are released</p></div>
        <div class="stepper"><button type="button" aria-label="Shorter head start" disabled=${hi === 0} onClick=${() => setS((o) => ({ ...o, headStart: HEADS[Math.max(0, HEADS.indexOf(o.headStart) - 1)] }))}>−</button><span class="num">${clock(s.headStart * 1000)}</span><button type="button" aria-label="Longer head start" disabled=${hi === HEADS.length - 1} onClick=${() => setS((o) => ({ ...o, headStart: HEADS[Math.min(HEADS.length - 1, HEADS.indexOf(o.headStart) + 1)] }))}>+</button></div>
      </section>
      ${hide ? null : html`<section><h2 style="margin:0 0 6px;font-size:16px">What runners see</h2>
        ${RUNNER_VIEWS.map(([id, t, d]) => html`<button type="button" class="list-row" aria-pressed=${s.runnerView === id ? 'true' : 'false'} onClick=${() => set({ runnerView: id })}><span class="grow"><span class="t" style="display:block">${t}</span><span class="d">${d}</span></span><span class="radio"></span></button>`)}</section>`}
      <section><h2 style="margin:0 0 6px;font-size:16px">Rules</h2>
        <div class="list-row"><span class="grow"><span class="t" style="display:block">Caught runners become chasers</span><span class="d">Off: caught runners are out</span></span><${Switch} on=${s.convertCaught} onChange=${(v) => set({ convertCaught: v })} label="Caught runners become chasers" /></div>
        ${hide ? null : html`<div class="list-row"><span class="grow"><span class="t" style="display:block">Power-ups</span><span class="d">Scan, Decoy, Blackout, Stealth, Map</span></span><${Switch} on=${s.powerups} onChange=${(v) => set({ powerups: v })} label="Power-ups" /></div>`}
        ${!hide && s.powerups ? html`<div class="stack" style="padding:10px 0"><span class="small" style="font-weight:600">Power-ups last</span><div class="pill-row">${POWER_LENGTHS.map(([v, l]) => html`<button type="button" class="choice" aria-pressed=${s.powerupDuration === v ? 'true' : 'false'} onClick=${() => set({ powerupDuration: v })}>${l}</button>`)}</div></div>` : null}
        <div class="list-row"><span class="grow"><span class="t" style="display:flex;gap:8px;align-items:center">Play zone <span class="chip dark">Pro</span></span><span class="d">${hide ? 'Required in Hide & Seek' : 'Optional. Leave it and you have 30 s to get back.'}</span></span>
          ${hide ? null : html`<${Switch} on=${!!s.zone} onChange=${(v) => set({ zone: v ? (myPos ? { lat: myPos.lat, lng: myPos.lng, radius: 500, shrink: true, finalPct: 25 } : null) : null })} label="Play zone" />`}</div>
        ${s.zone || hide ? html`<div style="padding-top:12px"><${ZoneEditor} zone=${s.zone} setZone=${(z) => set({ zone: z })} myPos=${myPos} mode=${s.mode} /></div>` : null}
      </section>
      <section><h2 style="margin:0 0 6px;font-size:16px">Alerts and floors</h2>
        <div class="list-row"><span class="grow"><span class="t" style="display:block">Warn runners when a chaser is near</span><span class="d">Banner, sound and vibration on the runner’s phone</span></span><${Switch} on=${!!s.nearAlert} onChange=${(v) => set({ nearAlert: v ? 30 : 0 })} label="Warn runners when a chaser is near" /></div>
        ${s.nearAlert ? html`<div class="stack" style="padding:10px 0"><span class="small" style="font-weight:600">Warn when a chaser is within</span><div class="pill-row">${[15, 30, 50].map((m) => html`<button type="button" class="choice" aria-pressed=${s.nearAlert === m ? 'true' : 'false'} onClick=${() => set({ nearAlert: m })}>${dist(m)}</button>`)}</div></div>` : null}
        <div class="list-row"><span class="grow"><span class="t" style="display:block">Several floors</span><span class="d">For malls and buildings. Players pick their floor; phones that report a reliable height switch it automatically.</span></span><${Switch} on=${!!s.floors} onChange=${(v) => set({ floors: v ? { low: 0, high: 2 } : null })} label="Several floors" /></div>
        ${s.floors ? html`<div class="stack" style="padding:10px 0;gap:12px">
          <div class="row between"><span class="small" style="font-weight:600">Lowest floor</span><div class="stepper"><button type="button" aria-label="Lower lowest floor" disabled=${s.floors.low <= -5} onClick=${() => set({ floors: { ...s.floors, low: s.floors.low - 1 } })}>−</button><span class="num">${floorLabel(s.floors.low)}</span><button type="button" aria-label="Raise lowest floor" disabled=${s.floors.low >= 0} onClick=${() => set({ floors: { ...s.floors, low: s.floors.low + 1 } })}>+</button></div></div>
          <div class="row between"><span class="small" style="font-weight:600">Highest floor</span><div class="stepper"><button type="button" aria-label="Lower highest floor" disabled=${s.floors.high <= 0} onClick=${() => set({ floors: { ...s.floors, high: s.floors.high - 1 } })}>−</button><span class="num">${floorLabel(s.floors.high)}</span><button type="button" aria-label="Raise highest floor" disabled=${s.floors.high >= 20} onClick=${() => set({ floors: { ...s.floors, high: s.floors.high + 1 } })}>+</button></div></div>
          <p class="muted small">G is the ground floor, B1 the first basement, L1 the first floor up.</p>
          ${s.mode !== 'hide' ? html`<div class="stack" style="gap:8px"><span class="small" style="font-weight:600">Live chase on the same floor</span><span class="muted small">After each update, seekers watch runners on their own floor move live for:</span><div class="pill-row">${CHASE_CHOICES.map(([val, l]) => html`<button type="button" class="choice" aria-pressed=${(s.chaseLive ?? 60) === val ? 'true' : 'false'} onClick=${() => set({ chaseLive: val })}>${l}</button>`)}</div></div>` : null}
        </div>` : null}
      </section>
    </div>
    <div class="footer"><button class="btn primary" type="button" disabled=${busy || (hide && !s.zone && !myPos)} onClick=${submit}>${busy ? 'Saving…' : submitLabel}</button></div>
  </main>`;
}

// ---------- lobby ----------
function startProblem(v) {
  const playing = v.players.filter((p) => p.team !== 'referee');
  if (playing.length < 2) return 'You need at least 2 players. Share the code.';
  if (!playing.some((p) => p.team === 'chaser')) return 'Put at least one player on chasers.';
  if (!playing.some((p) => p.team === 'runner')) return 'Put at least one player on runners.';
  if (v.settings.mode === 'family' && !v.players.some((p) => p.team === 'referee')) return 'Family mode needs a referee. Pick one below.';
  if (v.settings.mode === 'hide' && !v.zone) return 'Hide & Seek needs a play zone. Edit the rules.';
  const waiting = v.players.filter((p) => !p.ready && !p.host);
  if (waiting.length) return `Waiting for ${waiting.length} player${waiting.length > 1 ? 's' : ''} to tap Ready.`;
  return null;
}

const CHASE_CHOICES = [[0, 'Off'], [30, '30 s'], [60, '1 min'], [120, '2 min'], [-1, 'Until next update']];

function rulesSummary(s) {
  const out = [MODE_INFO.find((m) => m[0] === s.mode)[1], durLabel(s.duration)];
  if (s.mode !== 'hide') out.push(`Update every ${durLabel(s.pingInterval)}`);
  out.push(`${clock(s.headStart * 1000)} head start`);
  if (s.mode !== 'hide') out.push(s.powerups ? 'Power-ups on' : 'Power-ups off');
  if (s.convertCaught) out.push('Caught become chasers');
  if (s.zone) out.push(`Zone ${dist(s.zone.radius * 2)}${s.zone.shrink ? ', shrinking' : ''}`);
  if (s.nearAlert) out.push(`Near alert ${dist(s.nearAlert)}`);
  if (s.floors) out.push(`Floors ${floorLabel(s.floors.low)}–${floorLabel(s.floors.high)}`);
  if (s.floors && s.mode !== 'hide' && s.chaseLive) out.push(s.chaseLive === -1 ? 'Live chase until next update' : `Live chase ${durLabel(s.chaseLive)}`);
  return out;
}

function Lobby({ v, act, onEditRules, onLeave, toast, openChat, unread, openInvite }) {
  const me = v.me;
  const problem = startProblem(v);
  const share = async () => {
    const url = `${location.origin}/?join=${v.code}`;
    try {
      if (navigator.share) { await navigator.share({ title: 'Join my Manhunty game', text: `Join code ${v.code}`, url }); return; }
    } catch (e) { return; }
    try { await navigator.clipboard.writeText(url); toast('Invite link copied'); } catch (e) { toast(`Join code: ${v.code}`); }
  };
  const teams = [['chaser', 'Chasers'], ['runner', 'Runners']];
  if (v.settings.mode === 'family') teams.push(['referee', 'Referee']);
  return html`<main class="screen">
    <div class="scroll">
      <div class="row between">
        <button type="button" class="icon-btn" aria-label="Leave lobby" onClick=${onLeave}><${Icon} name="back" /></button>
        <strong>Lobby</strong>
        <button type="button" class="icon-btn" aria-label=${`Chat${unread ? `, ${unread} unread` : ''}`} onClick=${openChat}><${Icon} name="chat" />${unread ? html`<span class="badge">${unread}</span>` : null}</button>
      </div>
      <div class="code-card">
        <span class="label" style="color:var(--forest)">Join code</span>
        <button type="button" class="code" style="all:unset;cursor:pointer;font-family:var(--display);font-weight:900;font-size:64px;letter-spacing:.08em;line-height:.85" aria-label=${`Join code ${v.code}. Tap to copy`} onClick=${async () => { try { await navigator.clipboard.writeText(v.code); toast('Code copied'); } catch (e) { toast(`Join code: ${v.code}`); } }}>${v.code}</button>
        <div class="grid2">
          <button type="button" class="btn dark small" onClick=${share}><${Icon} name="share" size=${18} />Share link</button>
          <button type="button" class="btn small" style="box-shadow:inset 0 0 0 2px var(--forest);background:transparent;color:var(--forest)" onClick=${openInvite}><${Icon} name="users" size=${18} />Friends</button>
        </div>
        <span class="small">Only people with this code can join. ${v.players.length} of 100 players.</span>
      </div>
      <div class="pill-row">${rulesSummary(v.settings).map((t) => html`<span class="pill">${t}</span>`)}
        ${me.host ? html`<button type="button" class="pill" style="border:0;background:var(--forest);color:var(--lime)" onClick=${onEditRules}>Edit rules</button>` : null}</div>
      ${teams.map(([team, label]) => {
        const list = v.players.filter((p) => p.team === team);
        return html`<section>
          <div class="team-head"><span class=${'chip ' + team}>${label}</span><span class="muted small">${list.length}</span></div>
          ${list.length ? null : html`<p class="muted small" style="padding:8px 0">${team === 'referee' ? 'The host picks a referee from the players.' : 'Nobody yet.'}</p>`}
          ${list.map((p) => html`<div class="list-row">
            <${Avatar} id=${p.id} name=${p.name} online=${p.online} />
            <span class="grow"><span class="t" style="display:block">${p.name}${p.me ? ' · you' : ''}${p.host ? ' · host' : ''}</span>
              <span class="d" style=${{ color: p.ready || p.host ? 'var(--forest)' : 'var(--ink-3)', fontWeight: 600 }}>${p.host ? 'Host' : p.ready ? 'Ready' : 'Not ready yet'}</span></span>
            ${me.host ? html`<label class="sr" for=${'team-' + p.id}>Team for ${p.name}</label>
              <select id=${'team-' + p.id} class="team-select" value=${p.team} onChange=${(e) => act({ type: 'team', target: p.id, team: e.target.value })}>
                <option value="chaser">Chaser</option><option value="runner">Runner</option>${v.settings.mode === 'family' ? html`<option value="referee">Referee</option>` : null}
              </select>` : null}
            ${me.host && !p.me ? html`<button type="button" class="icon-btn" style="background:none" aria-label=${`Remove ${p.name}`} onClick=${() => act({ type: 'remove', target: p.id })}><${Icon} name="close" size=${18} /></button>` : null}
          </div>`)}
        </section>`;
      })}
    </div>
    <div class="footer">
      ${store.get('mh_sim', false) ? html`<span class="chip test" style="align-self:center">Test mode · location is simulated</span>` : null}
      ${me.host ? html`<p class="muted small" style="text-align:center;min-height:18px">${problem || 'Everyone is ready.'}</p>
        <div class="row">
          <button type="button" class="icon-btn" style="width:56px;height:56px;border-radius:28px;background:#fff;box-shadow:inset 0 0 0 2px var(--forest);color:var(--forest)" aria-label="Random teams" onClick=${() => act({ type: 'random' })}><${Icon} name="shuffle" /></button>
          <button type="button" class="btn primary grow" disabled=${!!problem} onClick=${() => { unlockAudio(); act({ type: 'start' }); }}>Start game</button>
        </div>`
      : html`<button type="button" class=${'btn ' + (me.ready ? 'outline' : 'primary')} onClick=${() => { unlockAudio(); act({ type: 'ready', ready: !me.ready }); }}>${me.ready ? 'Not ready' : 'I’m ready'}</button>
        <p class="muted small" style="text-align:center">${me.ready ? 'Waiting for the host to start.' : 'Tap Ready when you’re outside with GPS on.'}</p>`}
    </div>
  </main>`;
}

// ---------- in game ----------
function GpsChip({ geo, sim, now }) {
  if (sim) return html`<span class="gps-chip test"><span class="d"></span>Test mode · tap to move</span>`;
  const p = geo.realPos;
  if (p && p.t && now - p.t < 20000) return html`<span class="gps-chip ok"><span class="d"></span>GPS live · ±${dist(p.acc)}</span>`;
  if (geo.status === 'denied' || geo.status === 'error') return html`<span class="gps-chip bad"><span class="d"></span>No GPS: ${geo.status === 'denied' ? 'location blocked' : 'needs https'}</span>`;
  return html`<span class="gps-chip bad"><span class="d"></span>${p ? 'GPS signal lost' : 'Waiting for GPS'}</span>`;
}

// ---------- floors and near-chaser alerts ----------
// Floors: 0 is the ground floor, negatives are basements. GPS can't measure floors,
// so players pick theirs; phones that report a reliable height switch it automatically.
const FLOOR_HEIGHT = 5; // metres between floors in a typical mall
const floorLabel = (f) => (f === 0 ? 'G' : f < 0 ? `B${-f}` : `L${f}`);
const floorName = (f) => (f === 0 ? 'the ground floor' : f < 0 ? `basement ${-f}` : `level ${f}`);
const altitudeUsable = (p) => !!(p && p.alt != null && p.altAcc != null && p.altAcc <= 8);

function useFloor(view, realPos, act, toast) {
  const range = view && view.settings.floors;
  const [floor, setFloorState] = useState(0);
  const base = useRef(null);
  const pending = useRef(null);
  const synced = useRef(null);
  // Take the floor the server knows when (re)joining a game.
  useEffect(() => {
    if (view && synced.current !== view.code) {
      synced.current = view.code;
      setFloorState(Number.isFinite(view.me.floor) ? view.me.floor : 0);
      base.current = null;
    }
  }, [view && view.code]);
  const clampFloor = (f) => (range ? Math.max(range.low, Math.min(range.high, f)) : 0);
  const setFloor = (f) => {
    if (!range) return;
    const nf = clampFloor(f);
    setFloorState(nf);
    act({ type: 'floor', floor: nf });
    // A floor the player chose is the new reference point for altitude changes.
    base.current = altitudeUsable(realPos) ? { alt: realPos.alt, floor: nf } : null;
    pending.current = null;
  };
  const auto = altitudeUsable(realPos);
  useEffect(() => {
    if (!range || !auto) return;
    if (!base.current) { base.current = { alt: realPos.alt, floor }; return; }
    const est = clampFloor(base.current.floor + Math.round((realPos.alt - base.current.alt) / FLOOR_HEIGHT));
    if (est === floor) { pending.current = null; return; }
    const t = Date.now();
    // Only switch after the new height has held for a few seconds (escalators, noise).
    if (!pending.current || pending.current.est !== est) { pending.current = { est, since: t }; return; }
    if (t - pending.current.since >= 6000) {
      pending.current = null;
      setFloorState(est);
      act({ type: 'floor', floor: est });
      toast(`Moved to ${floorName(est)} (from your phone’s altitude)`);
    }
  }, [realPos && realPos.t]);
  // Until the floor saved on the server has been loaded, don't send one (it would reset it to G).
  const ready = !!view && synced.current === view.code;
  return { floor, setFloor, range, auto, ready };
}

function FloorPicker({ ctl }) {
  if (!ctl || !ctl.range) return null;
  const { floor, setFloor, range, auto } = ctl;
  return html`<div class="row between">
    <span class="sub">Your floor${auto ? html` · <span style="color:var(--forest)">auto</span>` : ' · tap to change'}</span>
    <div class="stepper small">
      <button type="button" aria-label="Go down a floor" disabled=${floor <= range.low} onClick=${() => setFloor(floor - 1)}>−</button>
      <span class="num" aria-live="polite">${floorLabel(floor)}</span>
      <button type="button" aria-label="Go up a floor" disabled=${floor >= range.high} onClick=${() => setFloor(floor + 1)}>+</button>
    </div>
  </div>`;
}

// Seekers in multi-floor games: what the last location update shows, and which floor every runner was on.
function FloorPingNote({ info, now }) {
  let head;
  if (info.scan) head = html`<${Icon} name="scan" size=${18} /><span>Scan: runners on every floor</span>`;
  else if (info.chasing > 0) head = html`<${Icon} name="locate" size=${18} /><span><strong>Live chase!</strong> ${info.chasing} runner${info.chasing > 1 ? 's' : ''} on ${floorLabel(info.floor)} moving live${info.chaseUntil ? html` · <span class="num">${clock(Math.max(0, info.chaseUntil - now))}</span>` : ' until the next update'}</span>`;
  else if (info.shown > 0) head = html`<${Icon} name="locate" size=${18} /><span>${info.shown} runner${info.shown > 1 ? 's' : ''} on ${floorLabel(info.floor)}</span>`;
  else if (info.elsewhere) head = html`<${Icon} name="warn" size=${18} stroke=${2.4} /><span><strong>No runners on this floor (${floorLabel(info.floor)}).</strong> Check other floors!</span>`;
  else return null;
  const list = info.list || [];
  const ok = info.scan || info.shown > 0;
  return html`<div class=${'floor-note ' + (ok ? 'ok' : 'none')} role="status">
    <div class="fn-head">${head}</div>
    ${list.length ? html`<div class="floor-list">${list.map((r) => html`<span class=${'fl' + (r.same ? ' same' : '')}>${r.name} · ${floorLabel(r.floor)}${r.same ? ' · same floor as you' : ''}</span>`)}</div>` : null}
  </div>`;
}

// Runners: a seeker on the same floor can see them moving live right now.
function SpottedAlert({ spotted, now, alarm }) {
  useEffect(() => {
    if (!alarm) return;
    [1100, 1100].forEach((f, i) => setTimeout(() => beep(f, 140), i * 200));
    if (navigator.vibrate) navigator.vibrate([250, 100, 250]);
  }, []);
  return html`<div class="danger close" role="alert">
    <span class="danger-ic"><${Icon} name="locate" size=${22} /></span>
    <span class="grow"><strong>You've been spotted!</strong><span>A seeker on ${floorLabel(spotted.floor)} can see you moving${spotted.until ? html` for <span class="num">${clock(Math.max(0, spotted.until - now))}</span>` : ' until the next update'}. Change floors or run!</span></span>
  </div>`;
}

function DangerAlert({ danger, alarm }) {
  const level = danger.level;
  useEffect(() => {
    if (!alarm) return;
    const tones = level === 'close' ? [1250, 1250, 1250] : level === 'near' ? [950, 950] : [700];
    tones.forEach((f, i) => setTimeout(() => beep(f, 140), i * 220));
    if (navigator.vibrate) navigator.vibrate(level === 'close' ? [300, 100, 300, 100, 300] : [250, 120, 250]);
  }, [level]);
  useEffect(() => {
    if (!alarm || level === 'floor') return undefined;
    const t = setInterval(() => {
      beep(level === 'close' ? 1250 : 950, 160);
      if (navigator.vibrate) navigator.vibrate(200);
    }, level === 'close' ? 6000 : 15000);
    return () => clearInterval(t);
  }, [level, alarm]);
  const n = Math.abs(danger.floorDiff || 0);
  const title = level === 'close' ? 'Chaser very close!' : level === 'near' ? 'Chaser nearby' : `Chaser ${n} floor${n > 1 ? 's' : ''} ${danger.floorDiff > 0 ? 'above' : 'below'}`;
  const sub = level === 'floor' ? 'Close by, but on another floor.' : `Within about ${dist(danger.within)}. Move or hide.`;
  return html`<div class=${'danger ' + level} role="alert">
    <span class="danger-ic"><${Icon} name="warn" size=${22} stroke=${2.4} /></span>
    <span class="grow"><strong>${title}</strong><span>${sub}</span></span>
  </div>`;
}

function Hud({ v, now, openChat, unread, onLeave, geo, sim, floorCtl }) {
  const me = v.me;
  const head = v.phase === 'headstart';
  const runnersFree = v.players.filter((p) => p.team === 'runner' && p.status === 'free').length;
  const runnersAll = v.players.filter((p) => p.team === 'runner').length;
  const interval = v.settings.pingInterval * 1000;
  const toPing = v.nextPingAt ? v.nextPingAt - now : null;
  let pingLine = null;
  if (!head && v.settings.mode !== 'hide' && toPing != null) {
    const pct = Math.max(0, Math.min(100, 100 - (toPing / interval) * 100));
    const label = me.team === 'runner' ? (v.stealthPending ? 'Stealth on. Next update skipped in' : 'Chasers see you in') : 'Next update in';
    pingLine = html`<div class="stack" style="gap:6px"><span class="sub">${label} <strong class="num" style="font-size:14px;color:var(--forest)">${clock(toPing)}</strong></span><div class="bar"><span style=${{ width: pct + '%' }}></span></div></div>`;
  }
  const roleChip = me.team === 'referee' ? 'Referee' : me.status === 'caught' ? 'Caught' : me.status === 'out' ? 'Out' : me.team === 'runner' ? 'Runner · free' : 'Chaser';
  return html`<div class="hud">
    <div class="row between">
      <span class=${'chip ' + me.team}>${roleChip}</span>
      <span class="row" style="gap:8px">
        <span class="sub" style="white-space:nowrap">Runners free ${runnersFree}/${runnersAll}</span>
        <button type="button" class="icon-btn" style="width:40px;height:40px" aria-label=${`Chat${unread ? `, ${unread} unread` : ''}`} onClick=${openChat}><${Icon} name="chat" size=${20} />${unread ? html`<span class="badge">${unread}</span>` : null}</button>
        <button type="button" class="icon-btn" style="width:40px;height:40px" aria-label="Leave game" onClick=${onLeave}><${Icon} name="exit" size=${20} /></button>
      </span>
    </div>
    <div class="row between" style="align-items:flex-end">
      <div><div class="sub">${head ? 'Chasers released in' : 'Time left'}</div><div class="num big">${clock((head ? v.liveAt : v.endAt) - now)}</div></div>
      <span style="display:flex;flex-direction:column;align-items:flex-end;gap:4px">
        <${GpsChip} geo=${geo} sim=${sim} now=${now} />
        ${v.settings.mode === 'hide' && !head ? html`<span class="sub" style="text-align:right">Hide & Seek · no location updates</span>` : null}
      </span>
    </div>
    ${pingLine}
    ${me.status === 'free' || me.team === 'referee' ? html`<${FloorPicker} ctl=${floorCtl} />` : null}
  </div>`;
}

function PowerButton({ kind, label, team, count, onUse, disabled }) {
  return html`<button type="button" class=${'power ' + team} disabled=${disabled || !count} onClick=${() => onUse(kind)}><${Icon} name=${kind} size=${24} />${label} ×${count}</button>`;
}

function zoneInfo(v, pos) {
  if (!v.zone || !pos) return null;
  const d = haversine(pos, v.zone);
  return { toEdge: v.zone.radius - d, inside: d <= v.zone.radius, bearingIn: bearing(pos, v.zone) };
}

function Game({ v, now, act, pos, geo, heading, sim, moveSim, openChat, unread, toast, askLeave, floorCtl }) {
  const me = v.me;
  const [recenter, setRecenter] = useState(0);
  const [placingDecoy, setPlacingDecoy] = useState(false);
  const [catchOpen, setCatchOpen] = useState(false);
  const [runnerMap, setRunnerMap] = useState(false);
  const live = v.phase === 'live';
  const powersOn = v.settings.powerups && v.settings.mode !== 'hide' && live;
  const inv = me.inventory || {};
  const use = async (kind, extra = {}) => {
    try { await act({ type: 'power', kind, ...extra }, true); toast(`${kind[0].toUpperCase() + kind.slice(1)} used`); } catch (e) { /* toast shown by act */ }
  };
  const onMapClick = useCallback((p) => {
    if (placingDecoy) { setPlacingDecoy(false); use('decoy', { lat: p.lat, lng: p.lng }); return; }
    if (sim) moveSim(p);
  }, [placingDecoy, sim, moveSim]);
  const zi = zoneInfo(v, pos);

const compassView = !['map', 'mapChasers'].includes(v.settings.runnerView);
  const showRunnerCompassScreen = me.team === 'runner' && me.status === 'free' && live && !(v.mapPowerUntil > now) && compassView && !runnerMap;
  const runnerOnMap = me.team === 'runner' && me.status === 'free' && (v.phase === 'headstart' || live) && runnerMap;

  let body = null;
  if (me.team === 'runner' && me.status === 'free' && v.phase === 'headstart' && !runnerMap) {
    const total = v.liveAt - v.startAt;
    const left = v.liveAt - now;
    const off = 653 * (1 - Math.max(0, left) / total);
    body = html`<div class="full lime">
      <span class="chip dark">You're a runner</span>
      <h1 class="display" style="font-size:48px;text-align:center">Run. Hide.<br />Stay free.</h1>
      <div class="ring"><svg viewBox="0 0 236 236" width="220" height="220" aria-hidden="true"><circle cx="118" cy="118" r="104" fill="none" stroke="#163300" stroke-opacity=".18" stroke-width="16" /><circle cx="118" cy="118" r="104" fill="none" stroke="#163300" stroke-width="16" stroke-linecap="round" stroke-dasharray="653" stroke-dashoffset=${off} transform="rotate(-90 118 118)" /></svg>
        <div class="c"><span style="font-size:13px;font-weight:700">Chasers released in</span><span class="num" style="font-size:58px">${clock(left)}</span></div></div>
      <div class="card" style="background:#fff;color:var(--ink);width:100%;display:flex;align-items:center;gap:12px"><span class="grow"><strong style="display:block;font-size:14px">Your catch code</strong><span class="muted small">Caught? Show this to the chaser. They type it in.</span></span><span class="num" style="font-size:34px;letter-spacing:.1em;color:var(--forest)">${me.catchCode}</span></div>
      <div class="grid2" style="width:100%"><button type="button" class="btn dark" onClick=${() => setRunnerMap(true)}><${Icon} name="map" size=${18} />Map</button><button type="button" class="btn dark" onClick=${openChat}>Team chat</button></div>
    </div>`;
  } else if (me.team === 'chaser' && v.phase === 'headstart') {
    body = html`<div class="full forest">
      <span class="chip chaser">You're a chaser</span>
      <h1 class="display" style="font-size:48px;text-align:center;color:var(--lime)">Hold tight.<br />They're hiding.</h1>
      <div class="ring"><div class="c"><span style="font-size:13px;font-weight:700">You're released in</span><span class="num" style="font-size:58px;color:var(--lime)">${clock(v.liveAt - now)}</span></div></div>
      <p style="text-align:center;margin:0;max-width:300px">When you catch a runner, ask for the 4-digit code on their screen and type it in.</p>
      <button type="button" class="btn primary" style="width:100%" onClick=${openChat}>Plan with your team</button>
    </div>`;
  } else if (me.status === 'caught' || me.status === 'out') {
    body = html`<div class="full white">
      <span class="chip neutral">${me.status === 'caught' ? 'Caught' : 'Out'}</span>
      <h1 class="display l" style="text-align:center">${me.status === 'caught' ? `Caught by ${me.caughtBy || 'a chaser'}` : 'You left the zone'}</h1>
      <p class="muted" style="text-align:center">You're out of this round. The game keeps going until time runs out or every runner is caught.</p>
      <div class="card" style="width:100%"><div class="label">You covered</div><div class="num" style="font-size:40px">${dist(me.distance)}</div></div>
      <button type="button" class="btn ghost" style="width:100%" onClick=${openChat}>Open chat</button>
    </div>`;
  } else if (showRunnerCompassScreen) {
    body = html`<div class="runner-screen">
      ${v.settings.runnerView === 'nothing' || v.settings.mode === 'hide'
        ? html`<div class="card" style="width:100%;text-align:center"><h2 class="display m">No compass this game</h2><p class="muted">Keep moving, keep quiet, and watch your back.</p></div>`
        : html`<${Compass} items=${v.compass || []} heading=${heading.heading} />
          ${heading.needsTap ? html`<button type="button" class="btn ghost small" onClick=${heading.enable}><${Icon} name="compass" size=${18} />Turn on phone compass</button>`
            : html`<span class="muted small">${heading.heading == null ? 'North is up. Hold your phone flat to use its compass.' : 'Turns with your phone'}</span>`}`}
<button type="button" class="btn ghost small" onClick=${() => setRunnerMap(true)}><${Icon} name="map" size=${18} />See where I am</button>
      ${zi ? html`<span class="chip ${zi.inside ? 'runner' : 'chaser'}" style="text-transform:none;letter-spacing:0;font-size:13px">${zi.inside ? `Inside the zone · ${dist(zi.toEdge)} to the edge` : `Outside the zone · go ${compassWord(zi.bearingIn)}`}</span>` : null}
      <div class="catch-code"><span class="grow" style="font-weight:600;color:var(--ink-2)">Your catch code</span><span class="num">${me.catchCode}</span></div>
      ${powersOn ? html`<div class="grid3" style="width:100%;padding-bottom:calc(var(--bottom) + 16px)">
        <${PowerButton} kind="stealth" label="Stealth" team="runner" count=${inv.stealth} onUse=${use} disabled=${v.stealthPending} />
        <${PowerButton} kind="map" label="Map" team="runner" count=${inv.map} onUse=${use} />
        <${PowerButton} kind="blackout" label="Blackout" team="any" count=${inv.blackout} onUse=${use} />
      </div>` : null}
      ${sim ? html`<${SimPad} move=${moveSim} pos=${pos} inline=${true} />` : null}
    </div>`;
  }

  const mapMarkers = v.markers || [];
  const showMap = !body || showRunnerCompassScreen;
  return html`<main class=${'screen game' + (v.settings.floors && (me.status === 'free' || me.team === 'referee') ? ' floors' : '') + ((v.danger || v.spotted) && live ? ' danger-on' : '')}>
    ${showMap && !showRunnerCompassScreen ? html`<${MapView} decoy=${v.myDecoy && v.myDecoy.until > now ? v.myDecoy : null} myPos=${pos} myTeam=${me.team} myHeading=${heading.heading != null ? heading.heading : pos && pos.heading} markers=${mapMarkers} zone=${v.zone} onMapClick=${onMapClick} recenterKey=${recenter} now=${now} myFloor=${floorCtl ? floorCtl.floor : 0} floorsOn=${!!v.settings.floors} />` : null}
    ${body}
    <${Hud} v=${v} now=${now} openChat=${openChat} unread=${unread} onLeave=${askLeave} geo=${geo} sim=${sim} floorCtl=${floorCtl} />
    ${showMap && !showRunnerCompassScreen ? html`<div class="float-right" style="top:calc(var(--top) + 200px)">
      <button type="button" class="icon-btn white" aria-label="Center on me" onClick=${() => setRecenter((n) => n + 1)}><${Icon} name="locate" /></button></div>` : null}
    ${v.mapPowerUntil > now && me.team === 'runner' ? html`<div class="banner" style="top:calc(var(--top) + 196px)"><${Icon} name="map" />Map is on for ${clock(v.mapPowerUntil - now)}</div>` : null}
    ${me.team === 'chaser' && me.status === 'free' && live && v.pingFloor && !placingDecoy ? html`<${FloorPingNote} info=${v.pingFloor} now=${now} />` : null}
    ${placingDecoy ? html`<div class="banner" style="top:calc(var(--top) + 196px)"><span class="grow">Tap the map where runners should see you</span><button type="button" class="btn small primary" onClick=${() => setPlacingDecoy(false)}>Cancel</button></div>` : null}
    ${sim && (live || runnerOnMap) && me.status === 'free' && !showRunnerCompassScreen ? html`<${SimPad} move=${moveSim} pos=${pos} bottom=${me.team === 'referee' ? 330 : v.pingFloor ? 250 : 230} />` : null}

    ${me.team === 'chaser' && me.status === 'free' && live ? html`<div class="sheet-bottom"><span class="grabber"></span>
      ${powersOn ? html`<div class="grid3">
        <${PowerButton} kind="scan" label="Scan" team="chaser" count=${inv.scan} onUse=${use} />
        <${PowerButton} kind="decoy" label="Decoy" team="chaser" count=${inv.decoy} onUse=${() => { setPlacingDecoy(true); toast('Tap the map to drop your decoy'); }} />
        <${PowerButton} kind="blackout" label="Blackout" team="any" count=${inv.blackout} onUse=${use} />
      </div>` : null}
      <button type="button" class="btn primary" onClick=${() => setCatchOpen(true)}><${Icon} name="hand" />Catch a runner</button>
    </div>` : null}

    ${me.team === 'runner' && me.status === 'free' && (live || runnerOnMap) && !showRunnerCompassScreen ? html`<div class="sheet-bottom"><span class="grabber"></span>
      ${runnerOnMap ? html`<button type="button" class="btn ghost small" onClick=${() => setRunnerMap(false)}><${Icon} name=${live && compassView ? 'compass' : 'clock'} size=${18} />${live && compassView ? 'Back to compass' : 'Back to countdown'}</button>` : null}
      <div class="catch-code" style="border:0;background:var(--neutral)"><span class="grow" style="font-weight:600;color:var(--ink-2)">Your catch code</span><span class="num">${me.catchCode}</span></div>
      ${powersOn ? html`<div class="grid3">
        <${PowerButton} kind="stealth" label="Stealth" team="runner" count=${inv.stealth} onUse=${use} disabled=${v.stealthPending} />
        <${PowerButton} kind="map" label="Map" team="runner" count=${inv.map} onUse=${use} />
        <${PowerButton} kind="blackout" label="Blackout" team="any" count=${inv.blackout} onUse=${use} />
      </div>` : null}
    </div>` : null}

    ${me.team === 'referee' ? html`<${RefereeSheet} v=${v} act=${act} />` : null}
    ${catchOpen ? html`<${CatchModal} onClose=${() => setCatchOpen(false)} act=${act} toast=${toast} />` : null}
  </main>`;
}

function SimPad({ move, pos, bottom, inline }) {
  if (!pos) return null;
  const step = (n, e) => move(offsetPos(pos, n, e));
  const style = inline ? { position: 'static', margin: '4px auto 0', flexShrink: 0 } : { bottom: `calc(var(--bottom) + ${bottom}px)` };
  return html`<div class="dpad" style=${style} aria-label="Test mode movement">
    <span></span><button type="button" aria-label="Move 25 metres north" onClick=${() => step(25, 0)}>N</button><span></span>
    <button type="button" aria-label="Move 25 metres west" onClick=${() => step(0, -25)}>W</button><span class="chip test" style="padding:0;justify-content:center;font-size:9px">TEST</span><button type="button" aria-label="Move 25 metres east" onClick=${() => step(0, 25)}>E</button>
    <span></span><button type="button" aria-label="Move 25 metres south" onClick=${() => step(-25, 0)}>S</button><span></span>
  </div>`;
}

function RefereeSheet({ v, act }) {
  const [confirm, setConfirm] = useState(null);
  const players = v.players.filter((p) => !p.me && p.team !== 'referee' && p.status !== 'left');
  return html`<div class="sheet-bottom"><span class="grabber"></span>
    <div class="row between"><strong>Players · live</strong><span class="chip referee">Hidden from players</span></div>
    ${players.map((p) => html`<div class="list-row" style="padding:6px 0"><span class=${'chip ' + p.team}>${p.team}</span><span class="grow t">${p.name} <span class="d">· ${p.status}</span></span>
      ${p.status === 'free' ? html`<button type="button" class="btn danger small" onClick=${() => act({ type: 'remove', target: p.id })}>Remove</button>` : null}</div>`)}
    ${confirm ? html`<div class="card" style="display:flex;flex-direction:column;gap:10px"><strong>End the game now? ${confirm === 'runners' ? 'Runners' : 'Chasers'} win.</strong>
      <div class="grid2"><button type="button" class="btn ghost small" onClick=${() => setConfirm(null)}>Keep playing</button><button type="button" class="btn dark small" onClick=${() => act({ type: 'end', winner: confirm })}>End game</button></div></div>`
    : html`<div class="grid2"><button type="button" class="btn primary small" onClick=${() => setConfirm('runners')}>End · runners win</button><button type="button" class="btn peach small" onClick=${() => setConfirm('chasers')}>End · chasers win</button></div>`}
  </div>`;
}

function CatchModal({ onClose, act, toast }) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const inputRef = useRef(null);
  useEffect(() => { if (inputRef.current) inputRef.current.focus(); }, []);
  const submit = async (e) => {
    e.preventDefault();
    if (code.length !== 4 || busy) return;
    setBusy(true);
    try { await act({ type: 'catch', catchCode: code }, true); toast('Caught!'); onClose(); } catch (err) { setCode(''); }
    setBusy(false);
  };
  return html`<div class="overlay dim" role="dialog" aria-modal="true" aria-labelledby="catch-title" onClick=${(e) => { if (e.target === e.currentTarget) onClose(); }}>
    <form class="panel" style="background:var(--peach);color:var(--maroon)" onSubmit=${submit}>
      <span class="grabber"></span>
      <div class="row between"><h2 id="catch-title" class="display l">Got one?</h2><button type="button" class="icon-btn" style="background:rgba(50,7,7,.1);color:var(--maroon)" aria-label="Close" onClick=${onClose}><${Icon} name="close" /></button></div>
      <p style="margin:0">Type the 4-digit catch code on the runner's phone. Once you confirm, the catch is final.</p>
      <label class="sr" for="catch">Catch code</label>
      <input id="catch" ref=${inputRef} class="input code-input" style="background:#fff;color:var(--maroon);border-color:var(--maroon)" inputmode="numeric" pattern="[0-9]*" autocomplete="off" maxlength="4" value=${code} onInput=${(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 4))} autofocus />
      <button type="submit" class="btn maroon" disabled=${code.length !== 4 || busy}>${busy ? 'Checking…' : 'Confirm catch'}</button>
    </form>
  </div>`;
}

function ZoneAlarm({ v, now, pos, alarm }) {
  const left = 30000 - (now - v.me.outsideSince);
  const zi = zoneInfo(v, pos);
  useEffect(() => {
    if (!alarm) return;
    beep(left < 10000 ? 1200 : 880);
    if (navigator.vibrate) navigator.vibrate(200);
  }, [Math.ceil(left / 1000)]);
  return html`<div class="overlay zone" role="alert">
    <div class="zone-card">
      <span class="chip chaser" style="align-self:flex-start"><${Icon} name="warn" size=${14} stroke=${2.6} />Outside the zone</span>
      <h2 class="display" style="font-size:44px;color:var(--peach)">Get back in.</h2>
      <div class="row" style="align-items:baseline"><span class="num" style="font-size:84px;color:#fff">${clock(left)}</span><span style="color:var(--peach);font-weight:600">left before you're out</span></div>
      ${zi ? html`<p style="margin:0;color:var(--peach-tint)">The edge is ${dist(-zi.toEdge)} away. Head ${compassWord(zi.bearingIn)}.</p>` : null}
    </div>
  </div>`;
}

function Blackout({ until, now }) {
  return html`<div class="overlay blackout" role="alert"><${Icon} name="blackout" size=${40} /><h2 class="display l" style="color:#fff">Blackout</h2><p style="margin:0;color:#C9CEC5">The other team switched off your screen.</p><span class="num" style="font-size:48px">${clock(until - now)}</span></div>`;
}

function Chat({ v, act, onClose }) {
  const [tab, setTab] = useState('all');
  const [text, setText] = useState('');
  const listRef = useRef(null);
  const canTeam = v.me.team === 'chaser' || v.me.team === 'runner';
  const msgs = v.chat.filter((m) => (tab === 'all' ? m.to === 'all' : m.to !== 'all'));
  const items = tab === 'all'
    ? [...msgs.map((m) => ({ ...m, kind: 'msg' })), ...v.events.map((e) => ({ ...e, kind: 'event' }))].sort((a, b) => a.at - b.at)
    : msgs.map((m) => ({ ...m, kind: 'msg' }));
  useEffect(() => { if (listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight; }, [items.length, tab]);
  const send = async (e) => {
    e.preventDefault();
    const t = text.trim();
    if (!t) return;
    setText('');
    try { await act({ type: 'chat', text: t, to: tab === 'team' ? 'team' : 'all' }, true); } catch (err) { setText(t); }
  };
  return html`<div class="overlay dim" role="dialog" aria-modal="true" aria-label="Chat" onClick=${(e) => { if (e.target === e.currentTarget) onClose(); }}>
    <div class="panel">
      <span class="grabber"></span>
      <div class="row between"><strong style="font-size:17px">Chat</strong><button type="button" class="icon-btn" aria-label="Close chat" onClick=${onClose}><${Icon} name="close" /></button></div>
      ${canTeam ? html`<div class="seg" role="tablist" aria-label="Who sees your message">
        <button type="button" role="tab" aria-selected=${tab === 'all' ? 'true' : 'false'} onClick=${() => setTab('all')}>Everyone</button>
        <button type="button" role="tab" aria-selected=${tab === 'team' ? 'true' : 'false'} onClick=${() => setTab('team')}>My team · ${v.me.team === 'chaser' ? 'Chasers' : 'Runners'}</button>
      </div>` : null}
      <div class="chat-list" ref=${listRef}>
        ${items.length ? null : html`<p class="muted" style="text-align:center;padding:24px 0">No messages yet. Say hi.</p>`}
        ${items.map((m) => m.kind === 'event' ? html`<span class="sys">${m.text}</span>`
          : html`<div class=${'msg' + (m.mine ? ' mine' : '')}>${m.mine ? null : html`<span class="who">${m.name}</span>`}<span class="bub">${m.text}</span></div>`)}
      </div>
      <form class="row" onSubmit=${send}>
        <label class="sr" for="msg">Message</label>
        <input id="msg" class="input grow" maxlength="500" autocomplete="off" placeholder=${tab === 'team' ? 'Message your team' : 'Message everyone'} value=${text} onInput=${(e) => setText(e.target.value)} />
        <button type="submit" class="icon-btn" style="width:52px;height:52px;border-radius:26px;background:var(--forest);color:var(--lime)" aria-label="Send"><${Icon} name="send" /></button>
      </form>
      <span class="muted small" style="align-self:flex-end">${text.length} / 500</span>
    </div>
  </div>`;
}

function Ended({ v, act, onLeave }) {
  const runnersWin = v.winner === 'runners';
  const me = v.me;
  const players = [...v.players].filter((p) => p.team !== 'referee').sort((a, b) => (a.team === b.team ? (b.distance || 0) - (a.distance || 0) : a.team === 'runner' ? -1 : 1));
  return html`<main class="screen">
    <div style=${{ background: runnersWin ? 'var(--lime)' : 'var(--peach)', color: runnersWin ? 'var(--forest)' : 'var(--maroon)', padding: 'calc(var(--top) + 28px) 20px 22px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
      <span class="label" style="color:inherit">Game over</span>
      <h1 class="display" style="font-size:60px">${runnersWin ? 'Runners' : 'Chasers'}<br />win.</h1>
      <span style="font-weight:600">${v.endReason}</span>
      ${me.reward ? html`<span class="chip" style="align-self:flex-start;background:var(--yellow);color:var(--gold);font-size:13px">+${me.reward.coins} coins${me.reward.levelUp ? ` · Level ${me.reward.levelUp}!` : ''}</span>` : null}
      <div class="grid2"><div class="card" style="background:#fff;color:var(--ink)"><div class="small" style="font-weight:600">You covered</div><div class="num" style="font-size:26px">${dist(me.distance)}</div></div>
        <div class="card" style="background:#fff;color:var(--ink)"><div class="small" style="font-weight:600">Your team</div><div class="num" style="font-size:26px;text-transform:uppercase">${me.team}s</div></div></div>
    </div>
    <div class="scroll" style="padding-top:16px;gap:0">
      <h2 style="margin:0 0 6px;font-size:16px">Results</h2>
      ${players.map((p) => html`<div class="list-row"><${Avatar} id=${p.id} name=${p.name} />
        <span class="grow"><span class="t" style="display:block">${p.name}${p.me ? ' · you' : ''} <span class="d">· ${p.team}</span></span>
          <span class="d">${p.team === 'runner' ? (p.status === 'free' ? 'Escaped' : p.status === 'caught' ? `Caught by ${p.caughtBy || 'a chaser'}` : p.status === 'out' ? 'Left the zone' : 'Left the game') : 'Chaser'} · ${dist(p.distance || 0)}</span></span>
        ${p.team === 'runner' ? html`<span class=${'chip ' + (p.status === 'free' ? 'runner' : 'neutral')}>${p.status === 'free' ? 'Free' : 'Out'}</span>` : null}</div>`)}
      <p class="muted small" style="margin-top:12px">Live positions are deleted about 5 minutes after the game, chat after about 10.</p>
    </div>
    <div class="footer"><div class="row">
      <button type="button" class="btn outline" onClick=${onLeave}>Leave</button>
      ${me.host ? html`<button type="button" class="btn dark grow" onClick=${() => act({ type: 'again' })}>Play again</button>` : html`<span class="muted small grow" style="text-align:center">Waiting for the host to start another round</span>`}
    </div></div>
  </main>`;
}

function ConfirmLeave({ onCancel, onConfirm, inGame }) {
  return html`<div class="overlay dim" role="dialog" aria-modal="true" aria-labelledby="leave-title">
    <div class="panel"><span class="grabber"></span>
      <h2 id="leave-title" class="display m">${inGame ? 'Leave this game?' : 'Leave the lobby?'}</h2>
      <p class="muted" style="font-size:15px">${inGame ? 'You can’t rejoin this round. Your location stops being shared.' : 'You can join again with the code while the lobby is open.'}</p>
      <div class="grid2"><button type="button" class="btn ghost" onClick=${onCancel}>Stay</button><button type="button" class="btn danger" onClick=${onConfirm}>Leave</button></div>
    </div></div>`;
}

// ---------- app ----------
// The profile (coins, friends, history) belongs to the device. In test mode each tab gets its own.
const profileCreds = {
  get() { try { return JSON.parse(session.area().getItem('mh_profile')); } catch (e) { return null; } },
  set(v) { try { session.area().setItem('mh_profile', JSON.stringify(v)); } catch (e) { /* storage off */ } },
  del() { try { session.area().removeItem('mh_profile'); } catch (e) { /* storage off */ } }
};

function App() {
  const [sim, setSimRaw] = useState(!!store.get('mh_sim', false));
  const setSim = (b) => { store.set('mh_sim', b); location.reload(); };
  const [units, setUnitsRaw] = useState(UNITS);
  const setUnits = (u) => { UNITS = u; store.set('mh_units', u); setUnitsRaw(u); };
  const [alarm, setAlarmRaw] = useState(store.get('mh_alarm', true));
  const setAlarm = (b) => { store.set('mh_alarm', b); setAlarmRaw(b); };
  const [creds, setCreds] = useState(profileCreds.get());
  const [profile, setProfile] = useState(null);
  const [name, setName] = useState(store.get('mh_name', ''));
  const [tab, setTab] = useState('play');
  const [sess, setSessionRaw] = useState(session.get());
  const setSession = (s) => { setSessionRaw(s); if (s) session.set(s); else session.del(); };
  const [screen, setScreen] = useState(params.get('join') ? 'join' : 'home');
  const [joinPrefill, setJoinPrefill] = useState((params.get('join') || '').replace(/\D/g, '').slice(0, 5));
  const [view, setView] = useState(null);
  const [offset, setOffset] = useState(0);
  const [now, setNow] = useState(Date.now());
  const [toastMsg, setToastMsg] = useState(null);
  const [chatOpen, setChatOpen] = useState(false);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [gpsCheck, setGpsCheck] = useState(false);
  const [editRules, setEditRules] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [readChat, setReadChat] = useState(0);
  const lastEvent = useRef(null);
  const geo = useGeo(sim);
  const heading = useHeading();

  const toast = useCallback((msg, err = false) => {
    setToastMsg({ msg, err, id: Math.random() });
  }, []);
  useEffect(() => {
    if (!toastMsg) return undefined;
    const t = setTimeout(() => setToastMsg(null), 3200);
    return () => clearTimeout(t);
  }, [toastMsg]);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now() + offset), 250);
    return () => clearInterval(t);
  }, [offset]);

  // ----- profile -----
  const credsRef = useRef(creds);
  credsRef.current = creds;
  const profileApi = useCallback(async (action, extra = {}, rethrowless = false) => {
    const cr = credsRef.current;
    if (!cr) return null;
    try {
      const r = await api('/api/profile', { action, id: cr.id, secret: cr.secret, ...extra });
      if (r.profile) setProfile(r.profile);
      return r;
    } catch (e) {
      if (/wasn’t found/.test(e.message)) { profileCreds.del(); setCreds(null); setProfile(null); }
      if (action !== 'me') toast(e.message, true);
      return null;
    }
  }, [toast]);

  useEffect(() => {
    if (creds) { profileApi('me'); return; }
    api('/api/profile', { action: 'create', name: store.get('mh_name', '') })
      .then((r) => { const c2 = { id: r.id, secret: r.secret }; profileCreds.set(c2); setCreds(c2); setProfile(r.profile); })
      .catch(() => toast('Can’t reach the game server. Check your connection.', true));
  }, [creds]);

  useEffect(() => {
    if (!creds) return undefined;
    const t = setInterval(() => { if (document.visibilityState === 'visible') profileApi('me'); }, sess ? 20000 : 8000);
    return () => clearInterval(t);
  }, [creds, sess, profileApi]);

  // The profile's name is the source of truth; the field only starts empty for a brand-new profile.
  useEffect(() => { if (profile) setName(profile.name === 'Player' ? '' : profile.name); }, [profile && profile.id, profile && profile.name]);

  const saveName = useCallback(async () => {
    const n = name.trim();
    if (!n) return false;
    store.set('mh_name', n);
    if (profile && profile.name !== n) await profileApi('name', { name: n });
    return true;
  }, [name, profile, profileApi]);

  // ?friend=CODE adds a friend once the profile is ready
  const friendParam = useRef((params.get('friend') || '').toUpperCase().replace(/[^A-Z0-9]/g, ''));
  useEffect(() => {
    if (!profile || !friendParam.current) return;
    const code = friendParam.current;
    friendParam.current = '';
    history.replaceState(null, '', location.pathname + (sim ? '?sim=1' : ''));
    if (code === profile.friendCode) return;
    profileApi('addFriend', { friendCode: code }).then((r) => { if (r) { toast('Friend added'); setTab('friends'); } });
  }, [profile && profile.id]);

  const endSession = useCallback((reason) => {
    setSession(null);
    setView(null);
    setChatOpen(false);
    setInviteOpen(false);
    setEditRules(false);
    setScreen('home');
    profileApi('me');
    const msg = { removed: 'You were removed from the game.', host_left: 'The host closed the lobby.', no_game: 'That game is over.', expired: 'That game has expired.', left: null }[reason];
    if (msg) toast(msg, true);
  }, [toast, profileApi]);

  // ----- live game updates -----
  useEffect(() => {
    if (!sess) return undefined;
    const q = new URLSearchParams({ code: sess.code, pid: sess.pid, token: sess.token });
    const es = new EventSource(`/api/stream?${q}`);
    let streamWorks = false;
    let lastAt = 0;
    let phaseNow = null;
    let done = false;
    const apply = (v) => {
      lastAt = Date.now();
      phaseNow = v.phase;
      setOffset(v.serverNow - Date.now());
      setView(v);
    };
    const finish = (reason) => {
      if (done) return;
      done = true;
      es.close();
      endSession(reason);
    };
    es.addEventListener('state', (e) => { streamWorks = true; apply(JSON.parse(e.data)); });
    es.addEventListener('gone', (e) => {
      let reason = 'no_game';
      try { reason = JSON.parse(e.data).reason; } catch (err) { /* keep default */ }
      finish(reason);
    });
    // Some networks and tunnels hold back the live stream. If it goes quiet, ask the server directly.
    let busy = false;
    const poll = setInterval(async () => {
      const live = phaseNow === 'headstart' || phaseNow === 'live';
      if (busy || done || (streamWorks && !(live && Date.now() - lastAt > 3000))) return;
      if (Date.now() - lastAt < 900) return;
      busy = true;
      try {
        const r = await fetch(`/api/state?${q}`, { cache: 'no-store' });
        const data = await r.json();
        if (r.status === 410) finish(data.reason || 'no_game');
        else if (r.ok && !done) apply(data);
      } catch (err) { /* offline for a moment; try again next tick */ }
      busy = false;
    }, 1000);
    return () => { done = true; clearInterval(poll); es.close(); };
  }, [sess, endSession]);

  useEffect(() => {
    if (!view) return;
    const last = view.events[view.events.length - 1];
    if (!last) return;
    if (lastEvent.current != null && last.id > lastEvent.current) toast(last.text);
    lastEvent.current = last.id;
  }, [view && view.events.length && view.events[view.events.length - 1].id]);

  const phase = view ? view.phase : null;
  useEffect(() => { if (phase === 'ended') profileApi('me'); }, [phase]);

  const act = useCallback(async (body, rethrow = false) => {
    if (!sess) return;
    try {
      await api('/api/action', { ...body, code: sess.code, pid: sess.pid, token: sess.token });
    } catch (e) {
      if (e.gone) { endSession('no_game'); return; }
      if (body.type !== 'loc') toast(e.message, true);
      if (rethrow) throw e;
    }
  }, [sess, endSession, toast]);

  // ----- send location -----
  const lastSent = useRef(0);
  const posRef = useRef(null);
  posRef.current = geo.pos;
  const trailing = useRef(null);
  useEffect(() => {
    if (!sess || !geo.pos) return;
    const send = () => {
      const p = posRef.current;
      if (!p) return;
      lastSent.current = Date.now();
      act({ type: 'loc', lat: p.lat, lng: p.lng, acc: p.acc, floor: floorRef.current });
    };
    const wait = 1000 - (Date.now() - lastSent.current);
    clearTimeout(trailing.current);
    if (wait <= 0) send();
    else trailing.current = setTimeout(send, wait);
  }, [sess, geo.pos, act]);
  useEffect(() => {
    if (!sess) return undefined;
    const t = setInterval(() => {
      const p = posRef.current;
      if (p && Date.now() - lastSent.current > 4000) { lastSent.current = Date.now(); act({ type: 'loc', lat: p.lat, lng: p.lng, acc: p.acc, floor: floorRef.current }); }
    }, 2000);
    return () => clearInterval(t);
  }, [sess, act]);
  useEffect(() => { if (sess) geo.start(); }, [sess]);

  const inGame = view && (view.phase === 'headstart' || view.phase === 'live');
  useWakeLock(!!inGame);

  const chatCount = view ? view.chat.length : 0;
  useEffect(() => { if (chatOpen) setReadChat(chatCount); }, [chatOpen, chatCount]);
  const unread = Math.max(0, chatCount - readChat);

  // Google Maps: start loading early; if the key is refused, say so once and keep the standard map.
  useEffect(() => {
    loadGoogleMaps();
    const on = () => { if (MAPS.failed && !MAPS.told) { MAPS.told = true; toast('Google Maps couldn’t load, so the standard map is used.', true); } };
    window.addEventListener('mh-maps', on);
    return () => window.removeEventListener('mh-maps', on);
  }, []);
  const floorCtl = useFloor(view, geo.realPos, act, toast);
  const floorRef = useRef(0);
  floorRef.current = floorCtl.ready ? floorCtl.floor : null;
  const moveSim = useCallback((p) => geo.setSimPos({ lat: p.lat, lng: p.lng, acc: 5 }), [geo.setSimPos]);

  const gameCreds = creds ? { profileId: creds.id, profileSecret: creds.secret } : {};
  const host = async () => {
    unlockAudio();
    geo.start();
    if (!name.trim() && (!profile || profile.name === 'Player')) { toast('Add your name first', true); document.getElementById('name')?.focus(); return; }
    await saveName();
    setScreen('setup');
  };
  const joinScreen = (code = '') => {
    unlockAudio();
    geo.start();
    setJoinPrefill(typeof code === 'string' ? code : '');
    setScreen('join');
  };
  const createGame = async (settings) => {
    try {
      const r = await api('/api/create', { name, settings, ...gameCreds });
      setSession(r);
      setScreen('home');
    } catch (e) { toast(e.message, true); }
  };
  const leave = async () => {
    setLeaving(false);
    await act({ type: 'leave' });
    endSession('left');
  };

  let content;
  if (sess && view) {
    if (view.phase === 'lobby' && editRules && view.me.host) {
      content = html`<${Setup} initial=${view.settings} myPos=${geo.pos} submitLabel="Save rules" onBack=${() => setEditRules(false)} onSubmit=${async (s) => { await act({ type: 'settings', settings: s }); setEditRules(false); }} />`;
    } else if (view.phase === 'lobby') {
      content = html`<${Lobby} v=${view} act=${act} toast=${toast} onEditRules=${() => setEditRules(true)} onLeave=${() => setLeaving(true)} openChat=${() => setChatOpen(true)} unread=${unread} openInvite=${() => { profileApi('me'); setInviteOpen(true); }} />`;
    } else if (view.phase === 'ended') {
      content = html`<${Ended} v=${view} act=${act} onLeave=${leave} />`;
    } else {
      content = html`<${Game} v=${view} now=${now} act=${act} pos=${geo.pos} geo=${geo} heading=${heading} sim=${sim} moveSim=${moveSim} openChat=${() => setChatOpen(true)} unread=${unread} toast=${toast} askLeave=${() => setLeaving(true)} floorCtl=${floorCtl} />`;
    }
  } else if (sess) {
    content = html`<main class="screen"><div class="scroll"><p class="muted">Connecting to the game…</p><button type="button" class="btn ghost" onClick=${() => endSession('left')}>Cancel</button></div></main>`;
  } else if (screen === 'join') {
    content = html`<${JoinScreen} key=${joinPrefill} initialCode=${joinPrefill} name=${name} setName=${setName} saveName=${saveName} creds=${gameCreds} geo=${geo} toast=${toast} onBack=${() => setScreen('home')} onJoined=${(r) => { setSession(r); setScreen('home'); }} />`;
  } else if (screen === 'setup') {
    content = html`<${Setup} initial=${{}} myPos=${geo.pos} submitLabel="Create lobby" onBack=${() => setScreen('home')} onSubmit=${createGame} />`;
  } else {
    let body;
    if (tab === 'friends') body = html`<${FriendsTab} profile=${profile} profileApi=${profileApi} toast=${toast} />`;
    else if (tab === 'history') body = html`<${HistoryTab} profile=${profile} />`;
    else if (tab === 'shop') body = html`<${ShopTab} profile=${profile} profileApi=${profileApi} toast=${toast} />`;
    else if (tab === 'settings') body = html`<${SettingsTab} key=${profile ? profile.id : 'none'} profile=${profile} profileApi=${profileApi} sim=${sim} setSim=${setSim} units=${units} setUnits=${setUnits} alarm=${alarm} setAlarm=${setAlarm} toast=${toast} onGpsCheck=${() => setGpsCheck(true)} onDeleted=${() => { profileCreds.del(); store.del('mh_name'); setName(''); setProfile(null); setCreds(null); setTab('play'); toast('Profile deleted'); }} />`;
    else body = html`<${PlayTab} profile=${profile} name=${name} setName=${setName} saveName=${async () => { if (await saveName()) toast('Name saved'); }} onHost=${host} onJoin=${() => joinScreen('')} joinCode=${(code) => joinScreen(code)} geo=${geo} sim=${sim} profileApi=${profileApi} goTab=${setTab} toast=${toast} onGpsCheck=${() => setGpsCheck(true)} />`;
    content = html`<main class="screen">${sim ? html`<div class="test-strip">Test mode: location is simulated. Turn it off in Settings for real GPS.</div>` : null}${body}<${TabBar} tab=${tab} setTab=${(t) => { setTab(t); profileApi('me'); }} /></main>`;
  }

  const showZone = view && view.phase === 'live' && view.me.outsideSince && view.me.status === 'free';
  const showBlackout = view && view.blackoutUntil && view.blackoutUntil > now;
  return html`<div style="height:100%;position:relative">
    ${content}
    ${view && (view.danger || view.spotted) && view.phase === 'live' ? html`<div class=${'danger-wrap' + (view.settings.floors ? ' floors' : '')}>${view.spotted ? html`<${SpottedAlert} spotted=${view.spotted} now=${now} alarm=${alarm} />` : html`<${DangerAlert} danger=${view.danger} alarm=${alarm} />`}</div>` : null}
    ${showZone ? html`<${ZoneAlarm} v=${view} now=${now} pos=${geo.pos} alarm=${alarm} />` : null}
    ${showBlackout ? html`<${Blackout} until=${view.blackoutUntil} now=${now} />` : null}
    ${chatOpen && view ? html`<${Chat} v=${view} act=${act} onClose=${() => setChatOpen(false)} />` : null}
    ${inviteOpen && view && view.phase === 'lobby' ? html`<${InviteFriends} profile=${profile} profileApi=${profileApi} toast=${toast} onClose=${() => setInviteOpen(false)} />` : null}
    ${gpsCheck ? html`<${GpsCheck} geo=${geo} heading=${heading} onClose=${() => setGpsCheck(false)} />` : null}
    ${leaving ? html`<${ConfirmLeave} inGame=${!!inGame} onCancel=${() => setLeaving(false)} onConfirm=${leave} />` : null}
    <div id="toast-root" aria-live="polite">${toastMsg ? html`<div class=${'toast' + (toastMsg.err ? ' err' : '')}>${toastMsg.msg}</div>` : null}</div>
  </div>`;
}

const root = document.getElementById('app');
root.textContent = '';
render(html`<${App} />`, root);
