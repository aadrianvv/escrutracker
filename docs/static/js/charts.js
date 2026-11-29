/**
 * Visualizaciones editoriales limpias:
 *  - Barra de mayoría PP + Vox (intervalo P10-P90 partido en 176, predicción central, escrutinio real y probabilidad)
 *  - Evolución durante la noche electoral con etiquetas directas al final de cada curva
 *  - Escaños más disputados y radiografía territorial de lo que falta por escrutar
 */
import { escapeHtml, fmtInt, fmtPct, partyStyle } from "./api.js?v=25";

const SVG_NS = "http://www.w3.org/2000/svg";

function svgEl(tag, attrs = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

export function renderMajorityBar({
  svg,
  eyebrowEl,
  centralEl,
  ciEl,
  probEl,
  bloc,
  hasReal,
  is2023,
}) {
  if (!svg || !bloc) return;
  svg.innerHTML = "";

  const scheme = is2023 === true ? "2023" : is2023 === false ? "2026" : String(is2023 || "2026");
  const isSenate = scheme === "senate_2026" || Number(bloc.threshold) === 105;
  const threshold = Number(bloc.threshold || (isSenate ? 105 : 176));
  const central = Number(bloc.central || 0);
  const p10 = Number(bloc.p10 ?? central);
  const p90 = Number(bloc.p90 ?? central);
  const real = Number(bloc.real || 0);
  const prob = Number(bloc.prob_176 ?? bloc.prob_majority ?? 0) * 100;

  if (eyebrowEl) {
    if (isSenate) {
      eyebrowEl.innerHTML = `Mayoría PP <span class="muted-soft">(incl. UPN–PP y Sa Unió)</span>`;
    } else if (scheme === "2019") {
      eyebrowEl.innerHTML = `Mayoría PP + Cs + Vox <span class="muted-soft">(incl. NA+)</span>`;
    } else if (scheme === "2023") {
      eyebrowEl.innerHTML = `Mayoría PP + Vox`;
    } else {
      eyebrowEl.innerHTML = `Mayoría PP + Vox <span class="muted-soft">(incl. UPN–PP)</span>`;
    }
  }
  if (centralEl) centralEl.textContent = `${central} ${isSenate ? "senadores" : "escaños"}`;
  if (ciEl) {
    const realNote = hasReal && real > 0 ? ` · ◇ actual: ${real}` : "";
    ciEl.textContent = `● intervalo 80%: ${p10}–${p90}${realNote}`;
  }
  if (probEl) {
    let txt;
    if (prob >= 99.5) txt = ">99%";
    else if (prob > 0 && prob < 0.5) txt = "<1%";
    else txt = `${Math.round(prob)}%`;
    probEl.textContent = txt;
    probEl.style.color = prob >= 65 ? "#187DC4" : prob >= 35 ? "#b45309" : "#6b7280";
  }

  // Focused editorial scale around threshold (105 for Senado, 176 for Congreso)
  const baseMin = isSenate ? 66 : 126;
  const baseMax = isSenate ? 148 : 226;
  const minVal = Math.min(baseMin, p10 - 6, hasReal && real > 0 ? real - 6 : baseMin);
  const maxVal = Math.max(baseMax, p90 + 6, hasReal && real > 0 ? real + 6 : baseMax);
  const W = 540;
  const H = 44;
  const padL = 8;
  const padR = 8;
  const trackY = 18;
  const trackH = 9;

  const xOf = (v) => padL + ((Math.max(minVal, Math.min(maxVal, v)) - minVal) / (maxVal - minVal)) * (W - padL - padR);
  const x176 = xOf(threshold);

  // Subtle right-of-176 majority zone background
  svg.appendChild(svgEl("rect", {
    x: x176,
    y: trackY - 5,
    width: W - padR - x176,
    height: trackH + 10,
    fill: "#f0f7fd",
    rx: 3,
  }));

  // Base full track
  svg.appendChild(svgEl("rect", {
    x: padL,
    y: trackY,
    width: W - padL - padR,
    height: trackH,
    rx: 4.5,
    fill: "#eef0f4",
  }));

  // Confidence interval capsule P10 -> P90, split cleanly at 176!
  const xLo = xOf(p10);
  const xHi = xOf(p90);
  const ciW = Math.max(4, xHi - xLo);

  if (p90 <= threshold) {
    svg.appendChild(svgEl("rect", {
      x: xLo, y: trackY, width: ciW, height: trackH, rx: 4.5, fill: "#94a3b8", opacity: 0.72,
    }));
  } else if (p10 >= threshold) {
    svg.appendChild(svgEl("rect", {
      x: xLo, y: trackY, width: ciW, height: trackH, rx: 4.5, fill: "#187DC4", opacity: 0.42,
    }));
  } else {
    svg.appendChild(svgEl("rect", {
      x: xLo, y: trackY, width: Math.max(1, x176 - xLo), height: trackH, rx: 3, fill: "#94a3b8", opacity: 0.55,
    }));
    svg.appendChild(svgEl("rect", {
      x: x176, y: trackY, width: Math.max(1, xHi - x176), height: trackH, rx: 3, fill: "#187DC4", opacity: 0.48,
    }));
  }

  // Crisp end ticks on P10 & P90
  for (const [val, xPos] of [[p10, xLo], [p90, xHi]]) {
    svg.appendChild(svgEl("line", {
      x1: xPos, y1: trackY - 2, x2: xPos, y2: trackY + trackH + 2,
      stroke: val >= threshold ? "#187DC4" : "#64748b", "stroke-width": 1.6,
    }));
  }

  // 176 vertical threshold line & label
  svg.appendChild(svgEl("line", {
    x1: x176, y1: 10, x2: x176, y2: trackY + trackH + 6,
    stroke: "#111827", "stroke-width": 1.4, "stroke-dasharray": "3 2",
  }));
  const lbl176 = svgEl("text", {
    x: x176, y: 8.5, "text-anchor": "middle", fill: "#111827",
    "font-size": 9.5, "font-weight": 700,
  });
  lbl176.textContent = String(threshold);
  svg.appendChild(lbl176);

  // Raw scrutiny diamond marker (if counting has started!)
  if (hasReal && real > 0) {
    const xr = xOf(real);
    const cy = trackY + trackH / 2;
    svg.appendChild(svgEl("polygon", {
      points: `${xr},${cy - 4.5} ${xr + 4.5},${cy} ${xr},${cy + 4.5} ${xr - 4.5},${cy}`,
      fill: "#ffffff",
      stroke: "#6b7280",
      "stroke-width": 1.5,
    }));
  }

  // Central prediction marker dot
  const xc = xOf(central);
  svg.appendChild(svgEl("circle", {
    cx: xc,
    cy: trackY + trackH / 2,
    r: 5.5,
    fill: central >= threshold ? "#187DC4" : "#374151",
    stroke: "#ffffff",
    "stroke-width": 2,
  }));

  // Clean bottom scale ticks (no overlapping legend!)
  const rawTicks = isSenate ? [75, 90, 120, 135] : [140, 160, 190, 210];
  const ticks = rawTicks.filter((t) => t > minVal + 6 && t < maxVal - 6);
  for (const tv of ticks) {
    const xt = xOf(tv);
    const tl = svgEl("text", {
      x: xt, y: H - 2, "text-anchor": "middle", fill: "#9ca3af",
      "font-size": 9.5, "font-weight": 500,
    });
    tl.textContent = String(tv);
    svg.appendChild(tl);
  }
}

export function renderEvolutionChart({
  svg,
  timeline,
  currentWaveIdx,
  meta,
  is2023,
  onSelectWave,
}) {
  if (!svg) return;
  svg.innerHTML = "";

  const W = 1120;
  const H = 285;
  const padL = 42;
  const padR = 112; // Generous right margin for direct end-of-line party labels!
  const padT = 18;
  const padB = 34;

  const scheme = is2023 === true ? "2023" : is2023 === false ? "2026" : String(is2023 || "2026");
  const mainParties =
    scheme === "senate_2026" ? ["P", "SDP", "S", "B", "E"] :
    scheme === "2023" ? ["PP", "PSOE", "VOX", "SUMAR"] :
    scheme === "2019" ? ["PSOE", "PP", "VOX", "UP", "CS"] :
    ["P", "S", "V", "E", "W"];

  if (!timeline || timeline.length === 0) {
    const t = svgEl("text", { x: W / 2, y: H / 2, "text-anchor": "middle", fill: "#6b7280", "font-size": 13 });
    t.textContent = "Aún no hay olas registradas.";
    svg.appendChild(t);
    return;
  }

  let maxY = 100;
  for (const w of timeline) {
    for (const p of mainParties) {
      maxY = Math.max(
        maxY,
        Number(w.pred_seats?.[p] || 0),
        Number(w.pred_p90?.[p] || 0),
        Number(w.real_seats?.[p] || 0),
        Number(w.truth_seats?.[p] || 0),
      );
    }
  }
  maxY = Math.ceil((maxY + 10) / 20) * 20;

  const useIndexX = timeline.length <= 2 || timeline.every((w) => Math.abs(w.escrutado_pct - timeline[0].escrutado_pct) < 0.05);
  const xOf = (w, i) => {
    if (useIndexX) {
      return padL + (timeline.length === 1 ? 0.5 : i / (timeline.length - 1)) * (W - padL - padR);
    }
    return padL + (Math.min(100, Math.max(0, w.escrutado_pct)) / 100) * (W - padL - padR);
  };
  const yOf = (val) => padT + (1 - val / maxY) * (H - padT - padB);

  // Horizontal hairlines
  const stepY = maxY <= 120 ? 20 : 40;
  for (let yv = 0; yv <= maxY; yv += stepY) {
    const yy = yOf(yv);
    svg.appendChild(svgEl("line", {
      x1: padL, y1: yy, x2: W - padR, y2: yy,
      stroke: yv === 0 ? "#d1d5db" : "#f0f1f4", "stroke-width": 1,
    }));
    const lbl = svgEl("text", {
      x: padL - 10, y: yy + 3.5, "text-anchor": "end", fill: "#9ca3af",
      "font-size": 10.5,
    });
    lbl.textContent = String(yv);
    svg.appendChild(lbl);
  }

  // X axis labels
  if (!useIndexX) {
    for (const xv of [0, 20, 40, 60, 80, 100]) {
      const xx = padL + (xv / 100) * (W - padL - padR);
      svg.appendChild(svgEl("line", {
        x1: xx, y1: H - padB, x2: xx, y2: H - padB + 4,
        stroke: "#9ca3af", "stroke-width": 1,
      }));
      const lbl = svgEl("text", {
        x: xx, y: H - 10, "text-anchor": "middle", fill: "#6b7280",
        "font-size": 11,
      });
      lbl.textContent = `${xv}%`;
      svg.appendChild(lbl);
    }
  } else {
    const lbl = svgEl("text", {
      x: (padL + W - padR) / 2, y: H - 10, "text-anchor": "middle", fill: "#9ca3af", "font-size": 11,
    });
    lbl.textContent = "Las curvas se dibujarán automáticamente a medida que entren olas de escrutinio";
    svg.appendChild(lbl);
  }

  // Translucent P10-P90 bands (top 3 forces)
  for (const code of mainParties.slice(0, 3)) {
    if (timeline.length < 2) break;
    const st = partyStyle(code, meta, is2023);
    const upper = timeline.map((w, i) => `${xOf(w, i).toFixed(1)},${yOf(Number(w.pred_p90?.[code] || 0)).toFixed(1)}`);
    const lower = [...timeline].reverse().map((w, ri) => {
      const i = timeline.length - 1 - ri;
      return `${xOf(w, i).toFixed(1)},${yOf(Number(w.pred_p10?.[code] || 0)).toFixed(1)}`;
    });
    svg.appendChild(svgEl("polygon", {
      points: [...upper, ...lower].join(" "),
      fill: st.color,
      opacity: 0.11,
    }));
  }

  // Dashed RAW REAL scrutiny lines
  for (const code of mainParties) {
    const st = partyStyle(code, meta, is2023);
    const pts = timeline
      .map((w, i) => ({ w, i, val: Number(w.real_seats?.[code] || 0) }))
      .filter((d) => d.w.escrutado_pct > 0.05);
    if (pts.length >= 2) {
      const dStr = pts.map((d, k) => `${k === 0 ? "M" : "L"}${xOf(d.w, d.i).toFixed(1)},${yOf(d.val).toFixed(1)}`).join(" ");
      svg.appendChild(svgEl("path", {
        d: dStr,
        fill: "none",
        stroke: st.color,
        "stroke-width": 1.4,
        "stroke-dasharray": "4 4",
        opacity: 0.45,
      }));
    }
  }

  // Solid PREDICTION lines + direct end-of-line labels (de-overlapped cleanly!)
  const lastIdx = timeline.length - 1;
  const endLabels = [];

  for (const code of mainParties) {
    const st = partyStyle(code, meta, is2023);
    if (timeline.length >= 2) {
      const dStr = timeline
        .map((w, i) => `${i === 0 ? "M" : "L"}${xOf(w, i).toFixed(1)},${yOf(Number(w.pred_seats?.[code] || 0)).toFixed(1)}`)
        .join(" ");
      svg.appendChild(svgEl("path", {
        d: dStr,
        fill: "none",
        stroke: st.color,
        "stroke-width": 2.4,
        "stroke-linecap": "round",
        "stroke-linejoin": "round",
      }));
    }
    const curVal = Number(timeline[currentWaveIdx]?.pred_seats?.[code] ?? timeline[lastIdx]?.pred_seats?.[code] ?? 0);
    const lastVal = Number(timeline[lastIdx]?.pred_seats?.[code] || 0);
    endLabels.push({
      code,
      short: st.short,
      color: st.color,
      y: yOf(lastVal),
      val: curVal,
    });
  }

  // Prevent right-hand label collisions (two-pass top-down + bottom-up relaxation)
  const minGap = 16;
  endLabels.sort((a, b) => a.y - b.y);
  for (let i = 1; i < endLabels.length; i++) {
    if (endLabels[i].y - endLabels[i - 1].y < minGap) {
      endLabels[i].y = endLabels[i - 1].y + minGap;
    }
  }
  const maxLabelY = H - padB - 2;
  if (endLabels.length > 0 && endLabels[endLabels.length - 1].y > maxLabelY) {
    endLabels[endLabels.length - 1].y = maxLabelY;
    for (let i = endLabels.length - 2; i >= 0; i--) {
      if (endLabels[i + 1].y - endLabels[i].y < minGap) {
        endLabels[i].y = endLabels[i + 1].y - minGap;
      }
    }
  }
  const lx = xOf(timeline[lastIdx], lastIdx) + 10;
  for (const item of endLabels) {
    const t = svgEl("text", {
      x: lx,
      y: item.y + 4,
      fill: item.color,
      "font-size": 11.5,
      "font-weight": 700,
    });
    t.textContent = `${item.short} ${item.val}`;
    svg.appendChild(t);
  }

  // Active wave vertical cursor + clickable nodes
  timeline.forEach((w, i) => {
    const xx = xOf(w, i);
    const isActive = i === currentWaveIdx;
    if (isActive) {
      svg.appendChild(svgEl("line", {
        x1: xx, y1: padT, x2: xx, y2: H - padB,
        stroke: "#111827", "stroke-width": 1.2, "stroke-dasharray": "3 3", opacity: 0.6,
      }));
    }
    for (const code of mainParties) {
      const st = partyStyle(code, meta, is2023);
      const val = Number(w.pred_seats?.[code] || 0);
      const circle = svgEl("circle", {
        cx: xx.toFixed(1),
        cy: yOf(val).toFixed(1),
        r: isActive ? 4.4 : 2.6,
        fill: st.color,
        stroke: isActive ? "#ffffff" : "none",
        "stroke-width": isActive ? 1.6 : 0,
        style: "cursor:pointer",
      });
      const title = svgEl("title");
      title.textContent = `${st.short}: Predicción ${val} (Real ${w.real_seats?.[code] ?? 0}) al ${fmtPct(w.escrutado_pct, 1)}`;
      circle.appendChild(title);
      circle.addEventListener("click", () => onSelectWave && onSelectWave(i));
      svg.appendChild(circle);
    }

    const colHit = svgEl("rect", {
      x: (xx - 16).toFixed(1), y: padT, width: 32, height: H - padT - padB,
      fill: "transparent", style: "cursor:pointer",
    });
    colHit.addEventListener("click", () => onSelectWave && onSelectWave(i));
    svg.appendChild(colHit);
  });
}

export function renderBiasPanel({ narrativeEl, urbanBarsEl, pendingEl, bias, onSelectProvince }) {
  if (!bias) return;
  if (narrativeEl) narrativeEl.textContent = bias.narrative || "";
  if (urbanBarsEl) {
    urbanBarsEl.innerHTML = (bias.urban_bins || [])
      .map((b) => `
        <div class="urban-row">
          <div class="urban-head">
            <span>${escapeHtml(b.label)} <span class="muted">(${fmtPct(b.censo_share_pct, 0)} del censo)</span></span>
            <span class="tnum" style="font-weight:700">${fmtPct(b.escrutado_pct, 1)}</span>
          </div>
          <div class="progress-track">
            <div class="progress-fill" style="width:${Math.min(100, b.escrutado_pct).toFixed(1)}%"></div>
          </div>
        </div>
      `)
      .join("");
  }
  if (pendingEl) {
    const places = (bias.pending_places || []).slice(0, 7);
    if (places.length === 0) {
      pendingEl.innerHTML = `<div class="muted small" style="padding:8px 0">Todas las grandes plazas han cerrado el recuento.</div>`;
    } else {
      pendingEl.innerHTML = places
        .map((pl) => `
          <div class="pending-item" data-prov="${pl.prov_id}">
            <span><strong>${escapeHtml(pl.name)}</strong> <span class="muted">· ${escapeHtml(pl.prov_name)}</span></span>
            <span class="tnum"><strong style="color:var(--ink)">${fmtInt(pl.pending_electors)}</strong> <span class="muted">pend. (${fmtPct(pl.escrutado_pct, 0)})</span></span>
          </div>
        `)
        .join("");
      pendingEl.querySelectorAll(".pending-item").forEach((el) => {
        el.addEventListener("click", () => onSelectProvince(Number(el.dataset.prov)));
      });
    }
  }
}

export function renderDuelsRadar({ listEl, badgeEl, duels, provincesSummary, meta, is2023, onSelectProvince }) {
  const allDuels = duels?.all_duels || [];
  if (badgeEl) badgeEl.textContent = `${allDuels.length} plazas`;
  if (!listEl) return;

  if (allDuels.length === 0) {
    listEl.innerHTML = `<div class="muted small" style="padding:12px 0">Sin plazas disputadas en este punto del escrutinio.</div>`;
    return;
  }

  const provMap = {};
  for (const p of provincesSummary || []) provMap[p.prov_id] = p;

  listEl.innerHTML = allDuels.slice(0, 16).map((d) => {
    const sKeep = partyStyle(d.sale, meta, is2023);
    const sAlt = partyStyle(d.entra, meta, is2023);
    const pAlt = Math.round(d.conditional_alt * 100);
    const pKeep = 100 - pAlt;
    const prov = provMap[d.prov_id];
    const marginTxt = prov?.race_pred_margin ? `~${fmtInt(prov.race_pred_margin)} votos` : "";
    return `
      <div class="duel-row" data-prov="${d.prov_id}">
        <div class="duel-top">
          <strong>${escapeHtml(d.prov_name)} <span class="muted tnum" style="font-weight:400">· ${fmtPct(prov?.escrutado_pct || 0, 0)} escr.</span></strong>
          <span class="tnum muted small">${marginTxt}</span>
        </div>
        <div class="duel-bar">
          <div style="width:${pKeep}%;background:${sKeep.color}"></div>
          <div style="width:${pAlt}%;background:${sAlt.color}"></div>
        </div>
        <div class="duel-labels">
          <span><strong style="color:${sKeep.color}">${escapeHtml(sKeep.short)}</strong> retiene · <span class="tnum">${pKeep}%</span></span>
          <span><span class="tnum">${pAlt}%</span> · <strong style="color:${sAlt.color}">${escapeHtml(sAlt.short)}</strong></span>
        </div>
      </div>
    `;
  }).join("");

  listEl.querySelectorAll(".duel-row").forEach((row) => {
    row.addEventListener("click", () => onSelectProvince(Number(row.dataset.prov)));
  });
}
