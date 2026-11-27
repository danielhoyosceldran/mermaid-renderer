// Visual (drag and drop) editor for use case diagrams.
//
// A plain SVG canvas with no dependencies, in keeping with the rest of the
// app. It owns a model from usecase-model.js and reports every committed edit
// through onChange; the app turns that into Mermaid code in the text editor,
// so rendering, autosave and export keep working exactly as before.

import {
  ACTOR_H,
  GRID,
  LINK_LABELS,
  LINK_TYPES,
  USECASE_H,
  addLink,
  applyQuickAdd,
  cloneModel,
  emptyModel,
  findNode,
  fitSystemTo,
  inferLinkType,
  measureLabel,
  membersOf,
  nextId,
  nodeBox,
  nodeKind,
  settle,
  snap,
  systemAt,
  tidy,
  usecaseWidth,
} from './usecase-model.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const DRAG_THRESHOLD = 4;
const DOUBLE_CLICK_MS = 350;
const ZOOM_MIN = 0.25;
const ZOOM_MAX = 3;
const HISTORY_LIMIT = 200;

const ICONS = {
  actor:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="5" r="2.6"/><path d="M12 7.6v7.2M6.5 10.6h11M12 14.8l-4.2 6.2M12 14.8l4.2 6.2"/></svg>',
  usecase: '<svg viewBox="0 0 24 24" aria-hidden="true"><ellipse cx="12" cy="12" rx="9.5" ry="5.5"/></svg>',
  system:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><path d="M3.5 9h17"/></svg>',
  link: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5.5" cy="18.5" r="2"/><circle cx="18.5" cy="5.5" r="2"/><path d="M7 17 17 7"/></svg>',
  quick: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="M13.5 8.5 10.5 15.5"/></svg>',
  tidy: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="4" width="6" height="4" rx="1"/><rect x="3.5" y="16" width="6" height="4" rx="1"/><rect x="14.5" y="10" width="6" height="4" rx="1"/><path d="M9.5 6h2.5v12H9.5M12 12h2.5"/></svg>',
  fit: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg>',
  help: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2.5" y="6" width="19" height="12" rx="2.5"/><path d="M6.5 10h1M10 10h1M13.5 10h1M17 10h.5M8 14h8"/></svg>',
};

const PALETTE = [
  { kind: 'actor', label: 'Actor', key: 'A' },
  { kind: 'usecase', label: 'Use case', key: 'U' },
  { kind: 'system', label: 'System', key: 'S' },
];

const TOOLS = [
  { action: 'link', icon: 'link', label: 'Link selected elements', key: 'L' },
  { action: 'quick', icon: 'quick', label: 'Quick add by typing', key: '/' },
  { action: 'tidy', icon: 'tidy', label: 'Tidy up the layout', key: '⇧A' },
  { action: 'fit', icon: 'fit', label: 'Fit diagram to view', key: 'F' },
  { action: 'help', icon: 'help', label: 'Keyboard shortcuts', key: '?' },
];

const HELP = [
  ['Create', [
    ['A', 'Actor at the pointer'],
    ['U', 'Use case at the pointer'],
    ['S', 'System — wraps the selection if there is one'],
    ['Double-click', 'Use case on empty canvas'],
    ['Drag', 'the + handle onto an element to link it, or onto empty canvas for a new use case'],
    ['/', 'Quick add by typing'],
  ]],
  ['Chain', [
    ['Tab', 'New use case linked to the selection'],
    ['Enter', 'New sibling below the selection'],
    ['F2', 'Rename (or double-click)'],
  ]],
  ['Links', [
    ['L', 'Link the two selected elements, or pick a target'],
    ['1 – 4', 'Association · Include · Extend · Generalization'],
    ['R', 'Reverse direction'],
  ]],
  ['Edit', [
    ['Del', 'Delete'],
    ['Ctrl D', 'Duplicate'],
    ['Ctrl A', 'Select all'],
    ['Arrows', 'Nudge (Shift for bigger steps)'],
    ['Ctrl Z', 'Undo · Ctrl Shift Z redo'],
  ]],
  ['View', [
    ['Shift A', 'Tidy up the layout'],
    ['F', 'Fit to view'],
    ['Space', 'Hold and drag to pan — or scroll; Ctrl + scroll zooms'],
    ['Alt V', 'Switch back to code'],
  ]],
];

const QUICK_SYNTAX = [
  ['Customer: Browse catalog, Checkout', 'actor and the use cases it uses'],
  ['Checkout +> Pay', 'include'],
  ['Apply coupon ~> Checkout', 'extend'],
  ['Admin ^ Customer', 'generalization'],
  ['[Online shop]', 'system — new use cases go inside'],
];

const PLAIN_KEYS = new Set(['–', 'Drag', 'Double-click']);

function esc(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function kbd(key) {
  return `<kbd>${esc(key)}</kbd>`;
}

const isMac = /Mac|iPhone|iPad/.test(navigator.platform || '');

export function createVisualEditor({ host, onChange, notify }) {
  let model = emptyModel();
  let view = { x: 0, y: 0, k: 1 };
  let selection = new Set();
  let hoverId = null;
  let undoStack = [];
  let redoStack = [];
  let pointer = { x: 0, y: 0, inside: false };
  let interaction = null;
  let linkMode = null;
  let linkTarget = null;
  let spaceDown = false;
  let renaming = null;
  let lastClick = { id: null, time: 0 };
  let pendingFit = true;
  let visible = false;

  // --- DOM ----------------------------------------------------------------------

  host.innerHTML = `
    <div class="ve-root">
      <div class="ve-rail" role="toolbar" aria-label="Diagram elements" aria-orientation="vertical">
        ${PALETTE.map(
          (p) => `<button type="button" class="ve-tool ve-palette-item" data-palette="${p.kind}"
            title="${p.label} — drag onto the canvas, or press ${p.key}" aria-label="${p.label}">
            ${ICONS[p.kind]}<span class="ve-tool-key">${p.key}</span></button>`
        ).join('')}
        <span class="ve-rail-sep" aria-hidden="true"></span>
        ${TOOLS.map(
          (t) => `<button type="button" class="ve-tool" data-action="${t.action}"
            title="${t.label} (${t.key})" aria-label="${t.label}">
            ${ICONS[t.icon]}<span class="ve-tool-key">${t.key}</span></button>`
        ).join('')}
      </div>
      <div class="ve-stage" tabindex="0" aria-label="Use case diagram canvas">
        <svg class="ve-svg" xmlns="${SVG_NS}">
          <defs>
            <pattern id="ve-grid" width="16" height="16" patternUnits="userSpaceOnUse">
              <circle class="ve-grid-dot" cx="1" cy="1" r="1"/>
            </pattern>
            ${['', '-sel'].map(
              (s) => `
            <marker id="ve-arrow${s}" class="ve-marker${s}" viewBox="0 0 10 10" refX="9" refY="5"
              markerWidth="11" markerHeight="11" markerUnits="userSpaceOnUse" orient="auto-start-reverse">
              <path d="M1 1 9 5 1 9" fill="none"/>
            </marker>
            <marker id="ve-triangle${s}" class="ve-marker${s}" viewBox="0 0 12 12" refX="11" refY="6"
              markerWidth="14" markerHeight="14" markerUnits="userSpaceOnUse" orient="auto-start-reverse">
              <path d="M1 1 11 6 1 11Z" class="ve-marker-hollow"/>
            </marker>`
            ).join('')}
          </defs>
          <rect class="ve-bg" width="100%" height="100%" fill="url(#ve-grid)"/>
          <g class="ve-world">
            <g class="ve-layer-systems"></g>
            <g class="ve-layer-links"></g>
            <g class="ve-layer-nodes"></g>
            <g class="ve-layer-overlay"></g>
          </g>
        </svg>
        <div class="ve-empty" hidden>
          <p class="ve-empty-title">Start a use case diagram</p>
          <p>Drag an <b>actor</b> or a <b>use case</b> in from the left, or press ${kbd('/')} and type</p>
          <code>Customer: Browse catalog, Checkout</code>
        </div>
        <form class="ve-quick" hidden autocomplete="off">
          <div class="ve-quick-row">
            <span class="ve-quick-prompt" aria-hidden="true">/</span>
            <input class="ve-quick-input" type="text" spellcheck="false"
              aria-label="Quick add" placeholder="Customer: Browse catalog, Checkout" />
            <span class="ve-quick-hint">${kbd('Enter')} add ${kbd('Esc')} close</span>
          </div>
          <p class="ve-quick-result" aria-live="polite"></p>
          <dl class="ve-quick-syntax">
            ${QUICK_SYNTAX.map(([code, what]) => `<dt><code>${esc(code)}</code></dt><dd>${esc(what)}</dd>`).join('')}
          </dl>
        </form>
        <input class="ve-rename" type="text" spellcheck="false" hidden aria-label="Name" />
        <div class="ve-help" hidden role="dialog" aria-label="Keyboard shortcuts">
          <div class="ve-help-head"><h3>Shortcuts</h3><button type="button" class="ve-help-close" aria-label="Close">&times;</button></div>
          <div class="ve-help-body">
            ${HELP.map(
              ([title, rows]) => `<section><h4>${title}</h4><dl>${rows
                .map(([k, v]) => `<dt>${k.split(' ').map((part) => (PLAIN_KEYS.has(part) ? esc(part) : kbd(part))).join(' ')}</dt><dd>${esc(v)}</dd>`)
                .join('')}</dl></section>`
            ).join('')}
          </div>
        </div>
        <div class="ve-status" aria-live="polite"></div>
      </div>
    </div>
  `;

  const root = host.querySelector('.ve-root');
  const rail = host.querySelector('.ve-rail');
  const stage = host.querySelector('.ve-stage');
  const svg = host.querySelector('.ve-svg');
  const world = host.querySelector('.ve-world');
  const gridPattern = host.querySelector('#ve-grid');
  const gridDot = host.querySelector('.ve-grid-dot');
  const layerSystems = host.querySelector('.ve-layer-systems');
  const layerLinks = host.querySelector('.ve-layer-links');
  const layerNodes = host.querySelector('.ve-layer-nodes');
  const layerOverlay = host.querySelector('.ve-layer-overlay');
  const emptyState = host.querySelector('.ve-empty');
  const quickForm = host.querySelector('.ve-quick');
  const quickInput = host.querySelector('.ve-quick-input');
  const quickResult = host.querySelector('.ve-quick-result');
  const renameInput = host.querySelector('.ve-rename');
  const helpPanel = host.querySelector('.ve-help');
  const status = host.querySelector('.ve-status');

  // --- coordinates ----------------------------------------------------------------

  function stageRect() {
    return stage.getBoundingClientRect();
  }

  function toWorld(clientX, clientY) {
    const r = stageRect();
    return { x: (clientX - r.left - view.x) / view.k, y: (clientY - r.top - view.y) / view.k };
  }

  function toScreen(x, y) {
    return { x: x * view.k + view.x, y: y * view.k + view.y };
  }

  function centerWorld() {
    const r = stageRect();
    return { x: (r.width / 2 - view.x) / view.k, y: (r.height / 2 - view.y) / view.k };
  }

  function insertionPoint() {
    if (pointer.inside) {
      const r = stageRect();
      return toWorld(r.left + pointer.x, r.top + pointer.y);
    }
    return centerWorld();
  }

  function applyView() {
    world.setAttribute('transform', `translate(${view.x} ${view.y}) scale(${view.k})`);
    gridPattern.setAttribute('patternTransform', `translate(${view.x} ${view.y}) scale(${view.k})`);
    gridDot.setAttribute('r', String(Math.min(1.6, 1 / view.k)));
    svg.classList.toggle('ve-grid-off', view.k < 0.5);
    if (renaming) positionRename();
    renderStatus();
  }

  function contentBounds() {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const n of [...model.actors, ...model.usecases]) {
      const b = nodeBox(model, n);
      minX = Math.min(minX, b.x);
      minY = Math.min(minY, b.y);
      maxX = Math.max(maxX, b.x + b.w);
      maxY = Math.max(maxY, b.y + b.h);
    }
    for (const s of model.systems) {
      minX = Math.min(minX, s.x);
      minY = Math.min(minY, s.y);
      maxX = Math.max(maxX, s.x + s.w);
      maxY = Math.max(maxY, s.y + s.h);
    }
    return minX === Infinity ? null : { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
  }

  function fitView() {
    const r = stageRect();
    if (!r.width || !r.height) {
      pendingFit = true;
      return;
    }
    pendingFit = false;
    const b = contentBounds();
    if (!b) {
      view = { x: Math.round(r.width / 2), y: Math.round(r.height / 2), k: 1 };
      applyView();
      return;
    }
    const pad = 48;
    const k = Math.min(1.25, Math.max(ZOOM_MIN, Math.min((r.width - pad * 2) / b.w, (r.height - pad * 2 - 40) / b.h)));
    view = {
      k,
      x: Math.round((r.width - b.w * k) / 2 - b.x * k),
      y: Math.round((r.height - 40 - b.h * k) / 2 - b.y * k),
    };
    applyView();
  }

  function zoomAt(factor, sx, sy) {
    const k = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, view.k * factor));
    const ratio = k / view.k;
    view = { k, x: sx - ratio * (sx - view.x), y: sy - ratio * (sy - view.y) };
    applyView();
  }

  /** Pan just enough to bring the nodes into view. */
  function reveal(nodes) {
    const r = stageRect();
    if (!r.width) return;
    for (const n of nodes) {
      const b = nodeBox(model, n);
      const tl = toScreen(b.x, b.y);
      const br = toScreen(b.x + b.w, b.y + b.h);
      const m = 24;
      if (tl.x < m) view.x += m - tl.x;
      else if (br.x > r.width - m) view.x -= br.x - (r.width - m);
      if (tl.y < m) view.y += m - tl.y;
      else if (br.y > r.height - 56) view.y -= br.y - (r.height - 56);
    }
    applyView();
  }

  // --- history --------------------------------------------------------------------

  function checkpoint() {
    undoStack.push(cloneModel(model));
    if (undoStack.length > HISTORY_LIMIT) undoStack.shift();
    redoStack = [];
  }

  function commit() {
    render();
    onChange(cloneModel(model));
  }

  function pruneSelection() {
    const ids = new Set([...model.actors, ...model.usecases, ...model.systems, ...model.links].map((x) => x.id));
    selection = new Set([...selection].filter((id) => ids.has(id)));
  }

  function undo() {
    if (!undoStack.length) {
      notify('Nothing to undo');
      return;
    }
    redoStack.push(cloneModel(model));
    model = undoStack.pop();
    pruneSelection();
    commit();
  }

  function redo() {
    if (!redoStack.length) {
      notify('Nothing to redo');
      return;
    }
    undoStack.push(cloneModel(model));
    model = redoStack.pop();
    pruneSelection();
    commit();
  }

  // --- geometry for drawing -------------------------------------------------------

  /** Point where the line from a node's centre towards (tx, ty) leaves its shape. */
  function boundaryPoint(node, tx, ty) {
    const dx = tx - node.x;
    const dy = ty - node.y;
    if (!dx && !dy) return { x: node.x, y: node.y };
    const b = nodeBox(model, node);
    let t;
    if (nodeKind(model, node.id) === 'usecase') {
      const rx = b.w / 2;
      const ry = b.h / 2;
      t = 1 / Math.sqrt((dx * dx) / (rx * rx) + (dy * dy) / (ry * ry));
    } else {
      const hw = b.w / 2 - 6;
      const hh = b.h / 2;
      t = Math.min(dx ? hw / Math.abs(dx) : Infinity, dy ? hh / Math.abs(dy) : Infinity);
    }
    const len = Math.hypot(dx, dy);
    const gap = 3 / len;
    return { x: node.x + dx * (t + gap), y: node.y + dy * (t + gap) };
  }

  function linkEnds(link) {
    const a = findNode(model, link.from);
    const b = findNode(model, link.to);
    if (!a || !b) return null;
    const p1 = boundaryPoint(a, b.x, b.y);
    const p2 = boundaryPoint(b, a.x, a.y);
    return { x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y };
  }

  // --- rendering --------------------------------------------------------------------

  function renderSystems() {
    return model.systems
      .map((s) => {
        const sel = selection.has(s.id);
        const cls = ['ve-system', sel && 'is-selected', hoverId === s.id && 'is-hover', renaming && renaming.id === s.id && 'is-renaming']
          .filter(Boolean)
          .join(' ');
        return `<g class="${cls}" data-id="${s.id}" data-kind="system">
          <rect class="ve-system-box" x="${s.x}" y="${s.y}" width="${s.w}" height="${s.h}" rx="14"/>
          <rect class="ve-system-hit" x="${s.x}" y="${s.y}" width="${s.w}" height="${s.h}" rx="14"/>
          <rect class="ve-system-grip" x="${s.x}" y="${s.y}" width="${s.w}" height="36" rx="14"/>
          <text class="ve-system-title" x="${s.x + 16}" y="${s.y + 24}">${esc(s.label)}</text>
          ${sel ? `<rect class="ve-resize" data-resize="1" x="${s.x + s.w - 8}" y="${s.y + s.h - 8}" width="16" height="16" rx="4"/>` : ''}
        </g>`;
      })
      .join('');
  }

  function renderLinks() {
    return model.links
      .map((l) => {
        const e = linkEnds(l);
        if (!e) return '';
        const sel = selection.has(l.id);
        const d = `M${e.x1} ${e.y1} L${e.x2} ${e.y2}`;
        const suffix = sel ? '-sel' : '';
        let marker = '';
        if (l.type === 'include' || l.type === 'extend') marker = `marker-end="url(#ve-arrow${suffix})"`;
        if (l.type === 'generalization') marker = `marker-end="url(#ve-triangle${suffix})"`;
        let label = '';
        if (l.type === 'include' || l.type === 'extend') {
          const text = l.type === 'include' ? '«include»' : '«extend»';
          const w = measureLabel(text, '500 11px Inter, ui-sans-serif, system-ui, sans-serif') + 12;
          const mx = (e.x1 + e.x2) / 2;
          const my = (e.y1 + e.y2) / 2;
          label = `<g class="ve-link-label"><rect x="${mx - w / 2}" y="${my - 9}" width="${w}" height="18" rx="9"/><text x="${mx}" y="${my}">${text}</text></g>`;
        }
        const cls = ['ve-link', 've-link-' + l.type, sel && 'is-selected', hoverId === l.id && 'is-hover'].filter(Boolean).join(' ');
        return `<g class="${cls}" data-id="${l.id}" data-kind="link">
          <path class="ve-link-hit" d="${d}"/>
          <path class="ve-link-line" d="${d}" ${marker}/>
          ${label}
        </g>`;
      })
      .join('');
  }

  function handleMarkup(x) {
    return `<g class="ve-handle" data-handle="1" transform="translate(${x} 0)"><circle r="9"/><path d="M-4 0h8M0 -4v8"/></g>`;
  }

  function renderNodes() {
    const single = selection.size === 1;
    const parts = [];
    for (const a of model.actors) {
      const b = nodeBox(model, a);
      const cls = [
        've-node ve-actor',
        selection.has(a.id) && 'is-selected',
        hoverId === a.id && 'is-hover',
        linkTarget === a.id && 'is-target',
        single && selection.has(a.id) && 'is-only',
        renaming && renaming.id === a.id && 'is-renaming',
      ].filter(Boolean).join(' ');
      parts.push(`<g class="${cls}" data-id="${a.id}" data-kind="actor" transform="translate(${a.x} ${a.y})">
        <rect class="ve-hit" x="${-b.w / 2}" y="${-ACTOR_H / 2}" width="${b.w}" height="${ACTOR_H}" rx="10"/>
        <g class="ve-figure"><circle cx="0" cy="-38" r="8"/><path d="M0 -30v26M-14 -20h28M0 -4l-12 22M0 -4l12 22"/></g>
        <text class="ve-label" x="0" y="35">${esc(a.label)}</text>
        ${handleMarkup(b.w / 2 + 6)}
      </g>`);
    }
    for (const u of model.usecases) {
      const w = usecaseWidth(u.label);
      const cls = [
        've-node ve-usecase',
        selection.has(u.id) && 'is-selected',
        hoverId === u.id && 'is-hover',
        linkTarget === u.id && 'is-target',
        single && selection.has(u.id) && 'is-only',
        renaming && renaming.id === u.id && 'is-renaming',
      ].filter(Boolean).join(' ');
      parts.push(`<g class="${cls}" data-id="${u.id}" data-kind="usecase" transform="translate(${u.x} ${u.y})">
        <ellipse class="ve-shape" rx="${w / 2}" ry="${USECASE_H / 2}"/>
        <text class="ve-label" x="0" y="0">${esc(u.label)}</text>
        ${handleMarkup(w / 2 + 8)}
      </g>`);
    }
    return parts.join('');
  }

  function renderOverlay() {
    if (interaction && interaction.type === 'marquee') {
      const { a, b } = interaction;
      const x = Math.min(a.x, b.x);
      const y = Math.min(a.y, b.y);
      return `<rect class="ve-marquee" x="${x}" y="${y}" width="${Math.abs(a.x - b.x)}" height="${Math.abs(a.y - b.y)}"/>`;
    }
    const band = interaction && interaction.type === 'link' ? interaction : linkMode && pointer.inside ? linkMode : null;
    if (band) {
      const from = findNode(model, band.from);
      if (!from) return '';
      const r = stageRect();
      const end = band.to || toWorld(r.left + pointer.x, r.top + pointer.y);
      const target = linkTarget ? findNode(model, linkTarget) : null;
      const p2 = target ? boundaryPoint(target, from.x, from.y) : end;
      const p1 = boundaryPoint(from, p2.x, p2.y);
      return `<path class="ve-band" d="M${p1.x} ${p1.y} L${p2.x} ${p2.y}"/>`;
    }
    return '';
  }

  function render() {
    layerSystems.innerHTML = renderSystems();
    layerLinks.innerHTML = renderLinks();
    layerNodes.innerHTML = renderNodes();
    layerOverlay.innerHTML = renderOverlay();
    emptyState.hidden = !!(model.actors.length || model.usecases.length || model.systems.length) || !quickForm.hidden;
    renderStatus();
  }

  function renderOverlayOnly() {
    layerOverlay.innerHTML = renderOverlay();
  }

  // --- status bar -------------------------------------------------------------------

  function selectedOf(kind) {
    return [...selection].filter((id) => {
      if (kind === 'link') return model.links.some((l) => l.id === id);
      if (kind === 'system') return model.systems.some((s) => s.id === id);
      return nodeKind(model, id) === kind;
    });
  }

  function renderStatus() {
    const zoom = `<button type="button" class="ve-zoom" data-action="fit" title="Fit to view (F)">${Math.round(view.k * 100)}%</button>`;
    let body;
    if (linkMode) {
      const from = findNode(model, linkMode.from);
      body = `<span class="ve-status-name">Link from ${esc(from ? from.label : '')}</span><span>Click the element to link to</span>${kbd('Esc')}<span>cancel</span>`;
    } else if (selection.size === 0) {
      body = `${kbd('A')}<span>actor</span>${kbd('U')}<span>use case</span>${kbd('S')}<span>system</span>${kbd('/')}<span>quick add</span>${kbd('?')}<span>all shortcuts</span>`;
    } else {
      const links = selectedOf('link');
      if (links.length && links.length === selection.size) {
        const types = new Set(links.map((id) => model.links.find((l) => l.id === id).type));
        const chips = LINK_TYPES.map(
          (t, i) =>
            `<button type="button" class="ve-chip${types.size === 1 && types.has(t) ? ' is-on' : ''}" data-link-type="${t}"><kbd>${i + 1}</kbd>${LINK_LABELS[t]}</button>`
        ).join('');
        body = `<span class="ve-status-name">${links.length === 1 ? 'Link' : links.length + ' links'}</span><span class="ve-chips" role="group" aria-label="Link type">${chips}</span><span class="ve-extra">${kbd('R')}<span>reverse</span>${kbd('Del')}<span>delete</span></span>`;
      } else if (selection.size === 1) {
        const id = [...selection][0];
        const kind = nodeKind(model, id);
        const item = findNode(model, id) || model.systems.find((s) => s.id === id);
        const name = `<span class="ve-status-name">${esc(item ? item.label : '')}</span>`;
        if (kind === 'actor') {
          body = `${name}${kbd('Tab')}<span>add use case</span>${kbd('Enter')}<span>add actor</span>${kbd('F2')}<span>rename</span>${kbd('L')}<span>link</span>`;
        } else if (kind === 'usecase') {
          body = `${name}${kbd('Tab')}<span>add «include»</span>${kbd('Enter')}<span>add sibling</span>${kbd('F2')}<span>rename</span>${kbd('L')}<span>link</span>`;
        } else {
          body = `${name}<span>Drag the title to move it with its contents</span>${kbd('F2')}<span>rename</span>${kbd('Del')}<span>delete</span>`;
        }
      } else {
        const nodes = selectedOf('actor').length + selectedOf('usecase').length;
        body = `<span class="ve-status-name">${selection.size} selected</span>${kbd('S')}<span>wrap in system</span>${nodes === 2 ? `${kbd('L')}<span>link</span>` : ''}${kbd('Ctrl D')}<span>duplicate</span>${kbd('Del')}<span>delete</span>`;
      }
    }
    status.innerHTML = `<div class="ve-status-main">${body}</div>${zoom}`;
  }

  // --- mutations --------------------------------------------------------------------

  function select(ids) {
    selection = new Set(ids);
    linkMode = null;
  }

  function growSystemsFor(nodes) {
    for (const n of nodes) {
      const sys = systemAt(model, n.x, n.y);
      if (sys) fitSystemTo(model, sys, [n]);
    }
  }

  function createNode(kind, x, y, { link = null, rename = true, label } = {}) {
    checkpoint();
    const node = {
      id: nextId(model, kind === 'actor' ? 'a' : 'u'),
      label: label || (kind === 'actor' ? 'Actor' : 'Use case'),
      x: snap(x),
      y: snap(y),
    };
    (kind === 'actor' ? model.actors : model.usecases).push(node);
    settle(model, node);
    growSystemsFor([node]);
    if (link) addLink(model, link.from === '$' ? node.id : link.from, link.to === '$' ? node.id : link.to, link.type);
    select([node.id]);
    commit();
    reveal([node]);
    if (rename) startRename(node.id, { isNew: true });
    return node;
  }

  function createSystem(x, y, w = 320, h = 200, { wrap = null } = {}) {
    checkpoint();
    const sys = { id: nextId(model, 's'), label: 'System', x: snap(x), y: snap(y), w: snap(w), h: snap(h) };
    if (wrap && wrap.length) {
      const boxes = wrap.map((n) => nodeBox(model, n));
      sys.x = Math.min(...boxes.map((b) => b.x)) - 32;
      sys.y = Math.min(...boxes.map((b) => b.y)) - 40;
      sys.w = Math.max(...boxes.map((b) => b.x + b.w)) + 32 - sys.x;
      sys.h = Math.max(...boxes.map((b) => b.y + b.h)) + 32 - sys.y;
      fitSystemTo(model, sys, wrap);
    }
    // Systems sit underneath, so a new one is drawn first.
    model.systems.unshift(sys);
    select([sys.id]);
    commit();
    startRename(sys.id, { isNew: true });
  }

  function deleteSelection() {
    if (!selection.size) return;
    checkpoint();
    const ids = selection;
    model.actors = model.actors.filter((n) => !ids.has(n.id));
    model.usecases = model.usecases.filter((n) => !ids.has(n.id));
    model.systems = model.systems.filter((s) => !ids.has(s.id));
    model.links = model.links.filter((l) => !ids.has(l.id) && !ids.has(l.from) && !ids.has(l.to));
    select([]);
    commit();
  }

  function duplicateSelection() {
    const nodes = [...model.actors, ...model.usecases].filter((n) => selection.has(n.id));
    const systems = model.systems.filter((s) => selection.has(s.id));
    if (!nodes.length && !systems.length) return;
    checkpoint();
    const offset = GRID * 4;
    const map = new Map();
    const fresh = [];
    for (const s of systems) {
      const copy = { ...s, id: nextId(model, 's'), x: s.x + offset, y: s.y + offset };
      model.systems.push(copy);
      fresh.push(copy.id);
    }
    for (const n of nodes) {
      const kind = nodeKind(model, n.id);
      const copy = { ...n, id: nextId(model, kind === 'actor' ? 'a' : 'u'), x: n.x + offset, y: n.y + offset };
      (kind === 'actor' ? model.actors : model.usecases).push(copy);
      map.set(n.id, copy.id);
      fresh.push(copy.id);
    }
    for (const l of [...model.links]) {
      if (map.has(l.from) && map.has(l.to)) addLink(model, map.get(l.from), map.get(l.to), l.type);
    }
    select(fresh);
    commit();
  }

  function nudge(dx, dy) {
    const nodes = [...model.actors, ...model.usecases].filter((n) => selection.has(n.id));
    const systems = model.systems.filter((s) => selection.has(s.id));
    if (!nodes.length && !systems.length) return;
    checkpoint();
    const moved = new Set();
    for (const s of systems) {
      for (const n of membersOf(model, s)) {
        if (!moved.has(n.id)) {
          n.x += dx;
          n.y += dy;
          moved.add(n.id);
        }
      }
      s.x += dx;
      s.y += dy;
    }
    for (const n of nodes) {
      if (moved.has(n.id)) continue;
      n.x += dx;
      n.y += dy;
    }
    commit();
  }

  function setLinkType(type) {
    const links = model.links.filter((l) => selection.has(l.id));
    if (!links.length) return false;
    checkpoint();
    for (const l of links) l.type = type;
    commit();
    return true;
  }

  function reverseLinks() {
    const links = model.links.filter((l) => selection.has(l.id));
    if (!links.length) return false;
    checkpoint();
    for (const l of links) [l.from, l.to] = [l.to, l.from];
    commit();
    return true;
  }

  function linkSelected() {
    const nodes = [...selection].filter((id) => nodeKind(model, id));
    if (nodes.length === 2) {
      checkpoint();
      const link = addLink(model, nodes[0], nodes[1]);
      select([link.id]);
      commit();
      return;
    }
    if (nodes.length === 1) {
      linkMode = { from: nodes[0] };
      render();
      return;
    }
    notify('Select one or two elements to link');
  }

  function finishLinkMode(targetId) {
    const from = linkMode.from;
    linkMode = null;
    linkTarget = null;
    if (!targetId || targetId === from || !nodeKind(model, targetId)) {
      render();
      return;
    }
    checkpoint();
    const link = addLink(model, from, targetId);
    select([link.id]);
    commit();
  }

  /** Tab: a new use case linked to the selected node. */
  function addLinked() {
    if (selection.size !== 1) return;
    const id = [...selection][0];
    const node = findNode(model, id);
    if (!node) return;
    const kind = nodeKind(model, id);
    const w = usecaseWidth('Use case');
    if (kind === 'actor') {
      const linked = model.links
        .filter((l) => l.type === 'association' && (l.from === id || l.to === id))
        .map((l) => findNode(model, l.from === id ? l.to : l.from))
        .filter((n) => n && nodeKind(model, n.id) === 'usecase');
      let x;
      let y;
      if (linked.length) {
        const last = linked.reduce((a, b) => (b.y > a.y ? b : a));
        x = last.x;
        y = last.y + USECASE_H + 24;
      } else {
        // Into the nearest system on the actor's side, if there is one.
        const sys = model.systems
          .slice()
          .sort((a, b) => Math.abs(a.x - node.x) - Math.abs(b.x - node.x))[0];
        const right = !sys || sys.x + sys.w / 2 >= node.x;
        x = sys ? (right ? sys.x + 32 + w / 2 : sys.x + sys.w - 32 - w / 2) : node.x + 200;
        y = sys ? Math.max(node.y, sys.y + 40 + USECASE_H / 2) : node.y;
        if (sys) {
          // The system grows to take it in rather than leaving it outside.
          const created = createNode('usecase', x, y, { link: { from: id, to: '$', type: 'association' }, rename: false });
          if (systemAt(model, created.x, created.y) !== sys) {
            fitSystemTo(model, sys, [created]);
            commit();
          }
          startRename(created.id, { isNew: true });
          return;
        }
      }
      createNode('usecase', x, y, { link: { from: id, to: '$', type: 'association' } });
    } else {
      const x = node.x + usecaseWidth(node.label) / 2 + 56 + w / 2;
      const before = systemAt(model, node.x, node.y);
      const created = createNode('usecase', x, node.y, { link: { from: id, to: '$', type: 'include' }, rename: false });
      if (before && systemAt(model, created.x, created.y) !== before) {
        fitSystemTo(model, before, [created]);
        commit();
      }
      startRename(created.id, { isNew: true });
    }
  }

  /** Enter: a sibling below the selected node, linked the same way. */
  function addSibling() {
    if (selection.size !== 1) return;
    const id = [...selection][0];
    const node = findNode(model, id);
    if (!node) return;
    const kind = nodeKind(model, id);
    if (kind === 'actor') {
      createNode('actor', node.x, node.y + ACTOR_H + 24);
      return;
    }
    const sys = systemAt(model, node.x, node.y);
    const created = createNode('usecase', node.x, node.y + USECASE_H + 24, { rename: false });
    // Same parents: actors associated with it, and use cases including it.
    for (const l of model.links.filter((l) => l.from === id || l.to === id)) {
      const other = l.from === id ? l.to : l.from;
      if (l.type === 'association' && nodeKind(model, other) === 'actor') addLink(model, other, created.id, 'association');
      if (l.type === 'include' && l.to === id) addLink(model, l.from, created.id, 'include');
      if (l.type === 'extend' && l.to === id) addLink(model, created.id, l.to, 'extend');
    }
    if (sys && systemAt(model, created.x, created.y) !== sys) fitSystemTo(model, sys, [created]);
    commit();
    startRename(created.id, { isNew: true });
  }

  // --- rename -------------------------------------------------------------------------

  function renameTarget(id) {
    return findNode(model, id) || model.systems.find((s) => s.id === id) || null;
  }

  function positionRename() {
    const item = renameTarget(renaming.id);
    if (!item) return;
    const kind = nodeKind(model, item.id);
    const fontSize = Math.max(11, Math.min(20, 13 * view.k));
    renameInput.style.fontSize = fontSize + 'px';
    if (kind) {
      const b = nodeBox(model, item);
      const width = Math.max(160, b.w * view.k);
      const cy = kind === 'actor' ? item.y + 35 : item.y;
      const p = toScreen(item.x, cy);
      renameInput.style.width = width + 'px';
      renameInput.style.left = p.x - width / 2 + 'px';
      renameInput.style.top = p.y - 15 + 'px';
      renameInput.style.textAlign = 'center';
    } else {
      const p = toScreen(item.x + 8, item.y + 6);
      renameInput.style.width = Math.max(180, Math.min(item.w * view.k - 16, 320)) + 'px';
      renameInput.style.left = p.x + 'px';
      renameInput.style.top = p.y + 'px';
      renameInput.style.textAlign = 'left';
    }
  }

  function startRename(id, { isNew = false } = {}) {
    const item = renameTarget(id);
    if (!item) return;
    renaming = { id, isNew, original: item.label };
    renameInput.value = item.label;
    renameInput.hidden = false;
    positionRename();
    render();
    renameInput.focus();
    renameInput.select();
  }

  function endRename(save) {
    if (!renaming) return;
    const { id, isNew, original } = renaming;
    renaming = null;
    renameInput.hidden = true;
    const item = renameTarget(id);
    const text = renameInput.value.replace(/\s+/g, ' ').trim();
    if (item) {
      if (!save && isNew) {
        // Escape on something just created takes the creation back.
        model = undoStack.pop() || model;
        pruneSelection();
        commit();
      } else if (save && text && text !== original) {
        if (!isNew) checkpoint();
        item.label = text;
        if (nodeKind(model, id)) growSystemsFor([item]);
        commit();
      } else {
        render();
      }
    }
    stage.focus({ preventScroll: true });
  }

  renameInput.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') {
      e.preventDefault();
      endRename(true);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      endRename(false);
    } else if (e.key === 'Tab') {
      // Commit and chain straight into the next one.
      e.preventDefault();
      endRename(true);
      addLinked();
    }
  });
  renameInput.addEventListener('blur', () => {
    if (renaming) endRename(true);
  });

  // --- quick add ------------------------------------------------------------------------

  function openQuick() {
    quickForm.hidden = false;
    quickResult.textContent = '';
    emptyState.hidden = true;
    quickInput.focus();
    quickInput.select();
  }

  function closeQuick() {
    quickForm.hidden = true;
    render();
    stage.focus({ preventScroll: true });
  }

  quickForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = quickInput.value.trim();
    if (!text) return;
    const selectedSystem = model.systems.find((s) => selection.has(s.id));
    const defaultSystem = selectedSystem ? selectedSystem.id : model.systems.length === 1 ? model.systems[0].id : null;
    const before = new Set([...model.actors, ...model.usecases].map((n) => n.id));
    const wasEmpty = before.size === 0;
    checkpoint();
    const result = applyQuickAdd(model, text, { defaultSystem });
    // A first batch is laid out properly; later ones slot in around what the
    // user has already arranged.
    if (wasEmpty && !result.error) tidy(model);
    if (result.error) {
      undoStack.pop();
      quickResult.textContent = result.error;
      return;
    }
    const parts = [];
    if (result.actors) parts.push(result.actors + (result.actors === 1 ? ' actor' : ' actors'));
    if (result.usecases) parts.push(result.usecases + (result.usecases === 1 ? ' use case' : ' use cases'));
    if (result.systems) parts.push(result.systems + (result.systems === 1 ? ' system' : ' systems'));
    if (result.links) parts.push(result.links + (result.links === 1 ? ' link' : ' links'));
    if (!parts.length) {
      undoStack.pop();
      quickResult.textContent = 'Nothing new — all of that is already in the diagram.';
      return;
    }
    quickResult.textContent = 'Added ' + parts.join(' · ');
    quickInput.value = '';
    const fresh = [...model.actors, ...model.usecases].filter((n) => !before.has(n.id));
    select(fresh.map((n) => n.id));
    commit();
    const r = stageRect();
    const offscreen = fresh.some((n) => {
      const p = toScreen(n.x, n.y);
      return p.x < 0 || p.y < 0 || p.x > r.width || p.y > r.height;
    });
    if (offscreen || wasEmpty) fitView();
  });

  quickInput.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') {
      e.preventDefault();
      closeQuick();
    }
  });

  // --- help -----------------------------------------------------------------------------

  function toggleHelp(force) {
    const show = force ?? helpPanel.hidden;
    helpPanel.hidden = !show;
    rail.querySelector('[data-action="help"]').classList.toggle('is-on', show);
  }
  helpPanel.querySelector('.ve-help-close').addEventListener('click', () => {
    toggleHelp(false);
    stage.focus({ preventScroll: true });
  });

  // --- actions ----------------------------------------------------------------------------

  function runAction(action) {
    if (action === 'link') linkSelected();
    else if (action === 'quick') openQuick();
    else if (action === 'tidy') {
      if (!model.actors.length && !model.usecases.length) return;
      checkpoint();
      tidy(model);
      commit();
      fitView();
      notify('Layout tidied — Ctrl+Z to undo');
    } else if (action === 'fit') fitView();
    else if (action === 'help') toggleHelp();
  }

  rail.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    runAction(btn.dataset.action);
    if (btn.dataset.action !== 'quick') stage.focus({ preventScroll: true });
  });

  status.addEventListener('click', (e) => {
    const chip = e.target.closest('[data-link-type]');
    if (chip) setLinkType(chip.dataset.linkType);
    const action = e.target.closest('[data-action]');
    if (action) runAction(action.dataset.action);
    stage.focus({ preventScroll: true });
  });

  // --- palette drag ---------------------------------------------------------------------

  rail.addEventListener('pointerdown', (e) => {
    const item = e.target.closest('[data-palette]');
    if (!item || e.button !== 0) return;
    e.preventDefault();
    const kind = item.dataset.palette;
    const start = { x: e.clientX, y: e.clientY };
    let ghost = null;
    let dragging = false;

    const move = (ev) => {
      if (!dragging && Math.hypot(ev.clientX - start.x, ev.clientY - start.y) > DRAG_THRESHOLD) {
        dragging = true;
        ghost = document.createElement('div');
        ghost.className = 've-ghost ve-ghost-' + kind;
        ghost.innerHTML = ICONS[kind] + `<span>${PALETTE.find((p) => p.kind === kind).label}</span>`;
        document.body.appendChild(ghost);
      }
      if (!dragging) return;
      ghost.style.transform = `translate(${ev.clientX}px, ${ev.clientY}px)`;
      const r = stageRect();
      const over = ev.clientX >= r.left && ev.clientX <= r.right && ev.clientY >= r.top && ev.clientY <= r.bottom;
      stage.classList.toggle('is-drop-target', over);
      ghost.classList.toggle('is-over', over);
    };
    const up = (ev) => {
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', up);
      document.removeEventListener('pointercancel', up);
      stage.classList.remove('is-drop-target');
      if (ghost) ghost.remove();
      if (ev.type === 'pointercancel') return;
      const r = stageRect();
      const over = ev.clientX >= r.left && ev.clientX <= r.right && ev.clientY >= r.top && ev.clientY <= r.bottom;
      if (dragging && !over) return;
      const at = dragging ? toWorld(ev.clientX, ev.clientY) : centerWorld();
      if (kind === 'system') createSystem(at.x - 160, at.y - 24);
      else createNode(kind, at.x, at.y);
    };
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', up);
    document.addEventListener('pointercancel', up);
  });

  // --- canvas pointer --------------------------------------------------------------------

  function hitInfo(target) {
    const el = target.closest('[data-id]');
    if (!el || !svg.contains(el)) return null;
    return {
      id: el.dataset.id,
      kind: el.dataset.kind,
      handle: !!target.closest('[data-handle]'),
      resize: !!target.closest('[data-resize]'),
      grip: target.classList.contains('ve-system-grip') || target.classList.contains('ve-system-title') || target.classList.contains('ve-system-hit'),
    };
  }

  function nodeUnder(clientX, clientY) {
    const el = document.elementFromPoint(clientX, clientY);
    const g = el && el.closest('[data-kind="actor"], [data-kind="usecase"]');
    return g && svg.contains(g) ? g.dataset.id : null;
  }

  svg.addEventListener('pointerdown', (e) => {
    if (renaming) endRename(true);
    stage.focus({ preventScroll: true });
    if (!helpPanel.hidden && e.button === 0) toggleHelp(false);
    const w = toWorld(e.clientX, e.clientY);

    if (e.button === 1 || (e.button === 0 && spaceDown)) {
      e.preventDefault();
      interaction = { type: 'pan', sx: e.clientX, sy: e.clientY, vx: view.x, vy: view.y };
      svg.setPointerCapture(e.pointerId);
      stage.classList.add('is-panning');
      return;
    }
    if (e.button !== 0) return;
    e.preventDefault();

    const hit = hitInfo(e.target);

    if (linkMode) {
      finishLinkMode(hit && (hit.kind === 'actor' || hit.kind === 'usecase') ? hit.id : null);
      return;
    }

    // Our own double-click: the elements are redrawn between clicks, so the
    // browser's dblclick cannot be relied on.
    const now = performance.now();
    const clickId = hit ? hit.id : '$bg';
    const isDouble = lastClick.id === clickId && now - lastClick.time < DOUBLE_CLICK_MS;
    lastClick = { id: clickId, time: now };
    if (isDouble && !hit?.handle && !hit?.resize) {
      lastClick = { id: null, time: 0 };
      if (hit && hit.kind !== 'link') startRename(hit.id);
      else if (!hit) createNode('usecase', w.x, w.y);
      return;
    }

    if (hit && hit.handle) {
      interaction = { type: 'link', from: hit.id, to: w };
      svg.setPointerCapture(e.pointerId);
      return;
    }

    if (hit && hit.resize) {
      const sys = model.systems.find((s) => s.id === hit.id);
      interaction = { type: 'resize', sys, start: w, w: sys.w, h: sys.h, snapshot: cloneModel(model), moved: false };
      svg.setPointerCapture(e.pointerId);
      return;
    }

    if (hit) {
      if (e.shiftKey || e.ctrlKey || e.metaKey) {
        const next = new Set(selection);
        if (next.has(hit.id)) next.delete(hit.id);
        else next.add(hit.id);
        select(next);
      } else if (!selection.has(hit.id)) {
        select([hit.id]);
      }
      render();
      if (hit.kind === 'link' || !selection.has(hit.id)) return;

      // Moving: systems carry whatever sits inside them.
      const origins = new Map();
      for (const s of model.systems.filter((s) => selection.has(s.id))) {
        origins.set(s.id, { item: s, x: s.x, y: s.y });
        for (const n of membersOf(model, s)) origins.set(n.id, { item: n, x: n.x, y: n.y });
        for (const inner of model.systems) {
          if (inner !== s && inner.x >= s.x && inner.y >= s.y && inner.x + inner.w <= s.x + s.w && inner.y + inner.h <= s.y + s.h) {
            origins.set(inner.id, { item: inner, x: inner.x, y: inner.y });
          }
        }
      }
      for (const n of [...model.actors, ...model.usecases].filter((n) => selection.has(n.id))) {
        origins.set(n.id, { item: n, x: n.x, y: n.y });
      }
      const plain = !(e.shiftKey || e.ctrlKey || e.metaKey);
      interaction = { type: 'move', start: w, origins, snapshot: cloneModel(model), moved: false, clicked: hit.id, plain };
      svg.setPointerCapture(e.pointerId);
      return;
    }

    // Empty canvas: marquee selection.
    const additive = e.shiftKey || e.ctrlKey || e.metaKey;
    if (!additive) select([]);
    interaction = { type: 'marquee', a: w, b: w, base: new Set(selection), additive };
    svg.setPointerCapture(e.pointerId);
    render();
  });

  svg.addEventListener('pointermove', (e) => {
    const r = stageRect();
    pointer = { x: e.clientX - r.left, y: e.clientY - r.top, inside: true };

    if (!interaction) {
      const hit = hitInfo(e.target);
      const next = hit ? hit.id : null;
      if (linkMode) {
        const t = hit && (hit.kind === 'actor' || hit.kind === 'usecase') && hit.id !== linkMode.from ? hit.id : null;
        if (t !== linkTarget) {
          linkTarget = t;
          render();
        } else renderOverlayOnly();
        return;
      }
      if (next !== hoverId) {
        hoverId = next;
        render();
      }
      return;
    }

    const w = toWorld(e.clientX, e.clientY);
    const it = interaction;

    if (it.type === 'pan') {
      view.x = it.vx + (e.clientX - it.sx);
      view.y = it.vy + (e.clientY - it.sy);
      applyView();
      return;
    }

    if (it.type === 'move') {
      const dx = w.x - it.start.x;
      const dy = w.y - it.start.y;
      if (!it.moved && Math.hypot(dx * view.k, dy * view.k) < DRAG_THRESHOLD) return;
      it.moved = true;
      for (const o of it.origins.values()) {
        o.item.x = e.altKey ? o.x + dx : snap(o.x + dx);
        o.item.y = e.altKey ? o.y + dy : snap(o.y + dy);
      }
      stage.classList.add('is-dragging');
      render();
      return;
    }

    if (it.type === 'resize') {
      it.moved = true;
      const nw = it.w + (w.x - it.start.x);
      const nh = it.h + (w.y - it.start.y);
      it.sys.w = Math.max(160, e.altKey ? nw : snap(nw));
      it.sys.h = Math.max(96, e.altKey ? nh : snap(nh));
      render();
      return;
    }

    if (it.type === 'link') {
      it.to = w;
      const t = nodeUnder(e.clientX, e.clientY);
      linkTarget = t && t !== it.from ? t : null;
      render();
      return;
    }

    if (it.type === 'marquee') {
      it.b = w;
      const x1 = Math.min(it.a.x, w.x);
      const y1 = Math.min(it.a.y, w.y);
      const x2 = Math.max(it.a.x, w.x);
      const y2 = Math.max(it.a.y, w.y);
      const inside = [...model.actors, ...model.usecases]
        .filter((n) => n.x >= x1 && n.x <= x2 && n.y >= y1 && n.y <= y2)
        .map((n) => n.id);
      const systems = model.systems
        .filter((s) => s.x >= x1 && s.y >= y1 && s.x + s.w <= x2 && s.y + s.h <= y2)
        .map((s) => s.id);
      selection = new Set([...(it.additive ? it.base : []), ...inside, ...systems]);
      render();
    }
  });

  function endInteraction(e) {
    const it = interaction;
    interaction = null;
    stage.classList.remove('is-panning', 'is-dragging');
    if (!it) return;
    try {
      svg.releasePointerCapture(e.pointerId);
    } catch {
      // Capture is already gone when the pointer left the window.
    }

    if (it.type === 'move' && it.moved) {
      undoStack.push(it.snapshot);
      redoStack = [];
      const moved = [...it.origins.values()].map((o) => o.item).filter((item) => nodeKind(model, item.id));
      const movedSystems = new Set([...it.origins.keys()].filter((id) => model.systems.some((s) => s.id === id)));
      // Nodes dropped half outside a system pull its edge along.
      for (const n of moved) {
        const sys = systemAt(model, n.x, n.y);
        if (sys && !movedSystems.has(sys.id)) fitSystemTo(model, sys, [n]);
      }
      commit();
      return;
    }

    if (it.type === 'move' && it.plain && selection.size > 1) {
      // A plain click inside a multi-selection narrows it to that element.
      select([it.clicked]);
    }

    if (it.type === 'resize' && it.moved) {
      undoStack.push(it.snapshot);
      redoStack = [];
      commit();
      return;
    }

    if (it.type === 'link') {
      const target = linkTarget;
      linkTarget = null;
      if (e.type === 'pointercancel') {
        render();
        return;
      }
      if (target) {
        checkpoint();
        const link = addLink(model, it.from, target);
        select([link.id]);
        commit();
      } else {
        const from = findNode(model, it.from);
        const dist = from ? Math.hypot((it.to.x - from.x) * view.k, (it.to.y - from.y) * view.k) : 0;
        if (from && dist > 60) {
          // Dropped on empty canvas: a new use case right there, linked.
          const type = nodeKind(model, it.from) === 'actor' ? 'association' : 'include';
          createNode('usecase', it.to.x, it.to.y, { link: { from: it.from, to: '$', type } });
        } else {
          render();
        }
      }
      return;
    }

    render();
  }

  svg.addEventListener('pointerup', endInteraction);
  svg.addEventListener('pointercancel', endInteraction);

  svg.addEventListener('pointerleave', () => {
    pointer.inside = false;
    if (!interaction && hoverId) {
      hoverId = null;
      render();
    }
  });

  svg.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) {
        const r = stageRect();
        zoomAt(Math.exp(-e.deltaY * 0.0015), e.clientX - r.left, e.clientY - r.top);
        return;
      }
      view.x -= e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX;
      view.y -= e.shiftKey && !e.deltaX ? 0 : e.deltaY;
      applyView();
      if (renaming) positionRename();
    },
    { passive: false }
  );

  svg.addEventListener('contextmenu', (e) => e.preventDefault());

  // --- keyboard -----------------------------------------------------------------------------

  stage.addEventListener('keydown', (e) => {
    if (e.target !== stage) return;
    const mod = isMac ? e.metaKey : e.ctrlKey;
    const key = e.key;
    const lower = key.length === 1 ? key.toLowerCase() : key;

    if (mod && !e.altKey) {
      if (lower === 'z' && !e.shiftKey) {
        e.preventDefault();
        undo();
      } else if ((lower === 'z' && e.shiftKey) || lower === 'y') {
        e.preventDefault();
        redo();
      } else if (lower === 'd') {
        e.preventDefault();
        duplicateSelection();
      } else if (lower === 'a') {
        e.preventDefault();
        select([...model.systems, ...model.actors, ...model.usecases].map((x) => x.id));
        render();
      }
      return;
    }
    if (e.altKey || e.ctrlKey || e.metaKey) return;

    if (key === ' ') {
      e.preventDefault();
      if (!spaceDown) {
        spaceDown = true;
        stage.classList.add('is-pan-ready');
      }
      return;
    }

    if (key === 'Escape') {
      if (linkMode) {
        linkMode = null;
        linkTarget = null;
      } else if (!helpPanel.hidden) toggleHelp(false);
      else select([]);
      render();
      return;
    }

    if (key === 'Delete' || key === 'Backspace') {
      e.preventDefault();
      deleteSelection();
      return;
    }

    if (key.startsWith('Arrow')) {
      e.preventDefault();
      const step = e.shiftKey ? GRID * 4 : GRID;
      const dx = key === 'ArrowLeft' ? -step : key === 'ArrowRight' ? step : 0;
      const dy = key === 'ArrowUp' ? -step : key === 'ArrowDown' ? step : 0;
      nudge(dx, dy);
      return;
    }

    if (key === 'Tab') {
      if (selection.size === 1 && nodeKind(model, [...selection][0])) {
        e.preventDefault();
        addLinked();
      }
      return;
    }

    if (key === 'Enter') {
      if (selection.size === 1) {
        e.preventDefault();
        const id = [...selection][0];
        if (nodeKind(model, id)) addSibling();
        else if (model.systems.some((s) => s.id === id)) startRename(id);
      }
      return;
    }

    if (key === 'F2') {
      e.preventDefault();
      const id = [...selection].find((x) => !model.links.some((l) => l.id === x));
      if (id) startRename(id);
      return;
    }

    if (key === '?') {
      e.preventDefault();
      toggleHelp();
      return;
    }
    if (key === '/') {
      e.preventDefault();
      openQuick();
      return;
    }

    if (/^[1-4]$/.test(key)) {
      if (setLinkType(LINK_TYPES[Number(key) - 1])) e.preventDefault();
      return;
    }

    const at = () => insertionPoint();
    switch (lower) {
      case 'a':
        e.preventDefault();
        if (e.shiftKey) runAction('tidy');
        else {
          const p = at();
          createNode('actor', p.x, p.y);
        }
        break;
      case 'u': {
        e.preventDefault();
        const p = at();
        createNode('usecase', p.x, p.y);
        break;
      }
      case 's': {
        e.preventDefault();
        const wrap = [...model.actors, ...model.usecases].filter((n) => selection.has(n.id));
        if (wrap.length) createSystem(0, 0, 0, 0, { wrap });
        else {
          const p = at();
          createSystem(p.x - 160, p.y - 24);
        }
        break;
      }
      case 'l':
        e.preventDefault();
        linkSelected();
        break;
      case 'r':
        if (reverseLinks()) e.preventDefault();
        break;
      case 'f':
        e.preventDefault();
        fitView();
        break;
      case '=':
      case '+':
      case '-': {
        e.preventDefault();
        const r = stageRect();
        zoomAt(lower === '-' ? 1 / 1.2 : 1.2, r.width / 2, r.height / 2);
        break;
      }
      default:
        break;
    }
  });

  stage.addEventListener('keyup', (e) => {
    if (e.key === ' ') {
      spaceDown = false;
      stage.classList.remove('is-pan-ready');
    }
  });

  stage.addEventListener('blur', () => {
    spaceDown = false;
    stage.classList.remove('is-pan-ready');
  });

  new ResizeObserver(() => {
    if (!visible) return;
    if (pendingFit) fitView();
    else applyView();
  }).observe(stage);

  // --- public API -----------------------------------------------------------------------------

  return {
    /** Replace the diagram (a document was opened or reloaded). */
    load(next, { keepView = false } = {}) {
      model = cloneModel(next);
      undoStack = [];
      redoStack = [];
      selection = new Set();
      linkMode = null;
      linkTarget = null;
      hoverId = null;
      if (renaming) {
        renaming = null;
        renameInput.hidden = true;
      }
      render();
      if (!keepView || pendingFit) fitView();
    },

    show() {
      visible = true;
      root.hidden = false;
      if (pendingFit) fitView();
      else applyView();
    },

    hide() {
      visible = false;
      if (renaming) endRename(true);
      if (!quickForm.hidden) quickForm.hidden = true;
      toggleHelp(false);
    },

    focus() {
      stage.focus({ preventScroll: true });
    },

    isEditingText() {
      return !!renaming || !quickForm.hidden;
    },
  };
}
