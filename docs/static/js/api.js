/**
 * Cliente API dual para ElectoPredictio:
 *  - Modo servidor FastAPI (/api/* + SSE /api/live/stream)
 *  - Modo estático GitHub Pages (./data/*.json + auto-detección de lotes cada 15s + Pactómetro MC en cliente)
 */

const _metaTag = (name) => document.querySelector(`meta[name="${name}"]`)?.getAttribute("content") || "";
const _urlFeed = (() => {
  try {
    const f = new URLSearchParams(window.location.search).get("feed");
    if (f && (f.startsWith("https://") || f.startsWith("./") || f.startsWith("/"))) return f.replace(/\/+$/, "");
  } catch (_) {}
  return "";
})();

let _staticMode = Boolean(_metaTag("electo-static-base") || _urlFeed);
let _staticBase = (_metaTag("electo-static-base") || "./data").replace(/\/+$/, "");
let _liveBase = (_urlFeed || _metaTag("electo-live-base") || _staticBase).replace(/\/+$/, "");
let _chamber = "congreso";

const _replayCache = new Map();
const _replayMcCache = new Map();
const _liveMcCache = new Map();
const _provsWaveCache = new Map();
const _lastManifestByChamber = new Map();
const _lastSummaryByKey = new Map();

export function getChamber() {
  return _chamber;
}

export function setChamber(ch) {
  _chamber = ch === "senado" ? "senado" : "congreso";
}

function _cStaticBase() {
  return _chamber === "senado" ? `${_staticBase}/senado` : _staticBase;
}

function _cLiveBase() {
  return _chamber === "senado" ? `${_liveBase}/senado` : _liveBase;
}

export function isStaticMode() {
  return _staticMode;
}

export function getLiveBase() {
  return _cLiveBase();
}

async function _fetchJson(url, noStore = false) {
  const r = await fetch(url, noStore ? { cache: "no-store" } : undefined);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

export async function fetchMeta() {
  if (!_staticMode) {
    try {
      const r = await fetch(`/api/meta?chamber=${_chamber}`);
      const ct = r.headers.get("content-type") || "";
      if (r.ok && ct.includes("application/json")) {
        return r.json();
      }
      _staticMode = true;
    } catch (_) {
      _staticMode = true;
    }
  }
  const meta = await _fetchJson(`${_cStaticBase()}/meta.json?t=${Date.now()}`, true);
  try {
    const manifest = await fetchLiveManifest();
    if (manifest) {
      meta.live_status = {
        poller_active: true,
        poll_interval_s: manifest.poll_interval_s || 15,
        last_check_at: manifest.updated_at || null,
        last_error: null,
        wave_id: manifest.latest_wave_id,
        wave_hash: manifest.wave_hash,
        rtve_last_modified: manifest.rtve_last_modified,
        escrutado_pct: manifest.escrutado_pct || 0,
        waves_stored: (manifest.timeline || []).length,
      };
    }
  } catch (_) {}
  return meta;
}

export async function fetchLiveManifest() {
  if (!_staticMode) {
    return _fetchJson(`/api/live/status?chamber=${_chamber}`, true);
  }
  const m = await _fetchJson(`${_cLiveBase()}/live/manifest.json?t=${Date.now()}`, true);
  _lastManifestByChamber.set(_chamber, m);
  return m;
}

export async function fetchSummary(mode = "live", wave = "latest") {
  const ch = _chamber;
  if (!_staticMode) {
    const params = new URLSearchParams({ mode, wave: String(wave), chamber: ch });
    return _fetchJson(`/api/summary?${params.toString()}`);
  }

  if (mode === "live") {
    const manifest = await fetchLiveManifest();
    const wid = wave === "latest" || wave === null || wave === undefined
      ? manifest.latest_wave_id
      : String(wave);
    const waveUrl = String(wave) === "latest"
      ? `${_cLiveBase()}/live/latest.json?t=${Date.now()}`
      : `${_cLiveBase()}/live/waves/w_${wid}.json?t=${Date.now()}`;
    const payload = await _fetchJson(waveUrl, true);
    if (payload.mc_samples) {
      _liveMcCache.set(`${ch}:live:${wave}`, { samples: payload.mc_samples, party_codes: payload.party_codes });
      _liveMcCache.set(`${ch}:live:${wid}`, { samples: payload.mc_samples, party_codes: payload.party_codes });
    }
    const resp = {
      chamber: ch,
      mode: "live",
      party_scheme: ch === "senado" ? "senate_2026" : "2026",
      is_2023_backtest: false,
      party_codes: payload.party_codes,
      live_status: {
        poller_active: true,
        poll_interval_s: manifest.poll_interval_s || 15,
        last_check_at: manifest.updated_at,
        last_error: null,
        wave_id: manifest.latest_wave_id,
        wave_hash: manifest.wave_hash,
        rtve_last_modified: manifest.rtve_last_modified,
        escrutado_pct: manifest.escrutado_pct || 0,
        waves_stored: (manifest.timeline || []).length,
      },
      summary: payload.summary,
      timeline: manifest.timeline || [],
      _resolved_wave_id: payload.wave_id ?? wid,
    };
    _lastSummaryByKey.set(`${ch}:live:${wave}`, resp);
    return resp;
  }

  // Static replay scenario (cached per chamber + scenario!)
  const rKey = `${ch}:${mode}`;
  let bundle = _replayCache.get(rKey);
  if (!bundle) {
    bundle = await _fetchJson(`${_cStaticBase()}/replays/${mode}/summary.json`);
    _replayCache.set(rKey, bundle);
  }
  const waves = bundle.waves || [];
  const idx = wave === "latest" || wave === null || wave === undefined
    ? Math.max(0, waves.length - 1)
    : Math.max(0, Math.min(waves.length - 1, Number(wave) || 0));
  const w = waves[idx];
  const resp = {
    chamber: ch,
    mode,
    party_scheme: bundle.party_scheme || (ch === "senado" ? "senate_2026" : (bundle.is_2023_backtest ? "2023" : "2026")),
    is_2023_backtest: (bundle.party_scheme || "") === "2023" || Boolean(bundle.is_2023_backtest),
    party_codes: bundle.party_codes,
    live_status: null,
    summary: w.summary,
    timeline: bundle.timeline || [],
    _resolved_wave_idx: w.wave_index ?? idx,
  };
  _lastSummaryByKey.set(`${ch}:${mode}:${wave}`, resp);
  return resp;
}

export async function fetchProvince(provId, mode = "live", wave = "latest") {
  const ch = _chamber;
  if (!_staticMode) {
    const params = new URLSearchParams({ mode, wave: String(wave), chamber: ch });
    return _fetchJson(`/api/province/${provId}?${params.toString()}`);
  }
  const key = String(provId);
  if (mode === "live") {
    const manifest = _lastManifestByChamber.get(ch) || (await fetchLiveManifest());
    const wid = wave === "latest" || wave === null || wave === undefined
      ? manifest.latest_wave_id
      : String(wave);
    const cacheKey = `${ch}:live:${wid}`;
    let bundle = _provsWaveCache.get(cacheKey);
    if (!bundle) {
      bundle = await _fetchJson(`${_cLiveBase()}/live/waves/w_${wid}_provs.json?t=${Date.now()}`, true);
      _provsWaveCache.set(cacheKey, bundle);
    }
    const prov = bundle.provinces?.[key];
    if (!prov) throw new Error(`Circunscripción ${provId} no encontrada`);
    return {
      chamber: ch,
      mode: "live",
      party_scheme: ch === "senado" ? "senate_2026" : "2026",
      is_2023_backtest: false,
      party_codes: bundle.party_codes,
      escrutado_nacional_pct: bundle.escrutado_nacional_pct,
      province: prov,
    };
  }
  const rKey = `${ch}:${mode}`;
  const summaryBundle = _replayCache.get(rKey) || (await _fetchJson(`${_cStaticBase()}/replays/${mode}/summary.json`));
  const waves = summaryBundle.waves || [];
  const idx = wave === "latest" || wave === null || wave === undefined
    ? Math.max(0, waves.length - 1)
    : Math.max(0, Math.min(waves.length - 1, Number(wave) || 0));
  const wIdx = waves[idx]?.wave_index ?? idx;
  const cacheKey = `${ch}:${mode}:${wIdx}`;
  let provBundle = _provsWaveCache.get(cacheKey);
  if (!provBundle) {
    provBundle = await _fetchJson(`${_cStaticBase()}/replays/${mode}/w_${wIdx}_provs.json`);
    _provsWaveCache.set(cacheKey, provBundle);
  }
  const prov = provBundle.provinces?.[key];
  if (!prov) throw new Error(`Circunscripción ${provId} no encontrada`);
  return {
    chamber: ch,
    mode,
    party_scheme: summaryBundle.party_scheme || (ch === "senado" ? "senate_2026" : (summaryBundle.is_2023_backtest ? "2023" : "2026")),
    is_2023_backtest: (summaryBundle.party_scheme || "") === "2023" || Boolean(summaryBundle.is_2023_backtest),
    party_codes: summaryBundle.party_codes,
    escrutado_nacional_pct: provBundle.escrutado_nacional_pct,
    province: prov,
  };
}

function _evalClientPactometro(samples, partyCodes, parties, summary, threshold = 176) {
  const nat = summary?.national || {};
  const clean = [...new Set(parties)].filter((p) => partyCodes.includes(p));
  const centralMap = nat.predicted_seats_central || nat.pred_seats_central || {};
  const central = clean.reduce((acc, p) => acc + Number(centralMap[p] || 0), 0);
  const real = clean.reduce((acc, p) => acc + Number(nat.real_seats?.[p] || 0), 0);

  if (clean.length === 0) {
    return {
      parties: [], threshold, central: 0, real: 0, mean: 0, p10: 0, p90: 0,
      prob_threshold: 0, histogram: [],
    };
  }
  if (!samples || samples.length === 0) {
    const p10 = clean.reduce((acc, p) => acc + Number(nat.predicted_seats_p10?.[p] || 0), 0);
    const p90 = clean.reduce((acc, p) => acc + Number(nat.predicted_seats_p90?.[p] || 0), 0);
    return {
      parties: clean, threshold, central, real, mean: central, p10, p90,
      prob_threshold: central >= threshold ? 1.0 : 0.0,
      histogram: [{ seat: central, prob: 1.0 }],
    };
  }

  const idxs = clean.map((p) => partyCodes.indexOf(p));
  const n = samples.length;
  const draws = new Int32Array(n);
  let sum = 0;
  let hits = 0;
  let lo = 1e9;
  let hi = -1e9;
  const freq = new Map();

  for (let i = 0; i < n; i++) {
    const row = samples[i];
    let s = 0;
    for (let j = 0; j < idxs.length; j++) s += row[idxs[j]] || 0;
    draws[i] = s;
    sum += s;
    if (s >= threshold) hits++;
    if (s < lo) lo = s;
    if (s > hi) hi = s;
    freq.set(s, (freq.get(s) || 0) + 1);
  }
  draws.sort();
  const q10 = draws[Math.min(n - 1, Math.floor(0.10 * (n - 1)))];
  const q90 = draws[Math.min(n - 1, Math.floor(0.90 * (n - 1)))];

  // Exact integer-width histogram bins (no sawtooth aliasing!)
  const span = Math.max(1, hi - lo + 1);
  const step = Math.max(1, Math.ceil(span / 32));
  const buckets = new Map();
  for (const [seat, cnt] of freq.entries()) {
    const binLo = lo + Math.floor((seat - lo) / step) * step;
    buckets.set(binLo, (buckets.get(binLo) || 0) + cnt);
  }
  const histogram = [...buckets.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([binLo, cnt]) => ({
      seat: binLo + 0.5 * (step - 1),
      seat_lo: binLo,
      seat_hi: binLo + step - 1,
      step,
      prob: Number((cnt / n).toFixed(4)),
    }));

  return {
    parties: clean,
    threshold,
    central,
    real,
    mean: Number((sum / n).toFixed(1)),
    p10: q10,
    p90: q90,
    prob_threshold: Number((hits / n).toFixed(4)),
    histogram,
  };
}

export async function queryPactometro(parties, mode = "live", wave = "latest", threshold = 176) {
  const ch = _chamber;
  if (!_staticMode) {
    const r = await fetch("/api/pactometro", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ parties, mode, wave, threshold, chamber: ch }),
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
  }

  const cachedSum = _lastSummaryByKey.get(`${ch}:${mode}:${wave}`);
  if (mode === "live") {
    const mcObj = _liveMcCache.get(`${ch}:live:${wave}`) || _liveMcCache.get(`${ch}:live:${cachedSum?._resolved_wave_id}`);
    return _evalClientPactometro(
      mcObj?.samples,
      mcObj?.party_codes || cachedSum?.party_codes || [],
      parties,
      cachedSum?.summary,
      threshold,
    );
  }

  const rKey = `${ch}:${mode}`;
  let mcBundle = _replayMcCache.get(rKey);
  if (!mcBundle) {
    try {
      mcBundle = await _fetchJson(`${_cStaticBase()}/replays/${mode}/mc.json`);
      _replayMcCache.set(rKey, mcBundle);
    } catch (_) {
      mcBundle = { party_codes: cachedSum?.party_codes || [], waves: {} };
    }
  }
  const wIdx = cachedSum?._resolved_wave_idx ?? (wave === "latest" ? 10 : Number(wave) || 0);
  const samples = mcBundle.waves?.[`w${wIdx}`] || null;
  return _evalClientPactometro(
    samples,
    mcBundle.party_codes || cachedSum?.party_codes || [],
    parties,
    cachedSum?.summary,
    threshold,
  );
}

export function fmtInt(n) {
  if (n === null || n === undefined || Number.isNaN(Number(n))) return "—";
  return Math.round(Number(n)).toLocaleString("es-ES");
}

export function fmtSignedInt(n) {
  if (n === null || n === undefined || Number.isNaN(Number(n))) return "—";
  const v = Math.round(Number(n));
  if (v === 0) return "=";
  return (v > 0 ? "+" : "−") + Math.abs(v).toLocaleString("es-ES");
}

export function fmtPct(n, d = 1) {
  if (n === null || n === undefined || Number.isNaN(Number(n))) return "—";
  return Number(n).toLocaleString("es-ES", {
    minimumFractionDigits: d,
    maximumFractionDigits: d,
  }) + "%";
}

export function fmtSigned(n, d = 1) {
  if (n === null || n === undefined || Number.isNaN(Number(n))) return "—";
  const v = Number(n);
  if (Math.abs(v) < 0.05) return "0,0";
  const sign = v > 0 ? "+" : "−";
  return sign + Math.abs(v).toLocaleString("es-ES", {
    minimumFractionDigits: d,
    maximumFractionDigits: d,
  });
}

export function fmtHalfSeats(n) {
  if (Number.isInteger(n)) return String(n);
  return Number(n).toLocaleString("es-ES", { maximumFractionDigits: 1 });
}

export function partyStyle(code, meta, scheme = "2026") {
  if (!meta) return { color: "#94A3B8", short: code };
  const s = scheme === true ? "2023" : scheme === false ? "2026" : String(scheme || "2026");
  if (s === "2023" && meta.parties.parties_2023) {
    const p23 = meta.parties.parties_2023;
    return { color: p23.colors[code] || "#94A3B8", short: p23.short[code] || code };
  }
  if (s === "2019" && meta.parties.parties_2019) {
    const p19 = meta.parties.parties_2019;
    return { color: p19.colors[code] || "#94A3B8", short: p19.short[code] || code };
  }
  return {
    color: meta.parties.colors[code] || "#94A3B8",
    short: meta.parties.short[code] || code,
  };
}

export function partyOrder(meta, scheme = "2026") {
  const s = scheme === true ? "2023" : scheme === false ? "2026" : String(scheme || "2026");
  if (s === "2023" && meta?.parties?.parties_2023) return meta.parties.parties_2023.order;
  if (s === "2019" && meta?.parties?.parties_2019) return meta.parties.parties_2019.order;
  return meta?.parties?.tile_order || [];
}

export function hemicycleOrder(meta, scheme = "2026") {
  const s = scheme === true ? "2023" : scheme === false ? "2026" : String(scheme || "2026");
  if (s === "2023") {
    return ["SUMAR", "CUP", "BNG", "EH_BILDU", "ERC", "PSOE", "TERUEL", "SORIA", "PNV", "JUNTS", "CCA", "UPN", "PP", "VOX"];
  }
  if (s === "2019") {
    return ["CUP", "UP", "MP", "COMPROMIS", "BNG", "EH_BILDU", "ERC", "PSOE", "TERUEL", "PRC", "PNV", "JUNTS", "CCA", "CS", "NA+", "PP", "VOX"];
  }
  return meta?.parties?.hemicycle_order || [];
}

export function escapeHtml(str) {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
