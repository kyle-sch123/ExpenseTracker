// Hand-drawn SVG charts. No library: they follow both themes through CSS classes,
// add nothing to the download, and need no inline styles.
//
// Every chart redraws itself when its box changes width, so text keeps its size.

import { h, svg, replace } from './dom.js';

/** Draw into `box` now and again whenever its width changes. `draw(width)` returns nodes. */
function responsive(box, draw) {
  let last = 0;
  const render = () => {
    const width = Math.floor(box.clientWidth);
    if (!width || width === last) return;
    last = width;
    replace(box, draw(width));
  };
  new ResizeObserver(render).observe(box);
  render();
  return box;
}

/** Round axis steps: 0, 5k, 10k … just above the largest value. */
function axis(max, steps = 3) {
  if (!(max > 0)) return [0, 1];
  const rough = max / steps;
  const power = 10 ** Math.floor(Math.log10(rough));
  const unit = [1, 2, 2.5, 5, 10].map(m => m * power).find(m => m >= rough);
  const ticks = [];
  for (let v = 0; v < max + unit - 1e-9; v += unit) ticks.push(Math.round(v * 100) / 100);
  return ticks;
}

function tooltip(box) {
  const tip = h('div', { class: 'chart-tip', hidden: true, role: 'presentation' });
  return {
    el: tip,
    show(x, y, rows) {
      replace(tip, rows);
      tip.hidden = false;
      const width = tip.offsetWidth;
      // Stay inside the chart: flip to the left of the pointer near the right edge.
      const left = x + 14 + width > box.clientWidth ? Math.max(0, x - width - 14) : x + 14;
      tip.style.left = `${left}px`;
      tip.style.top = `${Math.max(0, y)}px`;
    },
    hide() { tip.hidden = true; },
  };
}

const tipRow = (key, label, value) => h('div', { class: 'tip-row' }, h('span', { class: 'row' }, key && h('i', { class: key }), h('span', { text: label })), h('strong', { class: 'num', text: value }));

/**
 * Lines over the days of a period, with a crosshair that follows the pointer or the arrow keys.
 * @param {Array<{ name, key, line, values: (number|null)[] }>} series - `line` is the CSS class of the stroke
 * @param {string[]} labels - one per point, for the tooltip
 * @param {{ value:number, label:string }} [reference] - a dashed line, such as the budget; the caller names it in the legend
 */
export function lineChart({ series, labels, ticks, format, formatAxis, reference, summary, height = 220 }) {
  const box = h('div', { class: 'chart', tabindex: '0', role: 'img', 'aria-label': summary });
  const count = labels.length;
  const top = Math.max(reference?.value || 0, ...series.flatMap(s => s.values.filter(v => v !== null)));
  const yTicks = axis(top);
  const yMax = yTicks[yTicks.length - 1];

  return responsive(box, width => {
    const pad = { left: 4, right: 8, top: 12, bottom: 24 };
    const innerW = width - pad.left - pad.right;
    const innerH = height - pad.top - pad.bottom;
    const x = i => pad.left + (count > 1 ? innerW * i / (count - 1) : innerW / 2);
    const y = v => pad.top + innerH - innerH * v / yMax;
    const path = values => values.map((v, i) => (v === null ? '' : `${values[i - 1] === null || i === 0 ? 'M' : 'L'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`)).join('');

    const root = svg('svg', { width, height, viewBox: `0 0 ${width} ${height}`, 'aria-hidden': 'true' });
    for (const t of yTicks) {
      root.append(svg('line', { class: 'c-grid', x1: pad.left, x2: width - pad.right, y1: y(t), y2: y(t) }));
      if (t > 0) root.append(svg('text', { class: 'c-axis', x: pad.left + 2, y: y(t) - 5, text: formatAxis(t) }));
    }
    for (const t of ticks) {
      const anchor = t.index === 0 ? 'start' : t.index === count - 1 ? 'end' : 'middle';
      root.append(svg('text', { class: 'c-axis', x: x(t.index), y: height - 5, 'text-anchor': anchor, text: t.label }));
    }
    if (reference && reference.value <= yMax) {
      root.append(svg('line', { class: 'c-ref', x1: pad.left, x2: width - pad.right, y1: y(reference.value), y2: y(reference.value) }));
    }
    for (const s of series) {
      if (s.area) {
        const last = s.values.findLastIndex(v => v !== null);
        if (last > 0) root.append(svg('path', { class: 'c-area', d: `${path(s.values.slice(0, last + 1))}L${x(last)} ${y(0)}L${x(0)} ${y(0)}Z` }));
      }
      root.append(svg('path', { class: s.line, d: path(s.values) }));
    }
    // The end of the main line is the one labelled point.
    const mainLine = series.find(s => s.area) || series[0];
    const end = mainLine.values.findLastIndex(v => v !== null);
    if (end >= 0) root.append(svg('circle', { class: 'c-dot', cx: x(end), cy: y(mainLine.values[end]), r: 4.5 }));

    const cross = svg('line', { class: 'c-cross', y1: pad.top, y2: pad.top + innerH, visibility: 'hidden' });
    const dots = series.map(s => svg('circle', { class: s.dot, r: 4.5, visibility: 'hidden' }));
    root.append(cross, ...dots);

    const tip = tooltip(box);
    let at = -1;
    function point(i) {
      at = Math.max(0, Math.min(count - 1, i));
      cross.setAttribute('x1', x(at));
      cross.setAttribute('x2', x(at));
      cross.setAttribute('visibility', 'visible');
      series.forEach((s, n) => {
        const v = s.values[at];
        dots[n].setAttribute('visibility', v === null ? 'hidden' : 'visible');
        if (v !== null) { dots[n].setAttribute('cx', x(at)); dots[n].setAttribute('cy', y(v)); }
      });
      tip.show(x(at), pad.top, [
        h('strong', { text: labels[at] }),
        ...series.filter(s => s.values[at] !== null && s.values[at] !== undefined).map(s => tipRow(s.key, s.tip?.(at) || s.name, format(s.values[at]))),
      ]);
    }
    function leave() {
      at = -1;
      cross.setAttribute('visibility', 'hidden');
      for (const d of dots) d.setAttribute('visibility', 'hidden');
      tip.hide();
    }
    const fromPointer = event => point(Math.round((event.clientX - box.getBoundingClientRect().left - pad.left) / innerW * (count - 1)));
    box.onpointermove = fromPointer;
    box.onpointerdown = fromPointer;
    box.onpointerleave = leave;
    box.onblur = leave;
    box.onkeydown = event => {
      const move = { ArrowLeft: -1, ArrowRight: 1, Home: -count, End: count }[event.key];
      if (!move) { if (event.key === 'Escape') leave(); return; }
      event.preventDefault();
      point(at < 0 ? (end >= 0 ? end : 0) : at + move);
    };
    return [root, tip.el];
  });
}

/**
 * Columns, one per month, each a link. A short line across a column marks income.
 * @param {Array<{ label, value, mark?, href, title, current? }>} bars
 */
export function columnChart({ bars, formatAxis, height = 200, onOpen }) {
  const box = h('div', { class: 'chart' });
  const yTicks = axis(Math.max(...bars.map(b => Math.max(b.value, b.mark || 0))));
  const yMax = yTicks[yTicks.length - 1];
  return responsive(box, width => {
    const pad = { left: 46, right: 4, top: 12, bottom: 24 }; // the axis labels get their own gutter, clear of the first bar
    const innerH = height - pad.top - pad.bottom;
    const slot = (width - pad.left - pad.right) / bars.length;
    const barW = Math.min(24, slot * 0.5);
    const y = v => pad.top + innerH - innerH * v / yMax;
    const root = svg('svg', { width, height, viewBox: `0 0 ${width} ${height}`, role: 'list', 'aria-label': 'Spending per month' });
    for (const t of yTicks) {
      root.append(svg('line', { class: 'c-grid', x1: pad.left, x2: width - pad.right, y1: y(t), y2: y(t) }));
      root.append(svg('text', { class: 'c-axis', x: pad.left - 8, y: y(t) + 4, 'text-anchor': 'end', text: formatAxis(t), 'aria-hidden': 'true' }));
    }
    const tip = tooltip(box);
    bars.forEach((bar, i) => {
      const cx = pad.left + slot * (i + 0.5);
      const barH = Math.max(bar.value > 0 ? 2 : 0, innerH * bar.value / yMax);
      const r = Math.min(4, barH);
      const x0 = cx - barW / 2;
      const yTop = pad.top + innerH - barH;
      // Rounded at the data end, square on the baseline.
      const shape = `M${x0} ${pad.top + innerH}V${yTop + r}Q${x0} ${yTop} ${x0 + r} ${yTop}H${x0 + barW - r}Q${x0 + barW} ${yTop} ${x0 + barW} ${yTop + r}V${pad.top + innerH}Z`;
      const link = svg('a', { href: bar.href, 'aria-label': bar.title },
        svg('rect', { class: 'c-hit', x: pad.left + slot * i + 1, y: pad.top, width: slot - 2, height: innerH + 22, rx: 6 }),
        svg('path', { class: bar.current ? 'c-bar' : 'c-bar-context', d: shape }),
        bar.mark > 0 && svg('line', { class: 'c-income', x1: cx - barW / 2 - 5, x2: cx + barW / 2 + 5, y1: y(bar.mark), y2: y(bar.mark) }),
        svg('text', { class: bar.current ? 'c-label' : 'c-axis', x: cx, y: height - 5, 'text-anchor': 'middle', text: bar.label }));
      link.addEventListener('click', event => { if (!event.metaKey && !event.ctrlKey) { event.preventDefault(); onOpen(bar.href); } });
      const show = () => tip.show(cx, pad.top, bar.tip());
      link.addEventListener('pointerenter', show);
      link.addEventListener('focus', show);
      link.addEventListener('pointerleave', tip.hide);
      link.addEventListener('blur', tip.hide);
      root.append(svg('g', { role: 'listitem' }, link));
    });
    return [root, tip.el];
  });
}

/**
 * A year of days, a column per week, darker for more spending. One cell takes the Tab stop;
 * arrow keys move through the days and Enter opens the day.
 * @param {Array<{ ymd, weekdayIndex, level, title }>} days - oldest first, weekdayIndex 0 = Monday
 */
export function heatmap({ days, monthLabels, onOpen }) {
  // Bigger squares where a finger does the pointing; the year then scrolls sideways inside its card.
  const touch = matchMedia('(pointer: coarse)').matches;
  const cell = touch ? 20 : 13;
  const gap = touch ? 4 : 3;
  const left = 30;
  const top = 18;
  const weeks = [];
  for (const day of days) {
    if (day.weekdayIndex === 0 || !weeks.length) weeks.push([]);
    weeks[weeks.length - 1].push(day);
  }
  const width = left + weeks.length * (cell + gap);
  const height = top + 7 * (cell + gap);
  const root = svg('svg', { width, height, viewBox: `0 0 ${width} ${height}`, role: 'grid', 'aria-label': 'Spending per day over the past year. Use the arrow keys to move between days.' });
  ['Mon', 'Wed', 'Fri'].forEach((name, i) => root.append(svg('text', { class: 'c-axis', x: 0, y: top + (i * 2) * (cell + gap) + cell - 2.5, text: name, 'aria-hidden': 'true' })));
  const box = h('div', { class: 'chart' });
  const tip = tooltip(box);
  const cells = [];
  weeks.forEach((week, w) => {
    const first = week.find(d => d.ymd.endsWith('-01'));
    const label = first && monthLabels.get(first.ymd.slice(0, 7));
    if (label) root.append(svg('text', { class: 'c-axis', x: left + w * (cell + gap), y: 11, text: label, 'aria-hidden': 'true' }));
    // A grid is read as rows of cells; here a row is one week, drawn as a column.
    const row = svg('g', { role: 'row' });
    root.append(row);
    for (const day of week) {
      const x = left + w * (cell + gap);
      const y = top + day.weekdayIndex * (cell + gap);
      const rect = svg('rect', {
        class: `hm-cell hm-${day.level}`, x, y, width: cell, height: cell, rx: 3, tabindex: '-1', role: 'gridcell', 'aria-label': day.title,
        onclick: () => onOpen(day), onpointerenter: () => tip.show(x - box.scrollLeft, y + cell + 6, [h('span', { text: day.title })]), onpointerleave: tip.hide,
        onfocus: () => tip.show(x - box.scrollLeft, y + cell + 6, [h('span', { text: day.title })]), onblur: tip.hide,
      });
      rect.week = w;
      rect.day = day;
      cells.push(rect);
      row.append(rect);
    }
  });
  if (cells.length) cells[cells.length - 1].setAttribute('tabindex', '0');
  root.addEventListener('keydown', event => {
    const index = cells.indexOf(event.target);
    if (index < 0) return;
    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onOpen(cells[index].day); return; }
    const move = { ArrowUp: -1, ArrowDown: 1, ArrowLeft: -7, ArrowRight: 7, Home: -index, End: cells.length }[event.key];
    if (!move) return;
    event.preventDefault();
    const next = cells[Math.max(0, Math.min(cells.length - 1, index + move))];
    cells[index].setAttribute('tabindex', '-1');
    next.setAttribute('tabindex', '0');
    next.focus();
  });
  box.classList.add('heat');
  requestAnimationFrame(() => { box.scrollLeft = box.scrollWidth; }); // the latest weeks are the ones looked at
  box.append(root, tip.el);
  // The newest weeks are on the right; start there on a narrow screen.
  requestAnimationFrame(() => { box.scrollLeft = box.scrollWidth; });
  return box;
}

/**
 * Dots over time (prices of one product). `points`: { index, value, tip() }.
 */
export function dotChart({ points, count, ticks, formatAxis, summary, height = 200 }) {
  const box = h('div', { class: 'chart', role: 'img', 'aria-label': summary });
  const values = points.map(p => p.value);
  const yTicks = axis(Math.max(...values));
  const yMax = yTicks[yTicks.length - 1];
  return responsive(box, width => {
    const pad = { left: 8, right: 12, top: 12, bottom: 24 };
    const innerW = width - pad.left - pad.right;
    const innerH = height - pad.top - pad.bottom;
    const x = i => pad.left + (count > 1 ? innerW * i / (count - 1) : innerW / 2);
    const y = v => pad.top + innerH - innerH * v / yMax;
    const root = svg('svg', { width, height, viewBox: `0 0 ${width} ${height}`, 'aria-hidden': 'true' });
    for (const t of yTicks) {
      root.append(svg('line', { class: 'c-grid', x1: pad.left, x2: width - pad.right, y1: y(t), y2: y(t) }));
      if (t > 0) root.append(svg('text', { class: 'c-axis', x: pad.left + 2, y: y(t) - 5, text: formatAxis(t) }));
    }
    for (const t of ticks) root.append(svg('text', { class: 'c-axis', x: x(t.index), y: height - 5, 'text-anchor': t.index === 0 ? 'start' : t.index === count - 1 ? 'end' : 'middle', text: t.label }));
    const tip = tooltip(box);
    for (const p of points) {
      root.append(svg('circle', { class: 'c-dot', cx: x(p.index), cy: y(p.value), r: 5 }));
      // A larger invisible circle makes the dot easy to hit.
      root.append(svg('circle', { class: 'c-hit', cx: x(p.index), cy: y(p.value), r: 14, onpointerenter: () => tip.show(x(p.index), y(p.value) - 10, p.tip()), onpointerleave: tip.hide }));
    }
    return [root, tip.el];
  });
}

/** A progress bar. `mark` (0–1) draws the "where you would be today" line. */
export function bar(share, { state, mark, thin } = {}) {
  const fill = h('div', { class: `bar-fill${state ? ` is-${state}` : ''}` });
  fill.style.width = `${Math.max(0, Math.min(1, share)) * 100}%`;
  const el = h('div', { class: `bar${thin ? ' bar-thin' : ''}`, 'aria-hidden': 'true' }, fill);
  if (mark !== undefined && mark > 0 && mark < 1) {
    const line = h('div', { class: 'bar-mark' });
    line.style.left = `calc(${mark * 100}% - 1px)`;
    el.append(line);
  }
  return el;
}
