/**
 * Cartograma SVG interactivo de los 350 escaños del Congreso en cuadraditos.
 * Estilo editorial limpio sobre papel blanco (inspirado en atlas_29n), con cuadrados
 * divididos en diagonal para los escaños en lucha y clic directo en cada provincia.
 */
import { escapeHtml, fmtHalfSeats, fmtInt, fmtPct, partyOrder, partyStyle } from "./api.js?v=25";

const SVG_NS = "http://www.w3.org/2000/svg";

function svgEl(tag, attrs = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

/**
 * Crea una llama vectorial editorial original (silueta orgánica asimétrica con degradado
 * ámbar-naranja-carmín y opacidad 0.80) detrás de un cuadradito `(tx, ty, cell)` para las
 * 3 luchas más cercanas de España.
 */
function ensureFlameDefs(svg) {
  if (svg.querySelector("#hotFlameGrad")) return;
  const defs = svgEl("defs");

  // Degradado vertical de color y opacidad: 0.75 en la punta superior -> 0.90 en la base inferior
  const grad = svgEl("linearGradient", {
    id: "hotFlameGrad",
    x1: "50%",
    y1: "0%",
    x2: "50%",
    y2: "100%",
  });
  grad.appendChild(svgEl("stop", { offset: "0%", "stop-color": "#fbbf24", "stop-opacity": "0.75" }));
  grad.appendChild(svgEl("stop", { offset: "48%", "stop-color": "#f97316", "stop-opacity": "0.83" }));
  grad.appendChild(svgEl("stop", { offset: "100%", "stop-color": "#dc2626", "stop-opacity": "0.9" }));
  defs.appendChild(grad);

  const innerGrad = svgEl("linearGradient", {
    id: "hotFlameInnerGrad",
    x1: "50%",
    y1: "0%",
    x2: "50%",
    y2: "100%",
  });
  innerGrad.appendChild(svgEl("stop", { offset: "0%", "stop-color": "#fef08a", "stop-opacity": "0.75" }));
  innerGrad.appendChild(svgEl("stop", { offset: "100%", "stop-color": "#fde047", "stop-opacity": "0.9" }));
  defs.appendChild(innerGrad);

  svg.appendChild(defs);
}

function createFlameGroup(tx, ty, cell) {
  const cx = tx + cell * 0.5;
  const cy = ty + cell * 0.5;
  const scale = 1.24;
  const ox = cx - 16.0 * scale;
  const oy = cy - 29.0 * scale;

  const fg = svgEl("g", {
    class: "hot-duel-flame",
    transform: `translate(${ox.toFixed(2)}, ${oy.toFixed(2)}) scale(${scale})`,
    "pointer-events": "none",
  });

  // Llama principal orgánica con punta alargada y lengua secundaria lateral
  fg.appendChild(svgEl("path", {
    d: "M 15.6 4.4 C 14.0 9.4 17.6 12.6 16.0 16.6 C 13.6 14.4 11.2 13.8 10.4 15.8 C 7.0 19.6 4.0 23.6 4.0 28.4 C 4.0 34.4 9.4 38.8 16.0 38.8 C 22.8 38.8 28.0 34.2 28.0 27.6 C 28.0 22.8 25.6 19.0 23.4 16.4 C 24.0 19.0 23.0 20.9 21.7 21.1 C 22.6 15.4 20.6 8.8 15.6 4.4 Z",
    fill: "url(#hotFlameGrad)",
  }));

  // Lengua interior dorada cálida (también con gradiente de opacidad 0.75 -> 1)
  fg.appendChild(svgEl("path", {
    d: "M 16.0 13.4 C 19.0 17.4 22.0 21.6 22.0 27.6 C 22.0 32.0 19.4 35.0 16.0 35.0 C 12.6 35.0 10.0 32.0 10.0 27.6 C 10.0 22.0 13.2 17.6 16.0 13.4 Z",
    fill: "url(#hotFlameInnerGrad)",
  }));

  return fg;
}

/**
 * Construye los cuadraditos de una circunscripción ordenando SIEMPRE los partidos
 * de mayor a menor en escaños y votos dentro de esa provincia (`voteScores`),
 * usando `orderList` solo como desempate final.
 *  - En modo `en_lucha`: el cuadradito dividido aparece inmediatamente después de los escaños
 *    sólidos del partido líder, sin alterar el orden del resto de partidos.
 *  - En modo `diff` (Pred. vs Actual): muestra el reparto predicho y marca `changed: true` en
 *    los escaños exactos que cada partido gana en la predicción respecto al escrutinio actual.
 */
function buildDistrictTiles(counts, duelPair, totalSeats, orderList, actualCounts = null, voteScores = null) {
  const keys = Object.keys(counts || {}).filter((k) => (counts[k] || 0) > 0);
  if (keys.length === 0) {
    return Array.from({ length: totalSeats }, () => ({ first: "?", second: null, changed: false }));
  }

  const orderRank = (k) => {
    const idx = orderList.indexOf(k);
    return idx >= 0 ? idx : 999;
  };
  const ordered = [...keys].sort((a, b) => {
    const sa = Number(counts[a] || 0);
    const sb = Number(counts[b] || 0);
    if (sb !== sa) return sb - sa;
    const va = Number(voteScores?.[a] ?? 0);
    const vb = Number(voteScores?.[b] ?? 0);
    if (Math.abs(vb - va) > 1e-6) return vb - va;
    return orderRank(a) - orderRank(b) || a.localeCompare(b);
  });

  const solid = { ...counts };
  let pairFirst = null;
  let pairSecond = null;
  if (duelPair && solid[duelPair[0]] > 0) {
    pairFirst = duelPair[0];
    pairSecond = duelPair[1];
    solid[pairFirst] -= 1;
  }

  const tiles = [];
  for (const party of ordered) {
    const nSolid = Math.max(0, solid[party] || 0);
    const nActual = actualCounts ? Math.max(0, actualCounts[party] || 0) : nSolid;
    const nUnchanged = actualCounts ? Math.min(nSolid, nActual) : nSolid;
    for (let i = 0; i < nSolid; i++) {
      tiles.push({
        first: party,
        second: null,
        changed: actualCounts !== null && i >= nUnchanged,
      });
    }
    if (pairFirst && party === pairFirst) {
      tiles.push({ first: pairFirst, second: pairSecond, changed: false });
    }
  }
  return tiles;
}

function tileCoords(tiles, cols) {
  return tiles.map((_, i) => {
    const row = Math.floor(i / cols);
    const col = i % cols;
    return [col, -row];
  });
}

function sameAllocation(a, b) {
  const keys = new Set([...Object.keys(a || {}), ...Object.keys(b || {})]);
  for (const k of keys) {
    if ((a?.[k] || 0) !== (b?.[k] || 0)) return false;
  }
  return true;
}

export function renderCartogram({
  svg,
  tooltipEl,
  keyBarEl,
  legendEl,
  summary,
  meta,
  mapMode,
  is2023,
  onSelectProvince,
}) {
  if (!svg || !summary || !meta) return;
  svg.innerHTML = "";
  ensureFlameDefs(svg);

  const layout = meta.parties.cartogram_layout;
  const orderList = partyOrder(meta, is2023);
  const provById = {};
  for (const p of summary.provinces_summary || []) provById[p.prov_id] = p;

  const SCALE_X = 29.8;
  const SCALE_Y = 25.8;
  const OX = 16;
  const OY = 650;
  const CELL = 15.2;
  const GAP = 2.2;
  const STEP = CELL + GAP;

  const toSvgX = (x) => OX + x * SCALE_X;
  const toSvgY = (y) => OY - y * SCALE_Y;

  // Canarias crisp inset box (en Senado se ensancha automáticamente para las 7 islas)
  const canCfg = meta.parties.cartogram_canarias_box || { x: 0.16, y: 3.84, w: 7.45, h: 3.45 };
  const canX = toSvgX(canCfg.x);
  const canY = toSvgY(canCfg.y);
  const canW = canCfg.w * SCALE_X;
  const canH = canCfg.h * SCALE_Y;
  svg.appendChild(svgEl("rect", {
    x: canX,
    y: canY,
    width: canW,
    height: canH,
    rx: 8,
    fill: "#f7f8fa",
    stroke: "#dce2ec",
    "stroke-width": 1.1,
  }));
  const canLbl = svgEl("text", {
    x: canX + 11,
    y: canY + 15,
    fill: "#8b95a5",
    "font-size": 9.5,
    "font-weight": 700,
    "letter-spacing": "0.08em",
  });
  canLbl.textContent = "CANARIAS";
  svg.appendChild(canLbl);

  // Recuadro limpio opcional para las 4 islas de Baleares (en modo Senado)
  if (meta.parties.cartogram_baleares_box) {
    const bCfg = meta.parties.cartogram_baleares_box;
    const bX = toSvgX(bCfg.x);
    const bY = toSvgY(bCfg.y);
    const bW = bCfg.w * SCALE_X;
    const bH = bCfg.h * SCALE_Y;
    svg.appendChild(svgEl("rect", {
      x: bX,
      y: bY,
      width: bW,
      height: bH,
      rx: 8,
      fill: "#f7f8fa",
      stroke: "#dce2ec",
      "stroke-width": 1.1,
    }));
    const bLbl = svgEl("text", {
      x: bX + 10,
      y: bY + 14,
      fill: "#8b95a5",
      "font-size": 9.2,
      "font-weight": 700,
      "letter-spacing": "0.08em",
    });
    bLbl.textContent = "BALEARES";
    svg.appendChild(bLbl);
  }

  const halfTotals = {};
  let contestedShown = 0;
  let diffProvs = 0;
  let diffSeatsTotal = 0;

  // Criterio de llama (en modo En lucha): umbral dinámico lineal desde 45% (al 0% escrutado)
  // hasta 30% (al 100% escrutado), para resaltar los duelos que siguen vivos conforme avanza la noche.
  const natEscrFrac = Math.min(1, Math.max(0, Number(summary.escrutado_pct || 0) / 100));
  const hotThreshold = 0.45 - 0.15 * natEscrFrac;
  const hotThreshPct = Math.round(hotThreshold * 100);
  const hotProvIds = new Set();
  if (mapMode === "en_lucha") {
    for (const p of summary.provinces_summary || []) {
      if (!p.map_duel) continue;
      const pAlt = Number(p.map_duel.conditional_alt ?? 0);
      if (pAlt >= hotThreshold) {
        hotProvIds.add(p.prov_id);
      }
    }
  }

  for (const [pidStr, loc] of Object.entries(layout)) {
    const pid = Number(pidStr);
    const p = provById[pid];
    if (!p) continue;

    const isActual = mapMode === "real";
    const isDiff = mapMode === "diff";
    const isHotProv = hotProvIds.has(pid);
    // En `Pred. vs Actual` mostramos SIEMPRE el reparto predicho destacando en negro los escaños que cambian
    const counts = isActual ? p.real_seats : p.pred_seats;
    const voteScores = isActual
      ? (p.real_pct || p.pred_pct || p.pred_expected || null)
      : (p.pred_pct || p.pred_expected || null);
    const duelObj = mapMode === "en_lucha" ? (p.map_duel || null) : null;
    const duelPair = duelObj ? [duelObj.sale, duelObj.entra] : null;
    if (duelPair) contestedShown++;

    const hasReal = Object.values(p.real_seats || {}).reduce((a, b) => a + b, 0) > 0;
    const differsFromReal = hasReal && !sameAllocation(p.pred_seats, p.real_seats);
    if (differsFromReal) diffProvs++;

    const tiles = buildDistrictTiles(counts, duelPair, p.seats, orderList, isDiff && hasReal ? p.real_seats : null, voteScores);
    const coords = tileCoords(tiles, loc.cols);
    if (isDiff && hasReal) {
      diffSeatsTotal += tiles.filter((t) => t.changed).length;
    }

    for (const t of tiles) {
      if (t.first === "?") continue;
      halfTotals[t.first] = (halfTotals[t.first] || 0) + 1;
      const second = t.second || t.first;
      halfTotals[second] = (halfTotals[second] || 0) + 1;
    }

    const gx = toSvgX(loc.x);
    const gy = toSvgY(loc.y);
    const nRows = Math.ceil(tiles.length / loc.cols);
    const blockW = loc.cols * STEP - GAP;
    const blockH = nRows * STEP - GAP;

    const g = svgEl("g", { class: "prov-group", "data-prov": pid });

    const hitBg = svgEl("rect", {
      class: "prov-hit-bg",
      x: gx - 6,
      y: gy - 19,
      width: Math.max(blockW + 14, loc.label.length * 6.8 + 14),
      height: blockH + 25,
      rx: 6,
    });
    g.appendChild(hitBg);

    const lbl = svgEl("text", { class: "prov-label", x: gx, y: gy - 6 });
    lbl.textContent = loc.label;
    const anyRealNational = (summary.real_valid_votes || 0) > 0;
    if (isDiff && anyRealNational && (!hasReal || !differsFromReal)) {
      lbl.setAttribute("opacity", "0.6");
    }
    if (isHotProv) {
      lbl.setAttribute("paint-order", "stroke");
      lbl.setAttribute("stroke", "#ffffff");
      lbl.setAttribute("stroke-width", "3.2");
      lbl.setAttribute("stroke-linejoin", "round");
    }
    if ((isActual || isDiff) && p.escrutado_pct < 99.5) {
      const sp = svgEl("tspan", { class: "prov-sub-badge", dx: "4" });
      sp.textContent = `${Math.round(p.escrutado_pct)}%`;
      lbl.appendChild(sp);
    }

    const changedOverlays = [];
    let hotTileOverlay = null;
    tiles.forEach((tile, i) => {
      const [c, r] = coords[i];
      const tx = gx + c * STEP;
      const ty = gy - r * STEP;

      if (tile.first === "?") {
        g.appendChild(svgEl("rect", {
          x: tx,
          y: ty,
          width: CELL,
          height: CELL,
          rx: 1.8,
          fill: "#f8fafc",
          stroke: "#cbd5e1",
          "stroke-width": 1,
          "stroke-dasharray": "2.5 2",
        }));
        return;
      }

      const c1 = partyStyle(tile.first, meta, is2023).color;
      if (!tile.second) {
        if (isDiff && hasReal && tile.changed) {
          changedOverlays.push({ tx, ty, c1 });
          return;
        }
        const rect = svgEl("rect", {
          x: tx,
          y: ty,
          width: CELL,
          height: CELL,
          rx: 1.8,
          fill: c1,
        });
        if (isDiff && anyRealNational) {
          // 3 niveles visuales en Pred. vs Actual:
          // 1.0 + borde negro = escaño que cambia | 0.7 = resto de escaños en provincia con cambio | 0.25 = provincias sin cambio
          rect.setAttribute("opacity", differsFromReal ? "0.7" : "0.25");
        }
        g.appendChild(rect);
        return;
      }

      const c2 = partyStyle(tile.second, meta, is2023).color;
      if (isHotProv) {
        hotTileOverlay = { tx, ty, c1, c2 };
        return;
      }

      // Cuadradito dividido en diagonal: mitad superior-izquierda = líder (continúa sus sólidos),
      // mitad inferior-derecha = aspirante, con corte diagonal limpio y consistente en todas las provincias.
      const x0 = tx;
      const y0 = ty;
      const x1 = tx + CELL;
      const y1 = ty + CELL;

      g.appendChild(svgEl("polygon", {
        points: `${x0},${y1} ${x0},${y0} ${x1},${y0}`,
        fill: c1,
      }));
      g.appendChild(svgEl("polygon", {
        points: `${x0},${y1} ${x1},${y1} ${x1},${y0}`,
        fill: c2,
      }));
      g.appendChild(svgEl("line", {
        x1: x0,
        y1: y1,
        x2: x1,
        y2: y0,
        stroke: "#ffffff",
        "stroke-width": 1.6,
      }));
    });

    // Fueguito detrás del cuadrado en las 3 luchas más cercanas de España
    if (hotTileOverlay) {
      const { tx, ty, c1, c2 } = hotTileOverlay;
      g.appendChild(createFlameGroup(tx, ty, CELL));
      const x0 = tx;
      const y0 = ty;
      const x1 = tx + CELL;
      const y1 = ty + CELL;
      g.appendChild(svgEl("polygon", {
        points: `${x0},${y1} ${x0},${y0} ${x1},${y0}`,
        fill: c1,
      }));
      g.appendChild(svgEl("polygon", {
        points: `${x0},${y1} ${x1},${y1} ${x1},${y0}`,
        fill: c2,
      }));
      g.appendChild(svgEl("line", {
        x1: x0,
        y1: y1,
        x2: x1,
        y2: y0,
        stroke: "#ffffff",
        "stroke-width": 1.6,
      }));
      g.appendChild(svgEl("rect", {
        x: x0,
        y: y0,
        width: CELL,
        height: CELL,
        rx: 1.5,
        fill: "none",
        stroke: "#ffffff",
        "stroke-width": 1.25,
      }));
    }

    // Pintamos los escaños que cambian encima del resto con borde negro nítido
    for (const ov of changedOverlays) {
      g.appendChild(svgEl("rect", {
        x: ov.tx + 0.35,
        y: ov.ty + 0.35,
        width: CELL - 0.7,
        height: CELL - 0.7,
        rx: 1.8,
        fill: ov.c1,
        stroke: "#111827",
        "stroke-width": 2.2,
      }));
    }

    // Etiqueta provincial siempre encima (nítida aunque una llama asome cerca)
    g.appendChild(lbl);

    g.addEventListener("mouseenter", (evt) => showTooltip(evt, p, meta, is2023, tooltipEl, svg, isHotProv, hotThreshPct));
    g.addEventListener("mousemove", (evt) => moveTooltip(evt, tooltipEl, svg));
    g.addEventListener("mouseleave", () => tooltipEl.classList.add("hidden"));
    g.addEventListener("click", () => {
      tooltipEl.classList.add("hidden");
      onSelectProvince(pid);
    });

    svg.appendChild(g);
  }

  if (keyBarEl) {
    if (mapMode === "en_lucha") {
      keyBarEl.textContent = hotProvIds.size > 0
        ? `${contestedShown} plazas en disputa (½ cada color) · fuego si prob. ≥${hotThreshPct}% (${hotProvIds.size})`
        : `${contestedShown} plazas en disputa (½ cada color)`;
    } else if (mapMode === "pred") {
      keyBarEl.textContent = "Reparto central · pulsa una provincia";
    } else if (mapMode === "real") {
      keyBarEl.textContent = `Escrutinio actual (${fmtPct(summary.escrutado_pct, 1)})`;
    } else {
      keyBarEl.textContent = summary.real_valid_votes <= 0
        ? "Sin votos escrutados todavía para comparar"
        : diffSeatsTotal > 0
          ? `${diffSeatsTotal} escaños cambian vs actual (${diffProvs} prov., borde negro)`
          : "Sin diferencias frente al escrutinio actual";
    }
  }

  if (legendEl) {
    const shownKeys = [
      ...orderList.filter((k) => (halfTotals[k] || 0) > 0),
      ...Object.keys(halfTotals).filter((k) => !orderList.includes(k) && halfTotals[k] > 0).sort(),
    ];
    if (shownKeys.length === 0) {
      legendEl.innerHTML = `<span class="muted small">Sin votos escrutados todavía en este modo.</span>`;
    } else {
      legendEl.innerHTML = shownKeys.map((k) => {
        const st = partyStyle(k, meta, is2023);
        const val = halfTotals[k] / 2;
        return `
          <span class="legend-item">
            <span class="swatch" style="background:${st.color}"></span>
            <span>${escapeHtml(st.short)}</span>
            <span class="legend-count">${fmtHalfSeats(val)}</span>
          </span>
        `;
      }).join("");
    }
  }
}

function showTooltip(evt, p, meta, is2023, tooltipEl, svg, isHotProv = false, hotThreshPct = 45) {
  const predScores = p.pred_pct || p.pred_expected || {};
  const realScores = p.real_pct || {};
  const predEntries = Object.entries(p.pred_seats || {}).sort((a, b) => b[1] - a[1] || (predScores[b[0]] || 0) - (predScores[a[0]] || 0));
  const realEntries = Object.entries(p.real_seats || {}).sort((a, b) => b[1] - a[1] || (realScores[b[0]] || 0) - (realScores[a[0]] || 0));
  const fmtAlloc = (entries) =>
    entries.length === 0
      ? `<span class="tt-muted">Sin escrutar</span>`
      : entries.map(([k, v]) => {
          const st = partyStyle(k, meta, is2023);
          return `<span style="color:${st.color};font-weight:700">${escapeHtml(st.short)} ${v}</span>`;
        }).join(" · ");

  let duelHtml = "";
  if (p.top_duel) {
    const d = p.top_duel;
    const s1 = partyStyle(d.sale, meta, is2023);
    const s2 = partyStyle(d.entra, meta, is2023);
    const pAlt = Math.round(d.conditional_alt * 100);
    const pKeep = 100 - pAlt;
    const hotTag = isHotProv ? `<div style="color:#fb923c;font-weight:700;margin-bottom:2px">Lucha al límite (prob. ≥${hotThreshPct}%)</div>` : "";
    duelHtml = `
      <div class="tt-duel">
        ${hotTag}En disputa: <strong>${escapeHtml(s1.short)}</strong> ${pKeep}% · <strong>${escapeHtml(s2.short)}</strong> ${pAlt}%
      </div>
    `;
  }

  tooltipEl.innerHTML = `
    <div class="tt-head">
      <span class="tt-title">${escapeHtml(p.name)}</span>
      <span class="tnum" style="color:#93c5fd">${p.seats} esc. · ${fmtPct(p.escrutado_pct, 1)}</span>
    </div>
    <div class="tt-row"><span class="tt-muted">Predicción</span><span>${fmtAlloc(predEntries)}</span></div>
    <div class="tt-row"><span class="tt-muted">Actual</span><span>${fmtAlloc(realEntries)}</span></div>
    ${p.race_pred_margin ? `<div class="tt-row"><span class="tt-muted">Último escaño</span><span class="tnum">~${fmtInt(p.race_pred_margin)} votos</span></div>` : ""}
    ${duelHtml}
    <div class="tt-hint">Pulsa para abrir la carrera D'Hondt</div>
  `;
  tooltipEl.classList.remove("hidden");
  moveTooltip(evt, tooltipEl, svg);
}

function moveTooltip(evt, tooltipEl, svg) {
  const wrap = svg.parentElement;
  const rect = wrap.getBoundingClientRect();
  let left = evt.clientX - rect.left + 14;
  let top = evt.clientY - rect.top - 12;
  if (left + 265 > rect.width) left = Math.max(8, evt.clientX - rect.left - 275);
  if (top + 160 > rect.height) top = Math.max(8, rect.height - 175);
  tooltipEl.style.left = `${left}px`;
  tooltipEl.style.top = `${Math.max(6, top)}px`;
}
