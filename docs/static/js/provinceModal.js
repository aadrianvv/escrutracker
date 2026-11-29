/**
 * Modal editorial provincial: carrera por el último escaño (Actual vs Predicción),
 * escalera D'Hondt, escenarios Monte Carlo y mapa municipal interactivo por ganador.
 */
import { escapeHtml, fetchProvince, fmtInt, fmtPct, fmtSigned, fmtSignedInt, partyStyle } from "./api.js?v=25";

const SVG_NS = "http://www.w3.org/2000/svg";
const NON_COMPETING_CODES = new Set(["X", "Z", "OTROS", "BLANCO"]);
const GEOM_CACHE = new Map();

function svgEl(tag, attrs = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

async function fetchProvinceGeometry(provId, geomFile = null) {
  const pid = Number(provId);
  const file = geomFile || (pid > 52 ? `s_${pid}.json` : `p_${String(pid).padStart(2, "0")}.json`);
  if (GEOM_CACHE.has(file)) return GEOM_CACHE.get(file);
  const url = `./static/geom/${file}`;
  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`HTTP ${resp.status} cargando geometría provincial`);
  const data = await resp.json();
  GEOM_CACHE.set(file, data);
  return data;
}

export class ProvinceModal {
  constructor({ onProvinceChanged } = {}) {
    this.backdrop = document.getElementById("provinceModal");
    this.titleEl = document.getElementById("pmTitle");
    this.metaEl = document.getElementById("pmMeta");
    this.selectEl = document.getElementById("pmProvSelect");
    this.kpiEl = document.getElementById("pmKpiStrip");
    this.raceRealEl = document.getElementById("pmRaceReal");
    this.racePredEl = document.getElementById("pmRacePred");
    this.partiesBody = document.getElementById("pmPartiesBody");
    this.scenariosEl = document.getElementById("pmScenarios");
    this.urbanBinsEl = document.getElementById("pmUrbanBins");
    this.munMapSvg = document.getElementById("pmMunMapSvg");
    this.munTooltip = document.getElementById("pmMunTooltip");
    this.munLegend = document.getElementById("pmMunLegend");
    this.munDetail = document.getElementById("pmMunDetail");
    this.mapModeSeg = document.getElementById("pmMapModeSeg");
    this.unitSearchEl = document.getElementById("pmUnitSearch");
    this.unitDatalist = document.getElementById("pmUnitDatalist");

    this.currentProvId = null;
    this.orderedProvIds = [];
    this.currentData = null;
    this.currentGeom = null;
    this.munMapMode = "real";
    this.userPinnedMapMode = false;
    this.selectedMunId = null;
    this.selectedDistrictSlug = null;
    this.context = { mode: "live", wave: "latest", meta: null, is2023: false };
    this.onProvinceChanged = onProvinceChanged;

    this._bindEvents();
  }

  _bindEvents() {
    document.getElementById("pmCloseBtn").addEventListener("click", () => this.close());
    this.backdrop.addEventListener("click", (e) => {
      if (e.target === this.backdrop) this.close();
    });
    document.getElementById("pmPrevBtn").addEventListener("click", () => {
      if (!this.currentProvId) return;
      const list = this.orderedProvIds;
      if (list.length > 0) {
        const idx = list.indexOf(this.currentProvId);
        const nextId = list[(idx - 1 + list.length) % list.length];
        this.open(nextId, this.context);
      } else {
        this.open(this.currentProvId > 1 ? this.currentProvId - 1 : 52, this.context);
      }
    });
    document.getElementById("pmNextBtn").addEventListener("click", () => {
      if (!this.currentProvId) return;
      const list = this.orderedProvIds;
      if (list.length > 0) {
        const idx = list.indexOf(this.currentProvId);
        const nextId = list[(idx + 1) % list.length];
        this.open(nextId, this.context);
      } else {
        this.open(this.currentProvId < 52 ? this.currentProvId + 1 : 1, this.context);
      }
    });
    this.selectEl.addEventListener("change", () => {
      this.open(Number(this.selectEl.value), this.context);
    });

    this.mapModeSeg.querySelectorAll(".ps-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.userPinnedMapMode = true;
        this.munMapMode = btn.dataset.mm;
        this._syncMapModeButtons();
        this._renderMunicipalMap();
      });
    });

    this.unitSearchEl.addEventListener("change", () => this._selectBySearchQuery());
    this.unitSearchEl.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        this._selectBySearchQuery();
      }
    });

    document.addEventListener("keydown", (e) => {
      if (!this.backdrop.classList.contains("hidden") && e.key === "Escape") this.close();
    });
  }

  _syncMapModeButtons() {
    this.mapModeSeg.querySelectorAll(".ps-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.mm === this.munMapMode);
    });
  }

  _selectBySearchQuery() {
    const q = this.unitSearchEl.value.trim().toLowerCase();
    const mm = this.currentData?.mun_map;
    if (!q || !mm) return;

    // 1. Check districts first (e.g. "Madrid · Salamanca" or "Salamanca")
    const distMatch = (mm.districts || []).find((d) => {
      const lbl = d[2].toLowerCase();
      return lbl === q || `${this.currentData.short_name.toLowerCase()} · ${lbl}` === q || lbl.includes(q);
    });
    const munExact = (mm.muns || []).find((m) => m[1].toLowerCase() === q);
    const munMatch = munExact || (mm.muns || []).find((m) => m[1].toLowerCase().includes(q));

    if (munExact) {
      this.selectedMunId = munExact[0];
      this.selectedDistrictSlug = null;
      this.unitSearchEl.value = "";
      this._renderMunicipalMap();
    } else if (distMatch) {
      this.selectedMunId = distMatch[0];
      this.selectedDistrictSlug = distMatch[1];
      this.unitSearchEl.value = "";
      this._renderMunicipalMap();
    } else if (munMatch) {
      this.selectedMunId = munMatch[0];
      this.selectedDistrictSlug = null;
      this.unitSearchEl.value = "";
      this._renderMunicipalMap();
    }
  }

  populateProvinceDropdown(provincesSummary) {
    const sorted = [...(provincesSummary || [])].sort((a, b) => a.name.localeCompare(b.name, "es"));
    this.orderedProvIds = sorted.map((p) => Number(p.prov_id));
    this.selectEl.innerHTML = sorted
      .map((p) => `<option value="${p.prov_id}">${escapeHtml(p.name)} (${p.seats} esc.)</option>`)
      .join("");
  }

  isOpen() {
    return !this.backdrop.classList.contains("hidden");
  }

  async open(provId, context) {
    const prevProv = this.currentProvId;
    this.context = { ...context };
    this.currentProvId = Number(provId);
    const provChanged = prevProv !== this.currentProvId;
    if (provChanged) {
      this.selectedMunId = null;
      this.selectedDistrictSlug = null;
      this.userPinnedMapMode = false;
      this.unitSearchEl.value = "";
    }
    this.selectEl.value = String(this.currentProvId);
    this.backdrop.classList.remove("hidden");
    document.body.style.overflow = "hidden";
    if (provChanged) this.titleEl.textContent = "Cargando…";

    try {
      const resp = await fetchProvince(this.currentProvId, this.context.mode, this.context.wave);
      const geom = await fetchProvinceGeometry(this.currentProvId, resp.province?.geom_file).catch(() => null);
      this.currentData = resp.province;
      this.currentGeom = geom;
      this.context.is2023 = resp.party_scheme || (resp.is_2023_backtest ? "2023" : "2026");

      // Smart default: Actual si hay votos escrutados en la provincia, Predicción si sigue al 0%
      if (!this.userPinnedMapMode) {
        this.munMapMode = (this.currentData.real_valid_votes || 0) > 0 ? "real" : "pred";
      }
      this._syncMapModeButtons();

      const muns = this.currentData.mun_map?.muns || [];
      if (this.selectedMunId === null && muns.length > 0) {
        this.selectedMunId = muns[0][0]; // Capital / municipio más poblado por defecto
      }

      this._renderAll();
      if (this.onProvinceChanged) this.onProvinceChanged(this.currentProvId);
    } catch (err) {
      this.titleEl.textContent = `Error cargando provincia ${provId}`;
      this.metaEl.textContent = err.message;
    }
  }

  async refreshIfOpen(context) {
    if (!this.isOpen() || !this.currentProvId) return;
    await this.open(this.currentProvId, context);
  }

  close() {
    this.backdrop.classList.add("hidden");
    document.body.style.overflow = "";
    if (window.location.hash.startsWith("#prov=")) {
      history.replaceState(null, "", window.location.pathname + window.location.search);
    }
  }

  _renderAll() {
    const p = this.currentData;
    const { meta, is2023 } = this.context;
    if (!p) return;

    this.titleEl.textContent = p.name;
    this.metaEl.textContent = `${p.ccaa} · ${p.seats} ${p.seats === 1 ? "escaño" : "escaños"} · ${fmtPct(p.escrutado_pct, 2)} escrutado · censo ${fmtInt(p.censo)}`;

    const fmtSeatLineHtml = (obj) => {
      const entries = Object.entries(obj || {}).sort((a, b) => b[1] - a[1]);
      if (entries.length === 0) return `<span class="muted">Sin escrutar</span>`;
      return entries
        .map(([k, v]) => `<span class="seat-token">${escapeHtml(partyStyle(k, meta, is2023).short)} ${v}</span>`)
        .join(" · ");
    };

    this.kpiEl.innerHTML = `
      <div>
        <div class="eyebrow">Escrutado</div>
        <div class="pm-kpi-val tnum">${fmtPct(p.escrutado_pct, 2)}</div>
        <div class="muted small tnum">${fmtInt(p.real_valid_votes)} válidos · ${fmtInt(p.rem_valid_votes)} pend.</div>
      </div>
      <div>
        <div class="eyebrow">Reparto predicho</div>
        <div class="pm-kpi-val" style="font-size:14.5px;font-family:var(--sans);margin-top:6px;line-height:1.4">${fmtSeatLineHtml(p.pred_seats_central)}</div>
        <div class="muted small">Prob. reparto modal: ${fmtPct(p.modal_prob * 100, 1)}</div>
      </div>
      <div>
        <div class="eyebrow">Reparto actual</div>
        <div class="pm-kpi-val" style="font-size:14.5px;font-family:var(--sans);margin-top:6px;line-height:1.4">${fmtSeatLineHtml(p.real_seats)}</div>
        <div class="muted small">${p.chamber === "senado" ? "Listas abiertas · LOREG art. 166" : "D'Hondt LOREG (barrera 3%)"}</div>
      </div>
      <div>
        <div class="eyebrow">Participación</div>
        <div class="pm-kpi-val tnum">${p.real_turnout_pct > 0 ? fmtPct(p.real_turnout_pct, 2) : "—"}</div>
        <div class="muted small tnum">${p.real_valid_votes > 0 ? `Est. final: ${fmtPct(p.pred_turnout_pct, 1)} · ${fmtInt(p.pred_valid_votes)} v.` : "Esperando datos de RTVE"}</div>
      </div>
    `;

    this._renderRace(this.raceRealEl, p.race_real);
    this._renderRace(this.racePredEl, p.race_pred);

    const prevRef = p.prev_ref_label || "23J";
    const pmHead = document.getElementById("pmDeltaSeatsHead");
    if (pmHead) pmHead.textContent = `Δ${prevRef}`;
    const hasReal = p.real_valid_votes > 0;

    const fmtNum = (n, d = 1) =>
      Number(n).toLocaleString("es-ES", { minimumFractionDigits: d, maximumFractionDigits: d });

    this.partiesBody.innerHTML = (p.parties || []).map((r) => {
      const st = partyStyle(r.party, meta, is2023);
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

      const prevTitle = hasDP ? `${prevRef}: ${r.seats_prev ?? "—"} esc. · ${fmtPct(r.pct_prev, 1)}` : `Sin equivalente directo en ${prevRef}`;
      const realSeatsTxt = hasReal ? String(r.real_seats) : "—";
      const realPctTxt = hasReal ? fmtNum(r.real_pct, 1) : "—";

      return `
        <tr>
          <td>
            <div class="party-cell">
              <span class="swatch" style="background:${st.color}"></span>
              <span>${escapeHtml(r.label || st.short)}</span>
            </div>
          </td>
          <td class="tnum dual-cell"><span class="dual-grid dual-seats"><span class="v-pred">${r.pred_seats_central}</span><span class="v-sep">/</span><span class="v-real">${realSeatsTxt}</span></span></td>
          <td class="num range-muted">${r.competing ? `${r.pred_seats_p10}–${r.pred_seats_p90}` : "—"}</td>
          <td class="tnum dual-cell" title="${escapeHtml(prevTitle)}"><span class="dual-grid dual-dseats"><span class="${dsCls}">${hasDS ? fmtSignedInt(r.delta_seats) : "—"}</span><span class="v-sep">/</span><span class="${dRealSCls}">${dRealS !== null ? fmtSignedInt(dRealS) : "—"}</span></span></td>
          <td class="tnum dual-cell"><span class="dual-grid dual-pct"><span class="v-pred">${fmtNum(r.pred_pct, 1)}</span><span class="v-sep">/</span><span class="v-real">${realPctTxt}</span></span></td>
          <td class="tnum dual-cell" title="${escapeHtml(prevTitle)}"><span class="dual-grid dual-dpct"><span class="${dpCls}">${hasDP ? fmtSigned(r.delta_pct, 1) : "—"}</span><span class="v-sep">/</span><span class="${dRealPCls}">${dRealP !== null ? fmtSigned(dRealP, 1) : "—"}</span></span></td>
          <td class="num tnum muted">${hasReal ? fmtInt(r.real_votes) : "—"}</td>
        </tr>
      `;
    }).join("");

    this.scenariosEl.innerHTML = (p.top_scenarios || [])
      .filter((sc, i) => i === 0 || sc.prob >= 0.005)
      .map((sc, i) => {
        const chips = Object.entries(sc.seats)
          .sort((a, b) => b[1] - a[1])
          .map(([k, v]) => {
            const st = partyStyle(k, meta, is2023);
            return `<span class="seat-chip" style="background:${st.color}">${escapeHtml(st.short)} ${v}</span>`;
          }).join(" ");
        return `
          <div class="scenario-row">
            <div class="seat-badges-inline">${chips}</div>
            <span class="tnum" style="font-weight:700;color:${i === 0 ? "var(--accent)" : "var(--ink-2)"}">${fmtPct(sc.prob * 100, 1)}</span>
          </div>
        `;
      }).join("");

    this.urbanBinsEl.innerHTML = (p.urban_bins || []).map((b) => `
      <div class="urban-row">
        <div class="urban-head">
          <span>${escapeHtml(b.label)} <span class="muted">(${b.units})</span></span>
          <span class="tnum" style="font-weight:700">${fmtPct(b.escrutado_pct, 1)}</span>
        </div>
        <div class="progress-track"><div class="progress-fill" style="width:${Math.min(100, b.escrutado_pct).toFixed(1)}%"></div></div>
      </div>
    `).join("");

    this._renderMunicipalMap();
  }

  _renderRace(container, race) {
    const { meta, is2023 } = this.context;
    if (!race || !race.has_data || !race.holder) {
      container.innerHTML = `<div class="muted small" style="padding:16px 0">Todavía no hay votos escrutados en esta provincia.</div>`;
      return;
    }

    const h = race.holder;
    const ru = race.runner_up;
    const stH = partyStyle(h.party, meta, is2023);
    const stR = ru ? partyStyle(ru.party, meta, is2023) : null;

    let callout = "";
    if (ru) {
      callout = `
        <div class="race-callout">
          <div class="race-vs-row">
            <span>
              <span class="swatch" style="background:${stH.color}"></span>
              Último escaño (#${race.seats}): <strong style="color:${stH.color}">${escapeHtml(h.label || stH.short)}</strong> (${h.seat_number}.º)
            </span>
          </div>
          <div class="race-vs-row">
            <span>Aspirante: <strong style="color:${stR.color}">${escapeHtml(ru.label || stR.short)}</strong> (${ru.target_seat}.º)</span>
            <span class="race-margin-big tnum">+${fmtInt(ru.votes_needed)} v.</span>
          </div>
          <div class="race-sub-note">
            Necesita <strong>${fmtInt(ru.votes_needed)} votos extra</strong> (${fmtPct(ru.pct_needed, 2)}) o <strong>${fmtInt(ru.transfer_votes_needed)} votos</strong> traspasados desde ${escapeHtml(h.label || stH.short)}.
          </div>
          ${ru.blocked_by_threshold ? `<span class="thresh-warn">Por debajo de la barrera legal del 3% (${fmtInt(race.threshold_votes)} votos)</span>` : ""}
        </div>
      `;
    } else {
      callout = `
        <div class="race-callout">
          <div>Último escaño (#${race.seats}): <strong style="color:${stH.color}">${escapeHtml(h.label || stH.short)}</strong></div>
        </div>
      `;
    }

    const ladder = race.ladder || [];
    const maxQ = Math.max(...ladder.map((l) => l.quotient), 1);
    let ladderHtml = `<div class="ladder">`;
    for (const row of ladder) {
      if (row.is_first_out) {
        ladderHtml += `<div class="ladder-cutoff"><span>CORTE #${race.seats}</span></div>`;
      }
      const st = partyStyle(row.party, meta, is2023);
      const wPct = Math.max(4, (row.quotient / maxQ) * 100).toFixed(1);
      const isSenate = this.currentData?.chamber === "senado";
      const slotSuffix = isSenate ? `#${row.divisor}` : `÷${row.divisor}`;
      ladderHtml += `
        <div class="ladder-row ${row.won ? "won" : "out"}">
          <span class="tnum muted">#${row.rank}</span>
          <span class="party-cell" style="font-size:11.5px">
            <span class="swatch" style="background:${st.color}"></span>
            <span>${escapeHtml(row.label || st.short)} <span class="muted">${slotSuffix}</span></span>
          </span>
          <div class="ladder-bar-bg">
            <div class="ladder-bar-fill" style="width:${wPct}%;background:${st.color}"></div>
          </div>
          <span class="tnum num" style="font-weight:${row.is_last_won || row.is_first_out ? 700 : 500}">${fmtInt(row.quotient)}</span>
        </div>
      `;
    }
    ladderHtml += `</div>`;

    let moreCh = "";
    if ((race.challengers || []).length > 1) {
      const others = race.challengers.slice(1, 3).map((c) => {
        const sc = partyStyle(c.party, meta, is2023);
        return `<span><strong style="color:${sc.color}">${escapeHtml(c.label || sc.short)}</strong> (+${fmtInt(c.votes_needed)} v.)</span>`;
      }).join(" · ");
      moreCh = `<div class="race-sub-note mt-14">Siguientes aspirantes: ${others}</div>`;
    }

    container.innerHTML = callout + ladderHtml + moreCh;
  }

  _winnerOf(partyCodes, votesVec) {
    if (!votesVec) return null;
    let bestCode = null;
    let bestVotes = -1;
    let total = 0;
    for (let i = 0; i < partyCodes.length; i++) {
      const v = Number(votesVec[i] || 0);
      total += v;
      if (!NON_COMPETING_CODES.has(partyCodes[i]) && v > bestVotes) {
        bestVotes = v;
        bestCode = partyCodes[i];
      }
    }
    if (total <= 0 || !bestCode) return null;
    return { code: bestCode, votes: bestVotes, total, pct: (100 * bestVotes) / total };
  }

  _renderMunicipalMap() {
    const p = this.currentData;
    const mm = p?.mun_map;
    const { meta, is2023 } = this.context;
    if (!p || !mm || !this.munMapSvg) return;

    const partyCodes = mm.parties || [];
    const muns = mm.muns || [];
    const districts = mm.districts || [];
    const munById = new Map();
    for (const row of muns) munById.set(row[0], row);

    // Populate autocomplete search datalist (all municipalities + urban districts)
    if (this.unitDatalist) {
      const opts = [
        ...muns.map((m) => `<option value="${escapeHtml(m[1])}"></option>`),
        ...districts.map((d) => `<option value="${escapeHtml(d[2])}"></option>`),
      ];
      this.unitDatalist.innerHTML = opts.join("");
    }

    const svg = this.munMapSvg;
    svg.innerHTML = "";
    this.munTooltip.classList.add("hidden");

    const geom = this.currentGeom;
    if (!geom || !geom.muns || geom.muns.length === 0) {
      this.munLegend.innerHTML = `<span class="muted small">Geometría municipal no disponible.</span>`;
      this._renderMunDetail(munById, partyCodes, districts);
      return;
    }

    svg.setAttribute("viewBox", `0 0 ${geom.w} ${geom.h}`);

    const winnerCounts = new Map();
    let uncountedCount = 0;
    let selectedPathEl = null;

    for (const gm of geom.muns) {
      const mid = gm.m;
      const row = munById.get(mid);
      // row = [mun_id, name, censo, escr_pct, obs_vec_or_null, pred_vec]
      const obsVec = row ? row[4] : null;
      const predVec = row ? row[5] : null;
      const useReal = this.munMapMode === "real";
      const activeVec = useReal ? obsVec : predVec;
      const win = this._winnerOf(partyCodes, activeVec);

      let fill = "#eef2f6";
      let isUncounted = true;
      if (win) {
        fill = partyStyle(win.code, meta, is2023).color;
        isUncounted = false;
        winnerCounts.set(win.code, (winnerCounts.get(win.code) || 0) + 1);
      } else {
        uncountedCount += 1;
      }

      const isSelected = mid === this.selectedMunId;
      const path = svgEl("path", {
        d: gm.d,
        fill,
        class: `mun-poly${isUncounted ? " uncounted" : ""}${isSelected ? " selected" : ""}`,
        "data-mun": mid,
      });

      if (row) {
        path.addEventListener("mouseenter", (evt) => this._showMunTooltip(evt, row, partyCodes));
        path.addEventListener("mousemove", (evt) => this._moveMunTooltip(evt));
        path.addEventListener("mouseleave", () => this.munTooltip.classList.add("hidden"));
        path.addEventListener("click", () => {
          this.selectedMunId = mid;
          this.selectedDistrictSlug = null;
          this._renderMunicipalMap();
        });
      }

      if (isSelected) {
        selectedPathEl = path;
      } else {
        svg.appendChild(path);
      }
    }

    // Dibujamos el municipio seleccionado al final para que su borde oscuro destaque entero encima
    if (selectedPathEl) svg.appendChild(selectedPathEl);

    // Legend: número de municipios liderados por cada partido
    const legItems = Array.from(winnerCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([code, cnt]) => {
        const st = partyStyle(code, meta, is2023);
        return `<span class="pm-mun-legend-item"><span class="swatch" style="background:${st.color}"></span><span>${escapeHtml(st.short)}</span><strong class="tnum">${cnt}</strong></span>`;
      });
    if (uncountedCount > 0) {
      legItems.push(
        `<span class="pm-mun-legend-item"><span class="swatch" style="background:#eef2f6;border:1px solid #cbd5e1"></span><span class="muted">Sin escrutar</span><strong class="tnum muted">${uncountedCount}</strong></span>`
      );
    }
    this.munLegend.innerHTML = legItems.join("");

    this._renderMunDetail(munById, partyCodes, districts);
  }

  _showMunTooltip(evt, row, partyCodes) {
    const { meta, is2023 } = this.context;
    const [, name, censo, escrPct, obsVec, predVec] = row;
    const useReal = this.munMapMode === "real";
    const vec = useReal ? obsVec : predVec;
    const tot = (vec || []).reduce((a, b) => a + Number(b || 0), 0);

    let bodyHtml = "";
    if (!vec || tot <= 0) {
      bodyHtml = `<div class="tt-muted">Aún sin escrutar · Censo ${fmtInt(censo)}</div>`;
    } else {
      const top = partyCodes
        .map((c, i) => ({ c, v: Number(vec[i] || 0) }))
        .filter((x) => !NON_COMPETING_CODES.has(x.c) && x.v > 0)
        .sort((a, b) => b.v - a.v)
        .slice(0, 3);
      bodyHtml = top
        .map((x) => {
          const st = partyStyle(x.c, meta, is2023);
          return `
            <div class="tt-row">
              <span><span class="swatch" style="background:${st.color};margin-right:5px;width:8px;height:8px"></span>${escapeHtml(st.short)}</span>
              <span class="tnum"><strong>${fmtPct((100 * x.v) / tot, 1)}</strong> <span class="tt-muted">(${fmtInt(x.v)})</span></span>
            </div>
          `;
        })
        .join("");
    }

    this.munTooltip.innerHTML = `
      <div class="tt-head">
        <span class="tt-title">${escapeHtml(name)}</span>
        <span class="tnum" style="color:#93c5fd">${fmtPct(escrPct, 0)} escr.</span>
      </div>
      ${bodyHtml}
      <div class="tt-hint">Pulsa para ver el desglose completo</div>
    `;
    this.munTooltip.classList.remove("hidden");
    this._moveMunTooltip(evt);
  }

  _moveMunTooltip(evt) {
    const box = this.munMapSvg.parentElement;
    const rect = box.getBoundingClientRect();
    let left = evt.clientX - rect.left + 14;
    let top = evt.clientY - rect.top - 12;
    if (left + 230 > rect.width) left = Math.max(8, evt.clientX - rect.left - 240);
    if (top + 135 > rect.height) top = Math.max(8, rect.height - 145);
    this.munTooltip.style.left = `${left}px`;
    this.munTooltip.style.top = `${Math.max(6, top)}px`;
  }

  _renderMunDetail(munById, partyCodes, districts) {
    const { meta, is2023 } = this.context;
    const munRow = munById.get(this.selectedMunId) || Array.from(munById.values())[0];
    if (!munRow) {
      this.munDetail.innerHTML = `<div class="muted small">Pulsa cualquier municipio del mapa para ver sus votos.</div>`;
      return;
    }

    const cityDistricts = districts.filter((d) => d[0] === munRow[0]);
    const activeDist = this.selectedDistrictSlug
      ? cityDistricts.find((d) => d[1] === this.selectedDistrictSlug)
      : null;

    let title, censo, escrPct, obsVec, predVec, backBtnHtml = "";
    if (activeDist) {
      title = activeDist[2];
      censo = activeDist[3];
      escrPct = activeDist[4];
      obsVec = activeDist[5];
      predVec = activeDist[6];
      backBtnHtml = `<button type="button" class="pm-md-back" id="pmBackToCityBtn">← Volver a ${escapeHtml(munRow[1])}</button>`;
    } else {
      title = munRow[1];
      censo = munRow[2];
      escrPct = munRow[3];
      obsVec = munRow[4];
      predVec = munRow[5];
    }

    const hasObs = Array.isArray(obsVec) && obsVec.reduce((a, b) => a + Number(b || 0), 0) > 0;
    const showReal = this.munMapMode === "real" && hasObs;
    const displayVec = showReal ? obsVec : predVec;
    const totVotes = (displayVec || []).reduce((a, b) => a + Number(b || 0), 0);

    let noteHtml = "";
    if (this.munMapMode === "real" && !hasObs) {
      noteHtml = `<div class="pm-md-note">Sin escrutar todavía (0%). Mostrando reparto estimado por el modelo.</div>`;
    } else if (this.munMapMode === "pred") {
      noteHtml = `<div class="pm-md-note" style="background:var(--accent-soft);color:var(--accent)">Mostrando predicción completa del modelo${hasObs ? ` (${fmtPct(escrPct, 1)} ya escrutado)` : ""}.</div>`;
    }

    const rows = partyCodes
      .map((code, i) => ({
        code,
        votes: Number(displayVec?.[i] || 0),
        isMinor: NON_COMPETING_CODES.has(code),
      }))
      .filter((r) => r.votes > 0 || !r.isMinor)
      .sort((a, b) => {
        if (a.isMinor !== b.isMinor) return a.isMinor ? 1 : -1;
        return b.votes - a.votes;
      });

    const maxPct = Math.max(...rows.map((r) => (totVotes > 0 ? (100 * r.votes) / totVotes : 0)), 1);

    const listHtml = rows
      .map((r) => {
        const st = partyStyle(r.code, meta, is2023);
        const pct = totVotes > 0 ? (100 * r.votes) / totVotes : 0;
        const barW = Math.max(pct > 0 ? 2 : 0, (pct / maxPct) * 100).toFixed(1);
        return `
          <div class="pm-md-row${r.isMinor ? " is-minor" : ""}">
            <span class="party-cell" style="font-size:12px">
              <span class="swatch" style="background:${st.color};width:9px;height:9px"></span>
              <span>${escapeHtml(st.short)}</span>
            </span>
            <div class="pm-md-bar-bg">
              <div class="pm-md-bar-fill" style="width:${barW}%;background:${st.color}"></div>
            </div>
            <span class="num tnum muted">${fmtInt(r.votes)}</span>
            <span class="num tnum" style="font-weight:700">${fmtPct(pct, 1)}</span>
          </div>
        `;
      })
      .join("");

    let districtsHtml = "";
    if (cityDistricts.length > 0) {
      const chips = cityDistricts
        .map((d) => {
          const dVec = this.munMapMode === "real" ? d[5] : d[6];
          const w = this._winnerOf(partyCodes, dVec);
          const col = w ? partyStyle(w.code, meta, is2023).color : "#cbd5e1";
          const active = activeDist && activeDist[1] === d[1];
          return `
            <button type="button" class="pm-dist-chip${active ? " active" : ""}" data-dslug="${escapeHtml(d[1])}">
              <span class="swatch" style="background:${col}"></span>
              <span>${escapeHtml(d[2])}</span>
            </button>
          `;
        })
        .join("");
      districtsHtml = `
        <div class="pm-md-districts">
          <div class="sub-label" style="margin-bottom:6px">Distritos urbanos de ${escapeHtml(munRow[1])} (${cityDistricts.length})</div>
          <div class="pm-md-dist-grid">${chips}</div>
        </div>
      `;
    }

    const modeTag = showReal ? "votos actuales" : "votos estimados";
    this.munDetail.innerHTML = `
      ${backBtnHtml}
      <div class="pm-md-top">
        <div>
          <h3 class="pm-md-title">${escapeHtml(title)}</h3>
          <div class="pm-md-meta tnum">Censo ${fmtInt(censo)} · ${fmtInt(totVotes)} ${modeTag}</div>
        </div>
        <span class="pm-md-badge tnum${escrPct >= 95 ? " counted" : ""}">${fmtPct(escrPct, 1)} escr.</span>
      </div>
      ${noteHtml}
      <div class="pm-md-list">${listHtml}</div>
      ${districtsHtml}
    `;

    const backBtn = document.getElementById("pmBackToCityBtn");
    if (backBtn) {
      backBtn.addEventListener("click", () => {
        this.selectedDistrictSlug = null;
        this._renderMunDetail(munById, partyCodes, districts);
      });
    }
    this.munDetail.querySelectorAll(".pm-dist-chip").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.selectedDistrictSlug = btn.dataset.dslug;
        this._renderMunDetail(munById, partyCodes, districts);
      });
    });
  }
}
