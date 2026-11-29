/**
 * Controlador principal de ElectoPredictio:
 *  - Barra interactiva de escrutinio con puntos clickables para cada ola/batch (tanto en directo como en replays)
 *  - Soporte completo para 29-N 2026, backtests históricos (23-J 2023, 10-N 2019, 28-A 2019) y simulaciones
 */
import {
  escapeHtml,
  fetchLiveManifest,
  fetchMeta,
  fetchSummary,
  fmtInt,
  fmtPct,
  fmtSigned,
  fmtSignedInt,
  getChamber,
  isStaticMode,
  partyStyle,
  setChamber,
} from "./api.js?v=25";
import { renderCartogram } from "./cartogram.js?v=25";
import { PactometroController, renderHemicycle } from "./hemicycle.js?v=25";
import {
  renderBiasPanel,
  renderDuelsRadar,
  renderEvolutionChart,
  renderMajorityBar,
} from "./charts.js?v=25";
import { ProvinceModal } from "./provinceModal.js?v=25";

const state = {
  chamber: "congreso",
  meta: null,
  mode: "live",
  wave: "latest",
  waveIndex: 0,
  mapMode: "en_lucha",
  hemiMode: "pred",
  provSort: "tight",
  data: null,
  isPlaying: false,
  playRaf: null,
  playRunId: 0,
  sse: null,
  livePollTimer: null,
  lastKnownWaveHash: null,
};

const els = {
  modeSelect: document.getElementById("modeSelect"),
  liveDot: document.getElementById("liveDot"),
  livePillText: document.getElementById("livePillText"),
  playToggleBtn: document.getElementById("playToggleBtn"),
  returnLiveBtn: document.getElementById("returnLiveBtn"),
  accuracyBadge: document.getElementById("accuracyBadge"),
  barInteractive: document.getElementById("scrutinyBarInteractive"),
  dotsLayer: document.getElementById("scrutinyDotsLayer"),
  dotTooltip: document.getElementById("scrutinyDotTooltip"),
  escrFill: document.getElementById("kpiEscrBar"),
  escrLiveEdge: document.getElementById("kpiEscrLiveEdge"),
  wavesHint: document.getElementById("kpiWavesHint"),
  provQuickSearch: document.getElementById("provQuickSearch"),
  provDatalist: document.getElementById("provDatalist"),
  provSortSelect: document.getElementById("provSortSelect"),
  toast: document.getElementById("toast"),
};

const provinceModal = new ProvinceModal({
  onProvinceChanged: (pid) => {
    history.replaceState(null, "", `#prov=${pid}`);
  },
});

const pactometro = new PactometroController({
  clearBtn: document.getElementById("pactClearBtn"),
  pillsEl: document.getElementById("pactPartyPills"),
  sumEl: document.getElementById("pactSumBig"),
  probEl: document.getElementById("pactProbBig"),
  barEl: document.getElementById("pactBarFill"),
  metaEl: document.getElementById("pactMetaLine"),
  histSvg: document.getElementById("pactHistSvg"),
  majoritiesEl: document.getElementById("majoritiesList"),
});

function showToast(msg) {
  els.toast.textContent = msg;
  els.toast.classList.remove("hidden");
  clearTimeout(els.toast._t);
  els.toast._t = setTimeout(() => els.toast.classList.add("hidden"), 3800);
}

function currentScheme() {
  return state.data?.party_scheme || (state.data?.is_2023_backtest ? "2023" : "2026");
}

function stopPlayback() {
  const wasPlaying = state.isPlaying;
  state.isPlaying = false;
  state.playRunId += 1;
  if (state.playRaf !== null) {
    cancelAnimationFrame(state.playRaf);
    state.playRaf = null;
  }
  els.barInteractive.classList.remove("is-playing");
  els.playToggleBtn.textContent = "Reproducir";
  if (wasPlaying && state.data?.summary) {
    const pct = Math.min(100, Math.max(0, Number(state.data.summary.escrutado_pct || 0)));
    els.escrFill.style.width = `${pct.toFixed(2)}%`;
    document.getElementById("kpiEscrutado").textContent = fmtPct(pct, 1);
  }
}

/**
 * Reproducción continua con velocidad proporcional a (x + 0.5), siendo x ∈ [0, 1] la fracción
 * de la barra llena: dx/dt = k * (x + 0.5) => x(t) = (x0 + 0.5) * exp(k * t) - 0.5.
 * La barra se llena de forma fluida a 60 fps entre cada par de puntos y actualiza los datos al llegar a cada ola.
 */
async function togglePlayback() {
  if (state.isPlaying) {
    stopPlayback();
    return;
  }
  const tl = state.data?.timeline || [];
  if (tl.length < 2) return;

  state.isPlaying = true;
  const runId = ++state.playRunId;
  els.playToggleBtn.textContent = "Pausar";
  els.barInteractive.classList.add("is-playing");

  if (state.waveIndex >= tl.length - 1) {
    await loadWave(0);
    if (!state.isPlaying || state.playRunId !== runId) return;
  }

  // Duración total de 0% -> 100% (~12.5 s): k = ln(1.5 / 0.5) / 12.5 = ln(3) / 12.5
  const K_RATE = Math.log(3.0) / 12.5;
  const pctEl = document.getElementById("kpiEscrutado");

  const animateSegment = (xStart, xEnd) =>
    new Promise((resolve) => {
      const a = Math.min(1, Math.max(0, xStart));
      const b = Math.min(1, Math.max(a, xEnd));
      const durationMs =
        b > a + 1e-5
          ? (Math.log((b + 0.5) / (a + 0.5)) / K_RATE) * 1000
          : 280;
      const t0 = performance.now();

      const step = (now) => {
        if (!state.isPlaying || state.playRunId !== runId) {
          state.playRaf = null;
          resolve(false);
          return;
        }
        const elapsedS = Math.max(0, (now - t0) / 1000);
        if (now - t0 >= durationMs) {
          els.escrFill.style.width = `${(b * 100).toFixed(2)}%`;
          if (pctEl) pctEl.textContent = fmtPct(b * 100, 1);
          state.playRaf = null;
          resolve(true);
          return;
        }
        const xCur =
          b > a + 1e-5
            ? Math.min(b, (a + 0.5) * Math.exp(K_RATE * elapsedS) - 0.5)
            : b;
        els.escrFill.style.width = `${(xCur * 100).toFixed(2)}%`;
        if (pctEl) pctEl.textContent = fmtPct(xCur * 100, 1);
        state.playRaf = requestAnimationFrame(step);
      };

      state.playRaf = requestAnimationFrame(step);
    });

  while (state.isPlaying && state.playRunId === runId) {
    const curTl = state.data?.timeline || [];
    const nextIdx = state.waveIndex + 1;
    if (nextIdx >= curTl.length) {
      stopPlayback();
      return;
    }
    const xStart = Number(curTl[state.waveIndex]?.escrutado_pct || 0) / 100;
    const xEnd = Number(curTl[nextIdx]?.escrutado_pct || 0) / 100;
    const completed = await animateSegment(xStart, xEnd);
    if (!completed || !state.isPlaying || state.playRunId !== runId) return;
    await loadWave(nextIdx);
    if (!state.isPlaying || state.playRunId !== runId) return;
    if (nextIdx >= (state.data?.timeline?.length || 0) - 1) {
      stopPlayback();
      return;
    }
  }
}

async function loadWave(waveIdxOrLatest) {
  const tl = state.data?.timeline || [];
  if (typeof waveIdxOrLatest === "number") {
    state.waveIndex = waveIdxOrLatest;
    if (state.mode === "live" && tl[waveIdxOrLatest]?.wave_id) {
      // If clicking the very last live wave, track "latest" so new RTVE batches auto-advance!
      state.wave = waveIdxOrLatest === tl.length - 1 ? "latest" : String(tl[waveIdxOrLatest].wave_id);
    } else {
      state.wave = String(waveIdxOrLatest);
    }
  } else {
    state.wave = "latest";
  }

  try {
    const resp = await fetchSummary(state.mode, state.wave);
    state.data = resp;
    const newTl = resp.timeline || [];
    if (state.wave === "latest") {
      state.waveIndex = Math.max(0, newTl.length - 1);
    } else if (state.mode === "live") {
      const idx = newTl.findIndex((w) => String(w.wave_id) === String(state.wave));
      state.waveIndex = idx >= 0 ? idx : Math.max(0, newTl.length - 1);
    }
    renderAll();
    if (provinceModal.isOpen()) {
      provinceModal.refreshIfOpen({
        mode: state.mode,
        wave: state.wave,
        meta: state.meta,
        is2023: currentScheme(),
      });
    }
  } catch (err) {
    showToast(`Error cargando datos: ${err.message}`);
  }
}

function findHeroMajorityBloc(majorities, scheme) {
  if (!majorities || majorities.length === 0) return null;
  if (scheme === "senate_2026") {
    return majorities[0];
  }
  if (scheme === "2019") {
    return majorities.find((m) => m.label.includes("Cs") && m.label.includes("Vox")) || majorities[0];
  }
  if (scheme === "2023") {
    return majorities.find((m) => m.label === "PP + Vox") || majorities[0];
  }
  return majorities.find((m) => m.label.includes("PP") && m.label.includes("Vox") && !m.label.includes("CC")) || majorities[1] || majorities[0];
}

function formatWaveClock(w) {
  if (w.clock) return w.clock;
  if (Number(w.escrutado_pct || 0) <= 0) return "20:00";
  const ts = w.rtve_last_modified || w.fetched_at || "";
  if (ts.includes("T")) {
    try {
      const d = new Date(ts);
      if (!Number.isNaN(d.getTime())) {
        return d.toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" });
      }
    } catch (_) {}
  }
  return "";
}

function renderScrutinyDots(timeline, currentIdx, isLive) {
  els.dotsLayer.innerHTML = "";
  els.dotTooltip.classList.add("hidden");
  if (!timeline || timeline.length === 0) return;

  // Deduplicate exact-0% prior duplicates in live mode while keeping every real batch dot
  const points = [];
  timeline.forEach((w, i) => {
    const pct = Math.min(100, Math.max(0, Number(w.escrutado_pct || 0)));
    if (isLive && i > 0 && pct === 0 && points.length > 0 && points[points.length - 1].pct === 0) {
      points[points.length - 1] = { w, i, pct };
    } else {
      points.push({ w, i, pct });
    }
  });

  // Live edge gray extension bar (shows how far live count has progressed when inspecting an older dot!)
  const maxPct = Math.max(...points.map((p) => p.pct), 0);
  const curPct = Math.min(100, Math.max(0, Number(timeline[currentIdx]?.escrutado_pct || 0)));
  els.escrFill.style.width = `${curPct.toFixed(2)}%`;
  els.escrLiveEdge.style.width = isLive && curPct < maxPct ? `${maxPct.toFixed(2)}%` : "0%";

  points.forEach(({ w, i, pct }) => {
    const isActive = i === currentIdx;
    const isPassed = i < currentIdx;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "scrutiny-dot" + (isActive ? " active" : isPassed ? " passed" : "");
    btn.style.left = `${pct.toFixed(2)}%`;
    const clk = formatWaveClock(w);
    const hasDec = pct > 0 && pct < 99.95 && Math.abs(pct - Math.round(pct)) >= 0.05;
    const label = `${fmtPct(pct, hasDec || (pct > 0 && pct < 10) ? 1 : 0)}${clk ? ` · ${clk}` : ""}`;
    btn.setAttribute("aria-label", `Ver ola ${i + 1}: ${label}`);

    btn.addEventListener("mouseenter", () => {
      els.dotTooltip.textContent = label;
      els.dotTooltip.style.left = `${Math.min(92, Math.max(8, pct)).toFixed(1)}%`;
      els.dotTooltip.classList.remove("hidden");
    });
    btn.addEventListener("mouseleave", () => {
      els.dotTooltip.classList.add("hidden");
    });
    btn.addEventListener("click", (evt) => {
      evt.stopPropagation();
      stopPlayback();
      loadWave(i);
    });
    els.dotsLayer.appendChild(btn);
  });

  // Hint under bar
  if (points.length > 1) {
    els.wavesHint.textContent = isLive
      ? `${points.length} lotes recibidos · pulsa un punto`
      : `Ola ${currentIdx + 1}/${timeline.length} · pulsa un punto`;
  } else {
    els.wavesHint.textContent = isLive ? "Cada nuevo lote de RTVE añadirá un punto" : "";
  }
}

function renderAll() {
  const resp = state.data;
  if (!resp || !state.meta) return;
  const s = resp.summary;
  const scheme = currentScheme();
  const tl = resp.timeline || [];
  const hasReal = s.real_valid_votes > 0;
  const isLive = state.mode === "live";

  const isSenate = state.chamber === "senado" || scheme === "senate_2026";
  const totalSeats = Number(s.total_seats || (isSenate ? 209 : 350));
  const majThreshold = Number(s.majority_threshold || (isSenate ? 105 : 176));

  // Masthead edition & chamber copy
  if (state.mode === "backtest_10n_2019") {
    document.getElementById("brandEdition").textContent = "10-N 2019";
  } else if (state.mode === "backtest_28a_2019") {
    document.getElementById("brandEdition").textContent = "28-A 2019";
  } else if (scheme === "2023") {
    document.getElementById("brandEdition").textContent = "23-J 2023";
  } else {
    document.getElementById("brandEdition").textContent = "29-N 2026";
  }

  const majProbCap = document.getElementById("majProbCap");
  if (majProbCap) majProbCap.textContent = `opción de ≥${majThreshold}`;
  const hemiSub = document.getElementById("hemiSub");
  if (hemiSub) {
    hemiSub.innerHTML = isSenate
      ? `Distribución de los ${totalSeats} senadores electos del Senado. Mayoría absoluta electa en <strong>${majThreshold}</strong> (sin incluir designación autonómica).`
      : `Distribución de los ${totalSeats} escaños del Congreso de los Diputados. Mayoría absoluta en <strong>${majThreshold}</strong>.`;
  }
  const pactSub = document.getElementById("pactSub");
  if (pactSub) {
    pactSub.textContent = `Combina candidaturas para calcular su suma y la probabilidad Monte Carlo de alcanzar ${majThreshold} ${isSenate ? "senadores" : "escaños"}.`;
  }
  const pactProbHead = document.getElementById("pactProbHead");
  if (pactProbHead) pactProbHead.textContent = `Prob. ≥ ${majThreshold}`;
  const pactBarThreshold = document.getElementById("pactBarThreshold");
  if (pactBarThreshold) pactBarThreshold.textContent = String(majThreshold);
  const duelsSub = document.getElementById("duelsSub");
  if (duelsSub) {
    duelsSub.textContent = isSenate
      ? "Duelos más ajustados en el reparto por listas abiertas (LOREG art. 166). Pulsa cualquiera para abrir la circunscripción."
      : "Duelos con mayor incertidumbre en el reparto D'Hondt. Pulsa cualquiera para abrir la provincia.";
  }
  const pendingSubLabel = document.getElementById("pendingSubLabel");
  if (pendingSubLabel) {
    pendingSubLabel.textContent = isSenate
      ? "Mayores circunscripciones pendientes"
      : "Mayores municipios y distritos pendientes";
  }
  const provsTitle = document.getElementById("provsTitle");
  if (provsTitle) provsTitle.textContent = `Las ${(s.provinces_summary || []).length || (isSenate ? 60 : 52)} circunscripciones`;
  const provsSub = document.getElementById("provsSub");
  if (provsSub) {
    provsSub.textContent = isSenate
      ? "Pulsa en cualquier provincia o isla para consultar los candidatos en disputa y el mapa municipal."
      : "Pulsa en cualquier provincia para consultar la carrera por el último escaño (actual y predicha) y el desglose municipal.";
  }
  const footerLaw = document.getElementById("footerLaw");
  if (footerLaw) {
    footerLaw.innerHTML = isSenate
      ? "<strong>EscruTracker</strong> · Feed JSON directo de RTVE · Listas abiertas por voto limitado (LOREG art. 166 · 209 senadores electos)."
      : "<strong>EscruTracker</strong> · Feed JSON directo de RTVE · Ley D'Hondt exacta (LOREG art. 163, barrera 3% sobre voto válido).";
  }
  if (els.provQuickSearch) {
    els.provQuickSearch.placeholder = isSenate ? "Buscar provincia o isla…" : "Buscar provincia…";
  }

  if (isLive) {
    els.liveDot.className = "live-dot" + (resp.live_status?.last_error ? " err" : "");
    const sec = resp.live_status?.poll_interval_s || 15;
    els.livePillText.textContent = resp.live_status?.last_error
      ? "Reconectando RTVE"
      : `En directo · auto ${sec} s`;
    if (resp.live_status?.wave_hash) {
      state.lastKnownWaveHash = resp.live_status.wave_hash;
    } else if (tl.length > 0 && tl[tl.length - 1]?.wave_id) {
      state.lastKnownWaveHash = String(tl[tl.length - 1].wave_id);
    }
  } else {
    els.liveDot.className = "live-dot sim";
    els.livePillText.textContent =
      state.mode === "sondeo_sigmados"
        ? "Sondeo 20:00 · Sigma Dos"
        : state.mode === "sondeo_gesop"
        ? "Sondeo 20:00 · GESOP"
        : state.mode === "sondeo_sociometrica"
        ? "Sondeo 20:00 · SocioMétrica"
        : state.mode === "sondeo_ncreport"
        ? "Sondeo 20:00 · NC Report"
        : scheme === "2026" || scheme === "senate_2026"
        ? "Simulación 29-N"
        : `Histórico ${scheme}`;
  }

  // Inline playback, return-to-live, and backtest accuracy right on the hero scrutiny header!
  const isRewindingLive = isLive && tl.length > 1 && state.waveIndex < tl.length - 1;
  els.returnLiveBtn.classList.toggle("hidden", !isRewindingLive);
  els.playToggleBtn.classList.toggle("hidden", isLive || tl.length < 2);

  const metrics = s.meta?.backtest_metrics;
  if (metrics && metrics.real_seats_misplaced !== null && metrics.escrutado_pct < 99.9) {
    els.accuracyBadge.classList.remove("hidden");
    els.accuracyBadge.innerHTML = `Error: <strong>${metrics.pred_seats_misplaced}</strong> esc. (bruto ${metrics.real_seats_misplaced})`;
  } else if (metrics && metrics.escrutado_pct === 0) {
    els.accuracyBadge.classList.remove("hidden");
    els.accuracyBadge.innerHTML = `Prior 0%: error ${metrics.pred_seats_misplaced} esc.`;
  } else {
    els.accuracyBadge.classList.add("hidden");
  }

  // Hero strip: Escrutinio + Interactive Dot-Bar!
  document.getElementById("kpiEscrutado").textContent = fmtPct(s.escrutado_pct, 1);
  const activeWave = tl[state.waveIndex];
  document.getElementById("kpiClock").textContent =
    Number(s.escrutado_pct || 0) <= 0
      ? "20:00"
      : s.meta?.clock || (activeWave ? formatWaveClock(activeWave) : "") || "—";
  renderScrutinyDots(tl, state.waveIndex, isLive);
  const realTurnTxt =
    s.real_turnout_pct !== null && s.real_turnout_pct !== undefined && Number(s.real_turnout_pct) > 0
      ? fmtPct(s.real_turnout_pct, 2)
      : "—";
  const unitsLbl = s.units_label || "unidades territoriales";
  document.getElementById("kpiUnitsCount").textContent =
    `${fmtInt(s.units_counted)} / ${fmtInt(s.units_total)} ${unitsLbl} · part. ${realTurnTxt}`;

  // Hero strip: Majority Confidence-Interval Bar!
  const heroBloc = findHeroMajorityBloc(s.majorities, scheme);
  renderMajorityBar({
    svg: document.getElementById("majGaugeSvg"),
    eyebrowEl: document.getElementById("majGaugeEyebrow"),
    centralEl: document.getElementById("majCentralVal"),
    ciEl: document.getElementById("majCiText"),
    probEl: document.getElementById("majProbNum"),
    bloc: heroBloc,
    hasReal,
    is2023: scheme,
  });

  // Province search & modal selector
  const provs = s.provinces_summary || [];
  els.provDatalist.innerHTML = provs.map((p) => `<option value="${escapeHtml(p.name)}"></option>`).join("");
  provinceModal.populateProvinceDropdown(provs);

  // 1. Centerpiece Map
  renderCartogram({
    svg: document.getElementById("cartogramSvg"),
    tooltipEl: document.getElementById("mapTooltip"),
    keyBarEl: document.getElementById("mapKeyBar"),
    legendEl: document.getElementById("mapLegend"),
    summary: s,
    meta: state.meta,
    mapMode: state.mapMode,
    is2023: scheme,
    onSelectProvince: openProvince,
  });

  // 2. Right rail: Results Table + Hemicycle + Pactómetro
  renderNationalTable(s, scheme);

  const hemiSeats = state.hemiMode === "real"
    ? s.national.real_seats
    : (s.national.predicted_seats_central || s.national.pred_seats_central);
  renderHemicycle({
    svg: document.getElementById("hemicycleSvg"),
    tooltipEl: document.getElementById("hemiTooltip"),
    seatsDict: hemiSeats,
    meta: state.meta,
    is2023: scheme,
    totalSeats,
    majorityThreshold: majThreshold,
    subtitle: state.hemiMode === "real"
      ? `escrutinio actual (${fmtPct(s.escrutado_pct, 1)})`
      : `predicción central · mayoría ${majThreshold}`,
  });

  pactometro.updateContext({
    summary: s,
    meta: state.meta,
    mode: state.mode,
    wave: state.wave,
    is2023: scheme,
  });

  // 3. Evolution chart
  renderEvolutionChart({
    svg: document.getElementById("timelineSvg"),
    timeline: tl,
    currentWaveIdx: state.waveIndex,
    meta: state.meta,
    is2023: scheme,
    onSelectWave: (idx) => {
      stopPlayback();
      loadWave(idx);
    },
  });

  // 4. Duels + What remains
  renderDuelsRadar({
    listEl: document.getElementById("duelsRadarList"),
    badgeEl: document.getElementById("duelsBadge"),
    duels: s.duels,
    provincesSummary: provs,
    meta: state.meta,
    is2023: scheme,
    onSelectProvince: openProvince,
  });

  renderBiasPanel({
    narrativeEl: document.getElementById("biasNarrative"),
    urbanBarsEl: document.getElementById("urbanBars"),
    pendingEl: document.getElementById("pendingPlacesList"),
    bias: s.bias,
    onSelectProvince: openProvince,
  });

  // 5. All 52 provinces table
  renderProvincesTable(provs, scheme);

  // 6. Quiet methodology models strip
  renderModelsPanel(s, scheme);

  document.getElementById("footerStamp").textContent =
    `Cálculo: ${Math.round(s.compute_ms)} ms · Última actualización: ${s.rtve_last_modified || "—"}`;
}

function renderNationalTable(summary, scheme) {
  const tbody = document.getElementById("nationalTableBody");
  const rows = (summary.national?.table || []).filter((r) => r.competing);
  const hasReal = summary.real_valid_votes > 0;
  const prevRef = summary.national?.prev_ref_label || "23J";

  const headS = document.getElementById("natDeltaSeatsHead");
  const headP = document.getElementById("natDeltaPctHead");
  if (headS) headS.textContent = `Δ${prevRef}`;
  if (headP) headP.textContent = `Δ%`;

  const fmtNum = (n, d = 1) =>
    Number(n).toLocaleString("es-ES", { minimumFractionDigits: d, maximumFractionDigits: d });

  tbody.innerHTML = rows.map((r) => {
    const st = partyStyle(r.party, state.meta, scheme);
    const hasDS = r.delta_seats !== null && r.delta_seats !== undefined;
    const dsCls = !hasDS ? "delta-zero" : r.delta_seats > 0 ? "delta-pos" : r.delta_seats < 0 ? "delta-neg" : "delta-zero";
    const dRealS = r.delta_real_seats !== undefined && r.delta_real_seats !== null
      ? r.delta_real_seats
      : (hasReal && r.seats_prev !== null && r.seats_prev !== undefined ? r.real_seats - r.seats_prev : null);
    const dRealSCls = dRealS === null ? "delta-zero-real" : dRealS > 0 ? "delta-pos-real" : dRealS < 0 ? "delta-neg-real" : "delta-zero-real";

    const hasDP = r.delta_pct !== null && r.delta_pct !== undefined;
    const dpCls = !hasDP ? "delta-zero" : r.delta_pct > 0.25 ? "delta-pos" : r.delta_pct < -0.25 ? "delta-neg" : "delta-zero";
    const dRealP = r.delta_real_pct !== undefined && r.delta_real_pct !== null
      ? r.delta_real_pct
      : (hasReal && r.pct_prev !== null && r.pct_prev !== undefined ? r.real_pct - r.pct_prev : null);
    const dRealPCls = dRealP === null ? "delta-zero-real" : dRealP > 0.25 ? "delta-pos-real" : dRealP < -0.25 ? "delta-neg-real" : "delta-zero-real";

    const prevTitle = hasDP
      ? `${prevRef}: ${r.seats_prev ?? "—"} esc. · ${fmtPct(r.pct_prev, 1)}`
      : `Sin equivalente directo en ${prevRef}`;
    const biasTitle = hasReal ? `Sesgo bruto vs pred.: ${fmtSigned(r.bias_pct, 1)} pts` : "";
    const realSeatsTxt = hasReal ? String(r.real_seats) : "—";
    const realPctTxt = hasReal ? fmtNum(r.real_pct, 1) : "—";

    return `
      <tr>
        <td>
          <div class="party-cell">
            <span class="swatch" style="background:${st.color}"></span>
            <span>${escapeHtml(st.short)}</span>
          </div>
        </td>
        <td class="tnum dual-cell" title="${escapeHtml(biasTitle)}"><span class="dual-grid dual-seats"><span class="v-pred">${r.pred_seats_central}</span><span class="v-sep">/</span><span class="v-real">${realSeatsTxt}</span></span></td>
        <td class="num range-muted">${r.pred_seats_p10}–${r.pred_seats_p90}</td>
        <td class="tnum dual-cell" title="${escapeHtml(prevTitle)}"><span class="dual-grid dual-dseats"><span class="${dsCls}">${hasDS ? fmtSignedInt(r.delta_seats) : "—"}</span><span class="v-sep">/</span><span class="${dRealSCls}">${dRealS !== null ? fmtSignedInt(dRealS) : "—"}</span></span></td>
        <td class="tnum dual-cell" title="${escapeHtml(biasTitle)}"><span class="dual-grid dual-pct"><span class="v-pred">${fmtNum(r.pred_pct, 1)}</span><span class="v-sep">/</span><span class="v-real">${realPctTxt}</span></span></td>
        <td class="tnum dual-cell" title="${escapeHtml(prevTitle)}"><span class="dual-grid dual-dpct"><span class="${dpCls}">${hasDP ? fmtSigned(r.delta_pct, 1) : "—"}</span><span class="v-sep">/</span><span class="${dRealPCls}">${dRealP !== null ? fmtSigned(dRealP, 1) : "—"}</span></span></td>
      </tr>
    `;
  }).join("");

  const foot = document.getElementById("railFootnote");
  if (scheme === "senate_2026") {
    foot.textContent = hasReal
      ? `Escrutinio del Senado al ${fmtPct(summary.escrutado_pct, 1)} (${summary.units_counted}/${summary.units_total} circunscripciones). Total: 209 senadores electos (mayoría electa: 105).`
      : "Prior 0% Senado: 209 senadores electos en 60 circunscripciones (30% Sigma Dos + 17,5% c/u GESOP, SocioMétrica, NC Report y consenso previo) con coaliciones oficiales 29-N.";
  } else if (state.mode === "sondeo_sigmados") {
    foot.textContent = "Sondeo a pie de urna RTVE / Sigma Dos (20:00): PP 131–136, PSOE 119–124, Vox 44–48, Frentes 15–16, ERC 9–10, Bildu 7–8, Adelante 4–5, Junts 4–5, PNV 2–3, BNG 2, CC 1.";
  } else if (state.mode === "sondeo_gesop") {
    foot.textContent = "Tracking El Periódico / GESOP (20:00, n=2.982): PP 130–138 (33,0%), PSOE 113–125 (29,6%), Vox 47–57 (15,7%), Frentes 16–20 (9,0%), ERC 9–12, Bildu 9–11, Adelante 3–6, Junts 3–4, BNG 2, PNV 1–2.";
  } else if (state.mode === "sondeo_sociometrica") {
    foot.textContent = "Panel electoral El Español / SocioMétrica (20:00): PP 137 (131–141), UPN–PP 2, PSOE 115 (111–120), Vox 53 (48–57), ERC 10–12, Bildu 7–8, FA 4–8, Adelante 3–5, Compromís 3–4, Junts 3–5, PNV 3–4, BNG 2, CC 1.";
  } else if (state.mode === "sondeo_ncreport") {
    foot.textContent = "Sondeo La Razón / NC Report (20:00): PP 130–134 (+2 UPN), Vox 64–67, PSOE 112–116, Frente Amplio 9–10, Compromís 2–3, Adelante 3, ERC 8–9, Bildu 7–8, Junts 5–6, PNV 3–4, BNG 2, CC 1.";
  } else {
    const rural = fmtPct(summary.bias?.rural_escrutado_pct, 1);
    const urban = fmtPct(summary.bias?.urban_escrutado_pct, 1);
    const notes = (summary.national?.prev_bloc_notes || []).join(" ");
    const lead = hasReal
      ? `Avance rural (<5k): ${rural} · urbano (>20k): ${urban}.`
      : "Prior 0%: 30% Sigma Dos (RTVE) + 17,5% c/u GESOP, SocioMétrica, NC Report y previas.";
    foot.textContent = notes ? `${lead} ${notes}` : lead;
  }
}

function renderModelsPanel(summary, scheme) {
  const container = document.getElementById("modelsCards");
  const descriptions = {
    feature_ridge: "Regresión Ridge multinivel sobre perfil político histórico y tamaño; capta transferencias vivas.",
    knn_match: "Emparejamiento no paramétrico con los 24 municipios o distritos escrutados más afines.",
    ratio_greg: "Estimador de ratio multiplicativo Horvitz–Thompson / GREG por estrato urbano, CCAA y provincia.",
    cluster_strata: "Post-estratificación sobre 28 clústeres socio-políticos homogéneos más residuo territorial EB.",
    additive_mrp: "Swing aditivo en puntos porcentuales post-estratificado por CCAA, tamaño urbano y provincia.",
    hier_swing: "Swing log-ratio jerárquico Empirical Bayes (Nacional estratificado → CCAA → Provincia).",
  };

  const models = summary.models || [];
  container.innerHTML = models.map((m) => {
    const topChips = Object.entries(m.seats || {})
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([k, v]) => {
        const st = partyStyle(k, state.meta, scheme);
        return `<span class="mini-chip"><span class="swatch" style="background:${st.color};width:7px;height:7px"></span>${escapeHtml(st.short)} <strong>${v}</strong></span>`;
      }).join("");
    return `
      <div class="model-col">
        <div class="model-head">
          <strong>${escapeHtml(m.label || m.name || "")}</strong>
          <span class="muted small tnum">Peso ${Math.round(m.weight * 100)}%</span>
        </div>
        <div class="muted small">${escapeHtml(m.note || descriptions[m.key] || "")}</div>
        <div class="model-chips">${topChips}</div>
      </div>
    `;
  }).join("");

  const uLbl = summary.units_label || "municipios y distritos";
  document.getElementById("computeMetaLine").textContent =
    `Tiempo de cálculo: ${Math.round(summary.compute_ms)} ms · ${models.length} modelos sobre ${fmtInt(summary.units_total)} ${uLbl} + 4.000 simulaciones Monte Carlo.`;
}

function renderProvincesTable(provs, scheme) {
  const tbody = document.getElementById("provincesTableBody");
  const sorted = [...provs];
  if (state.provSort === "tight") {
    sorted.sort((a, b) => {
      const da = a.top_duel ? -a.top_duel.conditional_alt : 1;
      const db = b.top_duel ? -b.top_duel.conditional_alt : 1;
      if (da !== db) return da - db;
      return (a.race_pred_margin || 1e9) - (b.race_pred_margin || 1e9);
    });
  } else if (state.provSort === "seats") {
    sorted.sort((a, b) => b.seats - a.seats);
  } else if (state.provSort === "escr_asc") {
    sorted.sort((a, b) => a.escrutado_pct - b.escrutado_pct);
  } else if (state.provSort === "escr_desc") {
    sorted.sort((a, b) => b.escrutado_pct - a.escrutado_pct);
  } else {
    sorted.sort((a, b) => a.name.localeCompare(b.name, "es"));
  }

  tbody.innerHTML = sorted.map((p) => {
    const pScores = p.pred_pct || p.pred_expected || {};
    const chips = Object.entries(p.pred_seats || {})
      .sort((a, b) => b[1] - a[1] || (pScores[b[0]] || 0) - (pScores[a[0]] || 0))
      .map(([k, v]) => {
        const st = partyStyle(k, state.meta, scheme);
        return `<span class="seat-chip" style="background:${st.color}">${escapeHtml(st.short)} ${v}</span>`;
      }).join("");
    const marginTxt = p.race_pred_margin ? `${fmtInt(p.race_pred_margin)} v.` : "—";
    const duelNote = p.top_duel
      ? `<span class="muted small"> (${Math.round(p.top_duel.conditional_alt * 100)}%)</span>`
      : "";
    return `
      <tr class="clickable-row" data-prov="${p.prov_id}">
        <td><strong>${escapeHtml(p.short_name)}</strong></td>
        <td class="muted">${escapeHtml(p.ccaa)}</td>
        <td class="num tnum muted">${p.seats}</td>
        <td class="num tnum">${fmtPct(p.escrutado_pct, 0)}</td>
        <td><div class="seat-badges-inline">${chips}</div></td>
        <td class="num tnum" style="font-weight:${p.has_duel ? 700 : 400};color:${p.has_duel ? "var(--amber)" : "var(--ink-2)"}">${marginTxt}${duelNote}</td>
      </tr>
    `;
  }).join("");

  tbody.querySelectorAll(".clickable-row").forEach((tr) => {
    tr.addEventListener("click", () => openProvince(Number(tr.dataset.prov)));
  });
}

function openProvince(provId) {
  provinceModal.open(provId, {
    mode: state.mode,
    wave: state.wave,
    meta: state.meta,
    is2023: currentScheme(),
  });
}

async function pollLiveChanges() {
  if (document.visibilityState === "hidden") return;
  try {
    const m = await fetchLiveManifest();
    const key = m.wave_hash || (m.latest_wave_id != null ? String(m.latest_wave_id) : null) || (m.wave_id != null ? String(m.wave_id) : null);
    if (key && state.lastKnownWaveHash && key !== state.lastKnownWaveHash) {
      state.lastKnownWaveHash = key;
      const pct = Number(m.escrutado_pct ?? 0);
      showToast(`Nuevo lote RTVE: ${fmtPct(pct, 1)} escrutado`);
      if (state.mode === "live") {
        await loadWave(state.wave === "latest" ? "latest" : state.waveIndex);
      }
    } else if (key && !state.lastKnownWaveHash) {
      state.lastKnownWaveHash = key;
    }
  } catch (_) {}
}

function connectLiveUpdates() {
  if (state.sse) {
    state.sse.close();
    state.sse = null;
  }
  if (state.livePollTimer) {
    clearInterval(state.livePollTimer);
    state.livePollTimer = null;
  }

  // En modo servidor FastAPI usamos SSE en tiempo real; en modo estático (GitHub Pages) polling automático cada 15 s
  if (!isStaticMode()) {
    try {
      const es = new EventSource("/api/live/stream");
      es.onmessage = (evt) => {
        try {
          const payload = JSON.parse(evt.data);
          if (payload.type === "wave_update") {
            const evtChamber = payload.chamber || "congreso";
            if (evtChamber !== state.chamber) return;
            if (payload.wave_id != null) state.lastKnownWaveHash = String(payload.wave_id);
            const cLabel = evtChamber === "senado" ? "Senado" : "Congreso";
            showToast(`Nuevo lote RTVE (${cLabel}): ${fmtPct(payload.escrutado_pct, 1)} escrutado`);
            if (state.mode === "live") {
              loadWave(state.wave === "latest" ? "latest" : state.waveIndex);
            }
          }
        } catch (_) {}
      };
      state.sse = es;
    } catch (_) {}
  }

  const intervalMs = Math.max(10000, Number(state.meta?.live_status?.poll_interval_s || 15) * 1000);
  state.livePollTimer = setInterval(pollLiveChanges, intervalMs);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") pollLiveChanges();
  });
}

function populateModeSelect(meta) {
  const scenarios = meta.scenarios || [];
  const scSondeos = scenarios.filter((sc) => sc.group === "sondeos" || sc.id.startsWith("sondeo_"));
  const sc29n = scenarios.filter((sc) => sc.group === "escenarios_29n" || (!sc.group && !sc.id.startsWith("backtest_") && !sc.id.startsWith("sondeo_")));
  const scHist = scenarios.filter((sc) => sc.group === "backtests" || (!sc.group && sc.id.startsWith("backtest_")));
  const renderOpts = (arr) =>
    arr.map((sc) => `<option value="${escapeHtml(sc.id)}">${escapeHtml(sc.title || sc.label)}</option>`).join("");
  els.modeSelect.innerHTML = [
    `<option value="live">En directo · RTVE 29-N</option>`,
    scSondeos.length ? `<optgroup label="Sondeo a pie de urna (20:00)">${renderOpts(scSondeos)}</optgroup>` : "",
    sc29n.length ? `<optgroup label="Escenarios 29-N">${renderOpts(sc29n)}</optgroup>` : "",
    scHist.length ? `<optgroup label="Backtests históricos">${renderOpts(scHist)}</optgroup>` : "",
  ].join("");
  els.modeSelect.value = state.mode;
}

function syncChamberButtons() {
  const wrap = document.getElementById("chamberSwitch");
  if (!wrap) return;
  wrap.querySelectorAll(".ch-btn").forEach((btn) => {
    const active = btn.dataset.chamber === state.chamber;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-selected", active ? "true" : "false");
  });
}

async function switchChamber(newChamber) {
  const target = newChamber === "senado" ? "senado" : "congreso";
  if (target === state.chamber && state.meta) return;
  stopPlayback();
  if (provinceModal.isOpen()) provinceModal.close();

  state.chamber = target;
  setChamber(target);
  syncChamberButtons();
  state.mode = "live";
  state.wave = "latest";
  state.waveIndex = 0;
  state.lastKnownWaveHash = null;

  try {
    const url = new URL(window.location.href);
    if (target === "senado") url.searchParams.set("chamber", "senado");
    else url.searchParams.delete("chamber");
    history.replaceState(null, "", url.pathname + url.search);
  } catch (_) {}

  try {
    state.meta = await fetchMeta();
    populateModeSelect(state.meta);
    await loadWave("latest");
  } catch (err) {
    showToast(`Error cambiando a ${target}: ${err.message}`);
  }
}

function bindUI() {
  const chWrap = document.getElementById("chamberSwitch");
  if (chWrap) {
    chWrap.querySelectorAll(".ch-btn").forEach((btn) => {
      btn.addEventListener("click", () => switchChamber(btn.dataset.chamber));
    });
  }

  const reloadBtn = document.getElementById("reloadPageBtn");
  if (reloadBtn) {
    reloadBtn.addEventListener("click", () => {
      window.location.reload();
    });
  }

  els.modeSelect.addEventListener("change", () => {
    stopPlayback();
    state.mode = els.modeSelect.value;
    loadWave(state.mode === "live" ? "latest" : 3);
  });

  els.playToggleBtn.addEventListener("click", togglePlayback);
  els.returnLiveBtn.addEventListener("click", () => loadWave("latest"));

  // Click anywhere along the scrutiny bar -> snap to the closest batch dot!
  els.barInteractive.addEventListener("click", (evt) => {
    const tl = state.data?.timeline || [];
    if (tl.length < 2) return;
    const rect = els.barInteractive.getBoundingClientRect();
    const clickPct = Math.min(100, Math.max(0, ((evt.clientX - rect.left) / Math.max(rect.width, 1)) * 100));
    let bestIdx = 0;
    let bestDist = Infinity;
    tl.forEach((w, i) => {
      const d = Math.abs(Number(w.escrutado_pct || 0) - clickPct);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    });
    stopPlayback();
    loadWave(bestIdx);
  });

  document.getElementById("mapModeSegmented").querySelectorAll(".utab").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#mapModeSegmented .utab").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.mapMode = btn.dataset.mapMode;
      renderAll();
    });
  });

  document.getElementById("hemiModeSeg").querySelectorAll(".ps-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#hemiModeSeg .ps-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.hemiMode = btn.dataset.hemiMode;
      renderAll();
    });
  });

  els.provQuickSearch.addEventListener("change", () => {
    const q = els.provQuickSearch.value.trim().toLowerCase();
    const provs = state.data?.summary?.provinces_summary || [];
    const match = provs.find(
      (p) => p.name.toLowerCase() === q || p.short_name.toLowerCase() === q || p.name.toLowerCase().includes(q)
    );
    if (match) {
      els.provQuickSearch.value = "";
      openProvince(match.prov_id);
    }
  });

  els.provSortSelect.addEventListener("change", () => {
    state.provSort = els.provSortSelect.value;
    renderProvincesTable(state.data?.summary?.provinces_summary || [], currentScheme());
  });
}

async function bootstrap() {
  bindUI();
  try {
    const urlCh = new URLSearchParams(window.location.search).get("chamber");
    if (urlCh === "senado") {
      state.chamber = "senado";
      setChamber("senado");
    }
    syncChamberButtons();

    state.meta = await fetchMeta();
    populateModeSelect(state.meta);

    await loadWave("latest");
    connectLiveUpdates();

    const hashMatch = window.location.hash.match(/^#prov=(\d+)$/);
    if (hashMatch) {
      const pid = Number(hashMatch[1]);
      if (pid >= 1 && pid <= 400) openProvince(pid);
    }
  } catch (err) {
    showToast(`Error inicializando: ${err.message}`);
  }
}

bootstrap();
