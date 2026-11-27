// Use case diagram model for the visual editor, and its round trip to Mermaid.
//
// Mermaid has no use case diagram type, so the model is written out as a
// flowchart: actors are image nodes carrying a stick figure, use cases are
// pill-shaped nodes, systems are subgraphs. Canvas positions ride along in a
// `%% @visual` comment, which Mermaid ignores. Only documents carrying that
// comment are treated as use case diagrams, so ordinary flowcharts are never
// taken over by the visual editor.

export const LINK_TYPES = ['association', 'include', 'extend', 'generalization'];

export const LINK_LABELS = {
  association: 'Association',
  include: 'Include',
  extend: 'Extend',
  generalization: 'Generalization',
};

const HEADER = '%% Use case diagram · edit it in the Visual tab (Alt+V)';
const MARKER = '%% @visual ';
const HINTS = '  %% layout hints for the preview';

// Mermaid paints a grey box behind image-node labels, and sizes the diagram
// by the 28px figure rather than its wider label, clipping long actor names at
// the edge. Frontmatter is the only per-diagram way to fix both.
const FRONTMATTER = [
  '---',
  'config:',
  '  flowchart:',
  '    diagramPadding: 48',
  '  themeCSS: ".image-shape p, .image-shape .labelBkg { background-color: transparent; } .image-shape .label rect { opacity: 0; }"',
  '---',
];

export const GRID = 8;
export const USECASE_H = 48;
export const ACTOR_W = 64;
export const ACTOR_H = 100;
const SYSTEM_PAD = 32;
const SYSTEM_TITLE = 40;
const ROW_GAP = 24;
const COL_GAP = 56;

// Kept tiny and URL-encoded rather than base64, so the generated code stays
// readable. `#` must be escaped inside a data URI.
const ACTOR_IMG =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 40 80' fill='none' stroke='%23334155' stroke-width='2.5' stroke-linecap='round'%3E%3Ccircle cx='20' cy='12' r='9'/%3E%3Cpath d='M20 21v30M4 32h32M20 51 7 76M20 51l13 25'/%3E%3C/svg%3E";

export function emptyModel() {
  return { actors: [], usecases: [], systems: [], links: [], extra: [], frontmatter: null };
}

/** Whether an unplaced actor belongs on the right: it only talks to use cases right of centre. */
function actorOnRight(model, actor) {
  const placed = model.usecases.filter((n) => n.x != null);
  if (!placed.length) return false;
  const related = model.links
    .filter((l) => l.from === actor.id || l.to === actor.id)
    .map((l) => findNode(model, l.from === actor.id ? l.to : l.from))
    .filter((n) => n && n.x != null && nodeKind(model, n.id) === 'usecase');
  if (!related.length) return false;
  const xs = placed.map((n) => n.x);
  const mid = (Math.min(...xs) + Math.max(...xs)) / 2;
  return related.every((n) => n.x > mid);
}

// --- ids and lookup -----------------------------------------------------------

export function nextId(model, prefix) {
  let max = 0;
  const all = [...model.actors, ...model.usecases, ...model.systems, ...model.links];
  for (const item of all) {
    const m = new RegExp('^' + prefix + '(\\d+)$').exec(item.id);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return prefix + (max + 1);
}

export function findNode(model, id) {
  return model.actors.find((n) => n.id === id) || model.usecases.find((n) => n.id === id) || null;
}

export function nodeKind(model, id) {
  if (model.actors.some((n) => n.id === id)) return 'actor';
  if (model.usecases.some((n) => n.id === id)) return 'usecase';
  return null;
}

/** The link type a new connection between two nodes most likely wants. */
export function inferLinkType(model, from, to) {
  const a = nodeKind(model, from);
  const b = nodeKind(model, to);
  if (a === 'usecase' && b === 'usecase') return 'include';
  if (a === 'actor' && b === 'actor') return 'generalization';
  return 'association';
}

export function addLink(model, from, to, type) {
  if (from === to) return null;
  const existing = model.links.find(
    (l) =>
      (l.from === from && l.to === to) ||
      (l.type === 'association' && l.from === to && l.to === from)
  );
  if (existing) return existing;
  const link = { id: nextId(model, 'l'), from, to, type: type || inferLinkType(model, from, to) };
  model.links.push(link);
  return link;
}

// --- geometry -----------------------------------------------------------------

let measureCtx = null;

/** Width of a label in the canvas font; falls back to an estimate off-DOM. */
export function measureLabel(text, font = '500 13px Inter, ui-sans-serif, system-ui, sans-serif') {
  if (typeof document !== 'undefined') {
    if (!measureCtx) measureCtx = document.createElement('canvas').getContext('2d');
    measureCtx.font = font;
    return measureCtx.measureText(text || ' ').width;
  }
  return (text || ' ').length * 7.2;
}

export function usecaseWidth(label) {
  return Math.round(Math.min(340, Math.max(120, measureLabel(label) + 56)));
}

export function actorWidth(label) {
  return Math.round(Math.max(ACTOR_W, measureLabel(label) + 16));
}

/** Axis-aligned box of a node, around its centre. */
export function nodeBox(model, node) {
  const kind = nodeKind(model, node.id);
  const w = kind === 'actor' ? actorWidth(node.label) : usecaseWidth(node.label);
  const h = kind === 'actor' ? ACTOR_H : USECASE_H;
  return { x: node.x - w / 2, y: node.y - h / 2, w, h };
}

export function snap(v) {
  return Math.round(v / GRID) * GRID;
}

function contains(sys, x, y) {
  return x >= sys.x && x <= sys.x + sys.w && y >= sys.y && y <= sys.y + sys.h;
}

/** The innermost system whose box holds the point, or null. */
export function systemAt(model, x, y) {
  let best = null;
  for (const sys of model.systems) {
    if (!contains(sys, x, y)) continue;
    if (!best || sys.w * sys.h < best.w * best.h) best = sys;
  }
  return best;
}

/** Nodes whose centre sits inside the system — membership is geometric. */
export function membersOf(model, sys) {
  return [...model.actors, ...model.usecases].filter((n) => systemAt(model, n.x, n.y) === sys);
}

/** Grow a system so every node placed in it fits with padding. */
export function fitSystemTo(model, sys, nodes) {
  for (const n of nodes) {
    const b = nodeBox(model, n);
    const right = b.x + b.w + SYSTEM_PAD;
    const bottom = b.y + b.h + SYSTEM_PAD;
    const left = b.x - SYSTEM_PAD;
    const top = b.y - SYSTEM_TITLE;
    if (left < sys.x) {
      sys.w += sys.x - left;
      sys.x = left;
    }
    if (top < sys.y) {
      sys.h += sys.y - top;
      sys.y = top;
    }
    if (right > sys.x + sys.w) sys.w = right - sys.x;
    if (bottom > sys.y + sys.h) sys.h = bottom - sys.y;
  }
  sys.x = snap(sys.x);
  sys.y = snap(sys.y);
  sys.w = snap(sys.w);
  sys.h = snap(sys.h);
}

// --- placement ----------------------------------------------------------------

function overlaps(model, x, y, w, h, ignore) {
  for (const n of [...model.actors, ...model.usecases]) {
    if (n === ignore || n.x == null) continue;
    const b = nodeBox(model, n);
    if (x < b.x + b.w + 12 && x + w + 12 > b.x && y < b.y + b.h + 12 && y + h + 12 > b.y) return true;
  }
  return false;
}

/** Move a node down (then right) until it no longer overlaps another one. */
export function settle(model, node) {
  const b = nodeBox(model, node);
  let { x, y } = node;
  for (let i = 0; i < 80; i++) {
    if (!overlaps(model, x - b.w / 2, y - b.h / 2, b.w, b.h, node)) break;
    y += GRID * 2;
    if (i === 40) {
      x += b.w + COL_GAP;
      y = node.y;
    }
  }
  node.x = snap(x);
  node.y = snap(y);
}

function lowestIn(model, nodes) {
  let bottom = -Infinity;
  for (const n of nodes) {
    if (n.x == null) continue;
    const b = nodeBox(model, n);
    bottom = Math.max(bottom, b.y + b.h);
  }
  return bottom;
}

/**
 * Give coordinates to nodes and systems that have none: new nodes from the
 * quick-add bar, and anything in hand-written code without a layout comment.
 * Placed use cases join the system they were assigned to (`node.sys`).
 */
export function placeMissing(model) {
  const missingSystems = model.systems.filter((s) => s.x == null);
  const missingActors = model.actors.filter((n) => n.x == null);
  const missingUsecases = model.usecases.filter((n) => n.x == null);
  if (!missingSystems.length && !missingActors.length && !missingUsecases.length) return;

  // Systems without a box are stacked below whatever already has one.
  let stackY = 0;
  for (const s of model.systems) if (s.x != null) stackY = Math.max(stackY, s.y + s.h + 48);
  for (const s of missingSystems) {
    s.x = 200;
    s.y = stackY;
    s.w = 320;
    s.h = 160;
    stackY += s.h + 48;
  }

  for (const uc of missingUsecases) {
    const sys = uc.sys ? model.systems.find((s) => s.id === uc.sys) : null;
    // Prefer the column of a related use case, so included ones line up.
    const partner = model.links
      .filter((l) => l.from === uc.id || l.to === uc.id)
      .map((l) => findNode(model, l.from === uc.id ? l.to : l.from))
      .find((n) => n && n.x != null && nodeKind(model, n.id) === 'usecase');
    const w = usecaseWidth(uc.label);
    if (sys) {
      const members = membersOf(model, sys).filter((n) => nodeKind(model, n.id) === 'usecase');
      const bottom = lowestIn(model, members);
      uc.x = partner
        ? partner.x + usecaseWidth(partner.label) / 2 + COL_GAP + w / 2
        : sys.x + SYSTEM_PAD + w / 2;
      uc.y = partner ? partner.y : bottom > -Infinity ? bottom + ROW_GAP + USECASE_H / 2 : sys.y + SYSTEM_TITLE + USECASE_H / 2;
      settle(model, uc);
      fitSystemTo(model, sys, [uc]);
    } else {
      const bottom = lowestIn(model, model.usecases);
      uc.x = partner ? partner.x + usecaseWidth(partner.label) / 2 + COL_GAP + w / 2 : 360;
      uc.y = partner ? partner.y : bottom > -Infinity ? bottom + ROW_GAP + USECASE_H / 2 : 80;
      settle(model, uc);
    }
    delete uc.sys;
  }

  // Actors go in a column left of the leftmost system, level with the use
  // cases they talk to.
  const placedUsecases = model.usecases.filter((n) => n.x != null);
  const left = Math.min(...model.systems.map((s) => s.x), ...placedUsecases.map((n) => nodeBox(model, n).x), 360);
  const right = Math.max(
    ...model.systems.map((s) => s.x + s.w),
    ...placedUsecases.map((n) => nodeBox(model, n).x + nodeBox(model, n).w),
    left + 320
  );
  for (const actor of missingActors) {
    const related = model.links
      .filter((l) => l.from === actor.id || l.to === actor.id)
      .map((l) => findNode(model, l.from === actor.id ? l.to : l.from))
      .filter((n) => n && n.x != null && nodeKind(model, n.id) === 'usecase');
    actor.x = actorOnRight(model, actor) ? right + 120 : left - 120;
    actor.y = related.length ? related.reduce((sum, n) => sum + n.y, 0) / related.length : 80;
    settle(model, actor);
  }
}

/**
 * Tidy everything: use cases in columns per system (included / extending ones
 * to the right of their base), systems stacked, actors beside what they use.
 * Actors already on the right-hand side of their use cases stay on the right.
 */
export function tidy(model) {
  const usecaseIds = new Set(model.usecases.map((n) => n.id));
  const actorIds = new Set(model.actors.map((n) => n.id));

  // Depth: 0 for use cases an actor talks to, +1 per include/extend hop.
  const depth = new Map();
  const queue = [];
  // Roots are the base use cases: nothing includes them and they extend
  // nothing. Included and extending ones go in columns to their right.
  for (const uc of model.usecases) {
    const incoming = model.links.some(
      (l) => (l.type === 'include' && l.to === uc.id) || (l.type === 'extend' && l.from === uc.id)
    );
    if (!incoming) {
      depth.set(uc.id, 0);
      queue.push(uc.id);
    }
  }
  while (queue.length) {
    const id = queue.shift();
    const d = depth.get(id);
    for (const l of model.links) {
      let next = null;
      if (l.type === 'include' && l.from === id) next = l.to;
      if (l.type === 'extend' && l.to === id) next = l.from;
      if (next && usecaseIds.has(next) && !depth.has(next) && d < 6) {
        depth.set(next, d + 1);
        queue.push(next);
      }
    }
  }
  for (const uc of model.usecases) if (!depth.has(uc.id)) depth.set(uc.id, 0);

  // Which system each use case belongs to, decided before anything moves.
  const home = new Map();
  for (const uc of model.usecases) {
    const sys = uc.x != null ? systemAt(model, uc.x, uc.y) : null;
    home.set(uc.id, sys ? sys.id : uc.sys || null);
  }

  // Actors keep their side.
  const side = new Map();
  for (const a of model.actors) {
    const related = model.links
      .filter((l) => l.from === a.id || l.to === a.id)
      .map((l) => findNode(model, l.from === a.id ? l.to : l.from))
      .filter((n) => n && n.x != null && usecaseIds.has(n.id));
    const avg = related.length ? related.reduce((s, n) => s + n.x, 0) / related.length : Infinity;
    // Unplaced actors that only reach included / extending use cases are
    // secondary actors, conventionally drawn on the right.
    const linked = model.links
      .filter((l) => l.type === 'association' && (l.from === a.id || l.to === a.id))
      .map((l) => (l.from === a.id ? l.to : l.from))
      .filter((id) => usecaseIds.has(id));
    const secondary = linked.length > 0 && linked.every((id) => depth.get(id) > 0);
    side.set(a.id, a.x != null ? (a.x > avg ? 'right' : 'left') : secondary ? 'right' : 'left');
  }

  // Order inside a column follows the vertical order of the actors that use
  // each case, then the previous position, so tidying does not shuffle much.
  const actorRank = new Map(
    [...model.actors].sort((a, b) => (a.y ?? 0) - (b.y ?? 0)).map((a, i) => [a.id, i])
  );
  function sortKey(uc) {
    const ranks = model.links
      .filter((l) => l.from === uc.id || l.to === uc.id)
      .map((l) => actorRank.get(l.from === uc.id ? l.to : l.from))
      .filter((r) => r != null);
    return [ranks.length ? Math.min(...ranks) : 999, uc.y ?? 0];
  }

  const groups = [...model.systems.map((s) => s.id), null];
  let y = 0;
  const startX = 200;
  for (const gid of groups) {
    const members = model.usecases.filter((uc) => home.get(uc.id) === gid);
    const sys = gid ? model.systems.find((s) => s.id === gid) : null;
    if (!members.length) {
      if (sys) {
        sys.x = startX;
        sys.y = y;
        sys.w = Math.max(sys.w || 0, 280);
        sys.h = 160;
        y += sys.h + 48;
      }
      continue;
    }
    const columns = [];
    for (const uc of members) {
      const d = depth.get(uc.id);
      (columns[d] = columns[d] || []).push(uc);
    }
    let x = startX + (sys ? SYSTEM_PAD : 0);
    let bottom = y;
    const top = y + (sys ? SYSTEM_TITLE : 0);
    for (const col of columns) {
      if (!col) continue;
      col.sort((a, b) => {
        const [ra, ya] = sortKey(a);
        const [rb, yb] = sortKey(b);
        return ra - rb || ya - yb;
      });
      const width = Math.max(...col.map((n) => usecaseWidth(n.label)));
      let cy = top;
      for (const uc of col) {
        uc.x = snap(x + width / 2);
        uc.y = snap(cy + USECASE_H / 2);
        cy += USECASE_H + ROW_GAP;
      }
      bottom = Math.max(bottom, cy - ROW_GAP);
      x += width + COL_GAP;
    }
    if (sys) {
      sys.x = startX;
      sys.y = y;
      sys.w = snap(x - COL_GAP + SYSTEM_PAD - startX);
      sys.h = snap(bottom + SYSTEM_PAD - y);
      y = sys.y + sys.h + 48;
    } else {
      y = bottom + 48;
    }
  }

  const right = Math.max(startX + 280, ...model.systems.map((s) => s.x + s.w), ...model.usecases.map((n) => n.x + usecaseWidth(n.label) / 2));
  const placed = { left: [], right: [] };
  const sortedActors = [...model.actors].sort((a, b) => (a.y ?? 0) - (b.y ?? 0));
  for (const a of sortedActors) {
    const related = model.links
      .filter((l) => l.from === a.id || l.to === a.id)
      .map((l) => findNode(model, l.from === a.id ? l.to : l.from))
      .filter((n) => n && usecaseIds.has(n.id));
    const s = side.get(a.id);
    a.x = s === 'right' ? right + 104 : startX - 104;
    let ay = related.length ? related.reduce((sum, n) => sum + n.y, 0) / related.length : 40;
    const prev = placed[s][placed[s].length - 1];
    if (prev != null && ay < prev + ACTOR_H + 24) ay = prev + ACTOR_H + 24;
    a.x = snap(a.x);
    a.y = snap(ay);
    placed[s].push(a.y);
  }
}

// --- quick add ----------------------------------------------------------------

function findByLabel(list, label) {
  const key = label.trim().toLowerCase();
  return list.find((n) => n.label.trim().toLowerCase() === key) || null;
}

/**
 * Apply quick-add statements, separated by `;` or new lines:
 *   Customer: Browse catalog, Checkout   actor linked to use cases
 *   Checkout +> Pay                      include
 *   Apply coupon ~> Checkout             extend
 *   Admin ^ User                         generalization
 *   [Online shop]                        system (new use cases go in it)
 *   @Admin / Refund order                lone actor / lone use case
 * Returns counts of what was added, or { error } when nothing parsed.
 */
export function applyQuickAdd(model, input, { defaultSystem = null } = {}) {
  const added = { actors: 0, usecases: 0, systems: 0, links: 0 };
  let currentSystem = defaultSystem;
  const statements = input.split(/[;\n]/).map((s) => s.trim()).filter(Boolean);
  if (!statements.length) return { error: 'Type something first.' };

  function actor(label) {
    label = label.replace(/^@/, '').trim();
    if (!label) return null;
    let n = findByLabel(model.actors, label);
    if (!n) {
      n = { id: nextId(model, 'a'), label, x: null, y: null };
      model.actors.push(n);
      added.actors++;
    }
    return n;
  }
  function usecase(label) {
    label = label.trim();
    if (!label) return null;
    let n = findByLabel(model.usecases, label);
    if (!n) {
      n = { id: nextId(model, 'u'), label, x: null, y: null, sys: currentSystem };
      model.usecases.push(n);
      added.usecases++;
    }
    return n;
  }
  function any(label, fallback) {
    const clean = label.trim();
    if (clean.startsWith('@')) return actor(clean);
    return findByLabel(model.actors, clean) || findByLabel(model.usecases, clean) || fallback(clean);
  }
  function link(from, to, type) {
    if (!from || !to) return;
    const before = model.links.length;
    addLink(model, from.id, to.id, type);
    if (model.links.length > before) added.links++;
  }

  for (const st of statements) {
    let m;
    if ((m = /^\[(.+)\]$/.exec(st))) {
      const label = m[1].trim();
      let sys = findByLabel(model.systems, label);
      if (!sys) {
        sys = { id: nextId(model, 's'), label, x: null, y: null, w: 0, h: 0 };
        model.systems.push(sys);
        added.systems++;
      }
      currentSystem = sys.id;
      continue;
    }
    if ((m = /^(.+?)\s*\+>\s*(.+)$/.exec(st))) {
      const base = any(m[1], usecase);
      for (const part of m[2].split(',')) link(base, any(part, usecase), 'include');
      continue;
    }
    if ((m = /^(.+?)\s*~>\s*(.+)$/.exec(st))) {
      const ext = any(m[1], usecase);
      for (const part of m[2].split(',')) link(ext, any(part, usecase), 'extend');
      continue;
    }
    if ((m = /^(.+?)\s*\^\s*(.+)$/.exec(st))) {
      const parent = any(m[2], actor);
      const make = nodeKind(model, parent.id) === 'actor' ? actor : usecase;
      for (const part of m[1].split(',')) link(any(part, make), parent, 'generalization');
      continue;
    }
    if ((m = /^(.+?)\s*:\s*(.*)$/.exec(st))) {
      const a = actor(m[1]);
      for (const part of m[2].split(',')) {
        if (part.trim()) link(a, usecase(part), 'association');
      }
      continue;
    }
    if (st.startsWith('@')) actor(st);
    else usecase(st);
  }

  placeMissing(model);
  return added;
}

// --- Mermaid output -------------------------------------------------------------

function escapeLabel(text) {
  return String(text).replace(/"/g, '#quot;').replace(/[\r\n]+/g, ' ');
}

function unescapeLabel(text) {
  return String(text).replace(/#quot;/g, '"').replace(/#34;/g, '"');
}

const round = (v) => Math.round(v);

/** An actor drawn right of every use case it is associated with. */
function actorDrawnRight(model, actor) {
  const related = model.links
    .filter((l) => l.type === 'association' && (l.from === actor.id || l.to === actor.id))
    .map((l) => findNode(model, l.from === actor.id ? l.to : l.from))
    .filter(Boolean);
  return related.length > 0 && related.every((n) => actor.x > n.x);
}

/** Write the model as Mermaid flowchart code with the layout comment. */
export function generateUseCase(model) {
  const lines = [...(model.frontmatter || FRONTMATTER), HEADER, 'flowchart LR'];
  if (model.actors.length) lines.push('  classDef ucActor fill:transparent,stroke:transparent');

  const byY = (a, b) => a.y - b.y || a.x - b.x;
  const membership = new Map();
  for (const n of [...model.actors, ...model.usecases]) {
    const sys = systemAt(model, n.x, n.y);
    membership.set(n.id, sys ? sys.id : null);
  }

  const declare = (n, indent) => {
    if (nodeKind(model, n.id) === 'actor') {
      return `${indent}${n.id}@{ img: "${ACTOR_IMG}", label: "${escapeLabel(n.label)}", pos: "b", w: 28, h: 56, constraint: "on" }`;
    }
    return `${indent}${n.id}(["${escapeLabel(n.label)}"])`;
  };

  const loose = [...model.actors, ...model.usecases].filter((n) => !membership.get(n.id)).sort(byY);
  for (const n of loose) lines.push(declare(n, '  '));

  for (const sys of [...model.systems].sort(byY)) {
    lines.push(`  subgraph ${sys.id} ["${escapeLabel(sys.label)}"]`);
    const members = [...model.actors, ...model.usecases].filter((n) => membership.get(n.id) === sys.id).sort(byY);
    for (const n of members) lines.push(declare(n, '    '));
    lines.push('  end');
  }

  if (model.actors.length) lines.push(`  class ${model.actors.map((a) => a.id).join(',')} ucActor`);

  for (const l of model.links) {
    const from = findNode(model, l.from);
    const to = findNode(model, l.to);
    if (!from || !to) continue;
    if (l.type === 'association') {
      // Write the edge left-to-right as drawn, so an actor placed on the
      // right of its use case also ends up on the right in the preview.
      const [a, b] = from.x <= to.x ? [from, to] : [to, from];
      lines.push(`  ${a.id} --- ${b.id}`);
    } else if (l.type === 'include') {
      lines.push(`  ${l.from} -.->|"«include»"| ${l.to}`);
    } else if (l.type === 'extend') {
      lines.push(`  ${l.from} -.->|"«extend»"| ${l.to}`);
    } else {
      lines.push(`  ${l.from} --> ${l.to}`);
    }
  }

  // Invisible edges that keep the preview close to the canvas: Mermaid ranks
  // nodes left to right, so a use case nothing points at would share the
  // first column with the actors and push them above or below the system.
  const leftActors = model.actors.filter((a) => !actorDrawnRight(model, a));
  const inbound = new Set();
  for (const l of model.links) {
    const from = findNode(model, l.from);
    const to = findNode(model, l.to);
    if (!from || !to) continue;
    if (l.type === 'association') inbound.add((from.x <= to.x ? to : from).id);
    else inbound.add(l.to);
  }
  const anchor = [...leftActors].sort(byY)[0];
  if (anchor) {
    const leftIds = new Set(leftActors.map((a) => a.id));
    const touches = (l, a, b) => (l.from === a && l.to === b) || (l.from === b && l.to === a);
    const hinted = model.usecases.filter((u) => {
      if (model.links.some((l) => touches(l, anchor.id, u.id))) return false;
      const usedByLeftActor = model.links.some(
        (l) => l.type === 'association' && [...leftIds].some((id) => touches(l, id, u.id))
      );
      return usedByLeftActor || !inbound.has(u.id);
    });
    if (hinted.length) {
      lines.push(HINTS);
      for (const u of hinted.sort(byY)) lines.push(`  ${anchor.id} ~~~ ${u.id}`);
    }
  }

  for (const line of model.extra) lines.push(line);

  const layout = {};
  for (const n of [...model.actors, ...model.usecases]) layout[n.id] = [round(n.x), round(n.y)];
  for (const s of model.systems) layout[s.id] = [round(s.x), round(s.y), round(s.w), round(s.h)];
  lines.push(MARKER + JSON.stringify({ kind: 'usecase', v: 1, layout }));
  return lines.join('\n') + '\n';
}

// --- Mermaid input ----------------------------------------------------------------

const ID = '[A-Za-z_][\\w-]*';
const RE_HEADER = /^(flowchart|graph)\s+(LR|RL|TB|TD|BT)\s*;?$/;
const RE_IMAGE_NODE = new RegExp(`^(${ID})@\\{(.*)\\}$`);
const RE_USECASE = new RegExp(`^(${ID})\\(\\[\\s*(?:"(.*)"|(.*?))\\s*\\]\\)$`);
const RE_SUBGRAPH = new RegExp(`^subgraph\\s+(${ID})(?:\\s*\\[\\s*(?:"(.*)"|(.*?))\\s*\\])?$`);
const RE_HINT = new RegExp(`^${ID}\\s*~~~\\s*${ID}$`);
const RE_EDGE = new RegExp(`^(${ID})\\s*(---|-->|-\\.->)\\s*(?:\\|\\s*"?(.*?)"?\\s*\\|\\s*)?(${ID})$`);

/** True when the text was written by (or for) the visual use case editor. */
export function isUseCaseDoc(text) {
  return text.split('\n').some((line) => line.trim().startsWith(MARKER.trim() + ' ') && /"kind"\s*:\s*"usecase"/.test(line));
}

/**
 * Read a use case diagram back from Mermaid code. Returns null when the text
 * is some other diagram. Lines the editor does not understand are kept in
 * `extra` and written back unchanged.
 */
export function parseUseCase(text) {
  const model = emptyModel();
  if (!text.trim()) return model;
  if (!isUseCaseDoc(text)) return null;

  let layout = {};
  const stack = [];
  let sawHeader = false;

  // Frontmatter: ours is regenerated; anything else is the user's and kept.
  let lines = text.split('\n');
  const first = lines.findIndex((l) => l.trim());
  if (first >= 0 && lines[first].trim() === '---') {
    const close = lines.findIndex((l, i) => i > first && l.trim() === '---');
    if (close > first) {
      const block = lines.slice(first, close + 1).map((l) => l.replace(/\s+$/, ''));
      const ours = block.length === FRONTMATTER.length && block.every((l, i) => l === FRONTMATTER[i]);
      if (!ours) model.frontmatter = block;
      lines = lines.slice(close + 1);
    }
  }

  const ensureUsecase = (id) => {
    if (findNode(model, id)) return;
    model.usecases.push({ id, label: id, x: null, y: null, sys: null });
  };

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (line === HINTS.trim() || RE_HINT.test(line)) continue;
    if (line.startsWith(MARKER.trim())) {
      try {
        const data = JSON.parse(line.slice(MARKER.length - 1).trim());
        if (data && data.layout) layout = data.layout;
      } catch {
        // A damaged layout comment only costs the positions.
      }
      continue;
    }
    if (line === HEADER || line.startsWith('%% Use case diagram')) continue;
    if (!sawHeader && RE_HEADER.test(line)) {
      sawHeader = true;
      continue;
    }
    if (/^classDef\s+ucActor\b/.test(line) || /^class\s+[\w,-]+\s+ucActor\s*;?$/.test(line)) continue;
    if (/^direction\s+(LR|RL|TB|TD|BT)$/.test(line) && stack.length) continue;

    let m;
    if ((m = RE_SUBGRAPH.exec(line))) {
      const label = unescapeLabel(m[2] ?? m[3] ?? m[1]);
      model.systems.push({ id: m[1], label, x: null, y: null, w: 0, h: 0 });
      stack.push(m[1]);
      continue;
    }
    if (line === 'end' && stack.length) {
      stack.pop();
      continue;
    }
    if ((m = RE_IMAGE_NODE.exec(line)) && /\bimg\s*:/.test(m[2])) {
      const label = /label\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(m[2]);
      model.actors.push({ id: m[1], label: unescapeLabel(label ? label[1] : m[1]), x: null, y: null, sys: stack.at(-1) || null });
      continue;
    }
    if ((m = RE_USECASE.exec(line))) {
      model.usecases.push({ id: m[1], label: unescapeLabel(m[2] ?? m[3] ?? m[1]), x: null, y: null, sys: stack.at(-1) || null });
      continue;
    }
    if ((m = RE_EDGE.exec(line))) {
      const [, from, arrow, label = '', to] = m;
      let type = 'association';
      if (arrow === '-->') type = 'generalization';
      else if (arrow === '-.->') type = /extend/i.test(label) ? 'extend' : 'include';
      ensureUsecase(from);
      ensureUsecase(to);
      model.links.push({ id: nextId(model, 'l'), from, to, type });
      continue;
    }
    model.extra.push(raw.replace(/\s+$/, ''));
  }

  // Positions from the layout comment; whatever is missing gets placed.
  for (const n of [...model.actors, ...model.usecases]) {
    const p = layout[n.id];
    if (Array.isArray(p) && p.length >= 2 && p.every(Number.isFinite)) {
      n.x = p[0];
      n.y = p[1];
      delete n.sys;
    }
  }
  for (const s of model.systems) {
    const p = layout[s.id];
    if (Array.isArray(p) && p.length >= 4 && p.every(Number.isFinite)) {
      [s.x, s.y, s.w, s.h] = p;
    }
  }
  const unplaced = [...model.actors, ...model.usecases].some((n) => n.x == null) || model.systems.some((s) => s.x == null);
  if (unplaced) {
    const nothingPlaced = [...model.actors, ...model.usecases].every((n) => n.x == null);
    if (nothingPlaced) {
      // Hand-written code: lay the whole thing out properly.
      for (const n of model.usecases) n.sys = n.sys || null;
      tidy(model);
      for (const n of [...model.actors, ...model.usecases]) delete n.sys;
    } else {
      placeMissing(model);
    }
  }
  for (const n of model.actors) delete n.sys;
  return model;
}

export function cloneModel(model) {
  return JSON.parse(JSON.stringify(model));
}
