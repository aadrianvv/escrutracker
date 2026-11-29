/**
 * Hemiciclo interactivo SVG de 350 diputados + Pactómetro Monte Carlo (estilo claro editorial).
 */
import { escapeHtml, fmtPct, hemicycleOrder, partyStyle, queryPactometro } from "./api.js?v=25";

const SVG_NS = "http://www.w3.org/2000/svg";
// 10 filas concéntricas Congreso (suma = 350 exactos) y 7 filas concéntricas Senado (suma = 209 exactos)
const ROW_COUNTS_350 = [22, 25, 28, 31, 34, 36, 39, 42, 45, 48];
const ROW_COUNTS_209 = [20, 23, 26, 30, 33, 37, 40];

function svgEl(tag, attrs = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

function buildHemiPoints(rowCounts) {
  const pts = [];
  const rMin = 98;
  const rMax = 224;
  rowCounts.forEach((nRow, rIdx) => {
    const r = rMin + ((rMax - rMin) * rIdx) / (rowCounts.length - 1);
    for (let i = 0; i < nRow; i++) {
      const t = i / (nRow - 1);
      const angle = Math.PI * (0.98 - 0.96 * t);
      pts.push({
        angle,
        r,
        x: r * Math.cos(angle),
        y: 238 - r * Math.sin(angle),
      });
    }
  });
  pts.sort((a, b) => b.angle - a.angle || a.r - b.r);
  return pts;
}

const HEMI_POINTS_350 = buildHemiPoints(ROW_COUNTS_350);
const HEMI_POINTS_209 = buildHemiPoints(ROW_COUNTS_209);

export function renderHemicycle({ svg, tooltipEl, seatsDict, meta, is2023, subtitle, totalSeats = 350, majorityThreshold = 176 }) {
  if (!svg) return;
  svg.innerHTML = "";

  const isSenate = Number(totalSeats) === 209;
  const pts = isSenate ? HEMI_POINTS_209 : HEMI_POINTS_350;
  const dotR = isSenate ? 5.95 : 4.85;
  const targetSeats = Number(totalSeats) || 350;
  const majVal = Number(majorityThreshold) || (isSenate ? 105 : 176);

  const order = hemicycleOrder(meta, is2023);
  const allKeys = Object.keys(seatsDict || {}).filter((k) => (seatsDict[k] || 0) > 0);
  const ordered = [
    ...order.filter((k) => allKeys.includes(k)),
    ...allKeys.filter((k) => !order.includes(k)).sort(),
  ];

  const seatsFlat = [];
  for (const k of ordered) {
    const n = Number(seatsDict[k] || 0);
    for (let i = 0; i < n; i++) seatsFlat.push(k);
  }
  const hasSeats = seatsFlat.length === targetSeats;

  // Crisp majority divider line
  svg.appendChild(svgEl("line", {
    x1: 0, y1: 238 - 94, x2: 0, y2: 238 - 236,
    stroke: "#111827", "stroke-width": 1.1, "stroke-dasharray": "3 3", opacity: 0.45,
  }));
  const majLbl = svgEl("text", {
    x: 0, y: -2, "text-anchor": "middle", fill: "#374151",
    "font-size": 10, "font-weight": 700,
  });
  majLbl.textContent = String(majVal);
  svg.appendChild(majLbl);

  pts.forEach((pt, idx) => {
    const party = hasSeats ? seatsFlat[idx] : null;
    const st = party ? partyStyle(party, meta, is2023) : { color: "#f3f4f6", short: "Pendiente" };
    const circle = svgEl("circle", {
      cx: pt.x.toFixed(1),
      cy: pt.y.toFixed(1),
      r: dotR,
      fill: st.color,
      stroke: party ? "none" : "#d1d5db",
      "stroke-width": party ? 0 : 0.9,
      style: "cursor:pointer;",
    });
    if (party && tooltipEl) {
      circle.addEventListener("mouseenter", (evt) => {
        const count = seatsDict[party] || 0;
        tooltipEl.innerHTML = `
          <div style="display:flex;align-items:center;gap:7px">
            <span class="swatch" style="background:${st.color}"></span>
            <strong>${escapeHtml(st.short)}</strong>
            <span class="tnum" style="margin-left:auto">${count} ${isSenate ? "senadores" : "escaños"}</span>
          </div>
        `;
        tooltipEl.classList.remove("hidden");
        const rect = svg.parentElement.getBoundingClientRect();
        tooltipEl.style.left = `${Math.min(rect.width - 170, Math.max(8, evt.clientX - rect.left + 10))}px`;
        tooltipEl.style.top = `${Math.max(4, evt.clientY - rect.top - 36)}px`;
      });
      circle.addEventListener("mouseleave", () => tooltipEl.classList.add("hidden"));
    }
    svg.appendChild(circle);
  });

  const big = svgEl("text", {
    x: 0, y: 204, "text-anchor": "middle", fill: "#111827",
    "font-size": 36, "font-weight": 700, "font-family": "Newsreader, Georgia, serif",
  });
  big.textContent = hasSeats ? String(targetSeats) : "0";
  svg.appendChild(big);

  const sub = svgEl("text", {
    x: 0, y: 224, "text-anchor": "middle", fill: "#6b7280",
    "font-size": 11.5, "font-weight": 500,
  });
  sub.textContent = subtitle || (hasSeats
    ? (isSenate ? `senadores electos · mayoría ${majVal}` : `diputados · mayoría ${majVal}`)
    : "sin datos aún");
  svg.appendChild(sub);
}

export function renderPactometroHistogram(svg, hist, threshold = 176) {
  if (!svg) return;
  svg.innerHTML = "";
  if (!hist || hist.length === 0) return;

  const W = 880;
  const H = 128;
  const padL = 22;
  const padR = 22;
  const padT = 18;
  const padB = 22;

  // Determine uniform bin step from backend/client metadata or minimum adjacent spacing
  const step = Number(hist[0]?.step) || (() => {
    if (hist.length < 2) return 1;
    let minDiff = Infinity;
    for (let i = 1; i < hist.length; i++) {
      const d = Math.abs(Number(hist[i].seat) - Number(hist[i - 1].seat));
      if (d > 0 && d < minDiff) minDiff = d;
    }
    return Number.isFinite(minDiff) ? minDiff : 1;
  })();

  const loVals = hist.map((d) => (d.seat_lo !== undefined ? Number(d.seat_lo) : Number(d.seat) - 0.5 * step));
  const hiVals = hist.map((d) => (d.seat_hi !== undefined ? Number(d.seat_hi) + 1 : Number(d.seat) + 0.5 * step));
  const minS = Math.min(...loVals, threshold - Math.max(4, step * 2));
  const maxS = Math.max(...hiVals, threshold + Math.max(4, step * 2));
  const span = Math.max(maxS - minS, 8);
  const maxP = Math.max(...hist.map((d) => Number(d.prob || 0)), 0.04);

  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const xOf = (s) => padL + ((s - minS) / span) * plotW;

  // Uniform pixel width matching exact data bin width minus a crisp gap
  const rawBinPx = (step / span) * plotW;
  const gap = rawBinPx > 7 ? 2.4 : rawBinPx > 4 ? 1.4 : 0.7;
  const barW = Math.max(3.0, Math.min(28, rawBinPx - gap));

  svg.appendChild(svgEl("line", {
    x1: padL, y1: H - padB, x2: W - padR, y2: H - padB,
    stroke: "#d1d5db", "stroke-width": 1,
  }));

  for (const d of hist) {
    const binLo = d.seat_lo !== undefined ? Number(d.seat_lo) : Number(d.seat) - 0.5 * step;
    const binHi = d.seat_hi !== undefined ? Number(d.seat_hi) : Math.round(Number(d.seat) + 0.5 * step - 1);
    const binMid = binLo + 0.5 * step;
    const x = xOf(binMid) - barW / 2;
    const bh = (Number(d.prob || 0) / maxP) * plotH;
    const isMaj = binHi >= threshold && binLo >= threshold;
    const isSplit = binLo < threshold && binHi >= threshold;
    const rect = svgEl("rect", {
      x: x.toFixed(1),
      y: (H - padB - bh).toFixed(1),
      width: barW.toFixed(1),
      height: Math.max(1.5, bh).toFixed(1),
      rx: 2,
      fill: isMaj ? "#187DC4" : isSplit ? "#60a5fa" : "#cbd5e1",
    });
    const title = svgEl("title");
    const rangeTxt = binLo === binHi ? `${binLo} escaños` : `${binLo}–${binHi} escaños`;
    title.textContent = `${rangeTxt}: ${fmtPct(Number(d.prob || 0) * 100, 1)}`;
    rect.appendChild(title);
    svg.appendChild(rect);
  }

  const x176 = xOf(threshold);
  svg.appendChild(svgEl("line", {
    x1: x176, y1: padT - 3, x2: x176, y2: H - padB,
    stroke: "#111827", "stroke-width": 1.5, "stroke-dasharray": "3 2",
  }));
  const lbl176 = svgEl("text", {
    x: x176, y: 12, "text-anchor": "middle", fill: "#111827",
    "font-size": 11, "font-weight": 700,
  });
  lbl176.textContent = String(threshold);
  svg.appendChild(lbl176);

  const labelLo = Math.round(Math.min(...loVals));
  const labelHi = Math.round(Math.max(...hiVals) - 1);
  for (const [val, xPos, anchor] of [
    [labelLo, xOf(labelLo), "start"],
    [labelHi, xOf(labelHi + 1), "end"],
  ]) {
    const t = svgEl("text", {
      x: Math.max(padL, Math.min(W - padR, xPos)), y: H - 5, "text-anchor": anchor, fill: "#9ca3af",
      "font-size": 11,
    });
    t.textContent = String(val);
    svg.appendChild(t);
  }
}

export class PactometroController {
  constructor({ clearBtn, pillsEl, sumEl, probEl, barEl, metaEl, histSvg, majoritiesEl }) {
    this.clearBtn = clearBtn;
    this.pillsEl = pillsEl;
    this.sumEl = sumEl;
    this.probEl = probEl;
    this.barEl = barEl;
    this.metaEl = metaEl;
    this.histSvg = histSvg;
    this.majoritiesEl = majoritiesEl;
    this.selected = new Set();
    this.mode = "live";
    this.wave = "latest";
    this.is2023 = false;
    this.meta = null;
    this.latestSummary = null;

    this.threshold = 176;
    this.totalSeats = 350;

    if (this.clearBtn) {
      this.clearBtn.addEventListener("click", () => {
        this.selected = new Set();
        if (this.latestSummary) {
          this.renderPills(this.latestSummary);
          this.renderMajorities(this.latestSummary);
        }
        this.evaluate();
      });
    }
  }

  updateContext({ summary, meta, mode, wave, is2023 }) {
    const scheme = is2023 === true ? "2023" : is2023 === false ? "2026" : String(is2023 || "2026");
    const modeChanged = this.is2023 !== scheme || (this.latestSummary === null && this.selected.size === 0);
    this.mode = mode;
    this.wave = wave;
    this.is2023 = scheme;
    this.meta = meta;
    this.latestSummary = summary;
    this.totalSeats = Number(summary?.total_seats || meta?.total_seats || 350);
    this.threshold = Number(summary?.majority_threshold || meta?.majority_threshold || (this.totalSeats === 209 ? 105 : 176));

    const defaultParties = scheme === "senate_2026"
      ? ["P", "U", "SAU"]
      : scheme === "2023"
      ? ["PP", "VOX"]
      : scheme === "2019"
      ? ["PP", "NA+", "CS", "VOX"]
      : ["P", "U", "V"];

    if (modeChanged) this.selected = new Set(defaultParties);

    this.renderPills(summary);
    this.renderMajorities(summary);
    this.evaluate();
  }

  renderPills(summary) {
    const table = (summary.national?.table || []).filter(
      (r) => r.competing && (r.pred_seats_p90 > 0 || r.pred_seats_central > 0 || r.real_seats > 0)
    );
    this.pillsEl.innerHTML = table
      .map((r) => {
        const st = partyStyle(r.party, this.meta, this.is2023);
        const sel = this.selected.has(r.party);
        const style = sel ? `background:${st.color};` : "";
        return `
          <button class="party-toggle ${sel ? "selected" : ""}" data-party="${escapeHtml(r.party)}" style="${style}">
            <span class="swatch" style="background:${sel ? "#fff" : st.color}"></span>
            <span>${escapeHtml(st.short)}</span>
            <span class="tnum">${r.pred_seats_central}</span>
          </button>
        `;
      })
      .join("");

    this.pillsEl.querySelectorAll(".party-toggle").forEach((btn) => {
      btn.addEventListener("click", () => {
        const code = btn.dataset.party;
        if (this.selected.has(code)) this.selected.delete(code);
        else this.selected.add(code);
        this.renderPills(summary);
        this.renderMajorities(summary);
        this.evaluate();
      });
    });
  }

  renderMajorities(summary) {
    const list = summary.majorities || [];
    const sameSet = (arr) =>
      arr.length === this.selected.size && arr.every((c) => this.selected.has(c));

    this.majoritiesEl.innerHTML = list
      .map((m, idx) => {
        const parties = m.parties || [];
        const isSel = sameSet(parties);
        const showGroupTag = parties.length > 4;
        const shortGroup = (m.label || "").replace(/\s*\(.*?\)/g, "").trim();
        const groupTag = showGroupTag && shortGroup
          ? `<span class="maj-group-name">${escapeHtml(shortGroup)}</span>`
          : "";
        const chips = parties.map((code) => {
          const st = partyStyle(code, this.meta, this.is2023);
          return `<span class="bloc-party-chip"><span class="swatch" style="background:${st.color}"></span><span>${escapeHtml(st.short)}</span></span>`;
        }).join("");
        return `
          <div class="maj-row ${isSel ? "is-selected" : ""}" data-maj-idx="${idx}">
            <div class="maj-parties-wrap">${groupTag}${chips}</div>
            <span class="maj-nums tnum">
              <strong>${m.central}</strong>
              <span class="range-muted">${m.p10}–${m.p90}</span>
              <span style="font-weight:700;color:var(--accent)">${Math.round(Number(m.prob_176 ?? m.prob_majority ?? 0) * 100)}%</span>
            </span>
          </div>
        `;
      })
      .join("");
    this.majoritiesEl.querySelectorAll(".maj-row").forEach((row) => {
      row.addEventListener("click", () => {
        const m = list[Number(row.dataset.majIdx)];
        this.selected = new Set(m.parties);
        this.renderPills(summary);
        this.renderMajorities(summary);
        this.evaluate();
      });
    });
  }

  async evaluate() {
    const parties = Array.from(this.selected);
    const thr = this.threshold || 176;
    const tot = this.totalSeats || 350;
    if (this.clearBtn) this.clearBtn.disabled = parties.length === 0;
    try {
      const res = await queryPactometro(parties, this.mode, this.wave, thr);
      this.sumEl.innerHTML = `${res.central} <span class="muted">/ ${thr}</span>`;
      const probPct = res.prob_threshold * 100;
      this.probEl.textContent = fmtPct(probPct, 1);
      this.probEl.style.color = probPct >= 65 ? "#187DC4" : probPct >= 30 ? "#b45309" : "#6b7280";
      this.barEl.style.width = `${Math.min(100, (res.central / tot) * 100).toFixed(1)}%`;
      const meanVal = res.mean ?? res.expected ?? res.central;
      this.metaEl.textContent = parties.length
        ? `P10–P90: ${res.p10}–${res.p90} · media: ${meanVal} · actual: ${res.real}`
        : "Selecciona partidos arriba o elige un bloque habitual abajo";
      this.histSvg.classList.toggle("hidden", parties.length === 0);
      if (parties.length > 0) {
        // Normalizar `seats` vs `seat` entre backend Senado y backend Congreso
        const normHist = (res.histogram || []).map((d) => ({
          ...d,
          seat: d.seat !== undefined ? d.seat : d.seats,
          seat_lo: d.seat_lo !== undefined ? d.seat_lo : (d.seats !== undefined ? d.seats : d.seat),
          seat_hi: d.seat_hi !== undefined ? d.seat_hi : (d.seats !== undefined ? d.seats : d.seat),
        }));
        renderPactometroHistogram(this.histSvg, normHist, thr);
      } else {
        this.histSvg.innerHTML = "";
      }
    } catch (err) {
      this.metaEl.textContent = `Error: ${err.message}`;
    }
  }
}
