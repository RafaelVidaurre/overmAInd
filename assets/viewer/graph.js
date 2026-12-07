// Layout for a workflow diagram. Pure: the viewer and the tests both use it.
//
// Steps keep the author's document order as a vertical spine. Routes are
// drawn by what they mean rather than by a general graph layout:
//   next   the following step on the spine: a short stem between cards
//   side   a step only reached from one step and always returning to it is
//          drawn indented under that step, with a short out-and-back hook
//   skip   a route further down the spine: a rail in the right gutter
//   back   a route to the same or an earlier step: a rail in the left gutter
// Routes to the same destination share one rail and one arrowhead, so many
// returns to one step read as a single bundle. Every route starts on the edge
// of the card that reports it and its outcome label sits beside that card.

export const END = "@end";
export const isStart = (id) => id === "@start" || id.startsWith("@start:");

const M = 14; // outer margin
const STEM = 22; // stem x inside a card
const IND = 30; // indent of a side step
const SIDE_X = 30; // x of the hook into side steps
const TITLE_LH = 19;
const STATUS_LH = 18; // a status line advances 17
const PAD_T = 14;
const PAD_B = 12;
const GAP_ROW = 30;
const GAP_SIDE = 18;
const GAP_SAT = 10;
const GAP_COL = 10; // between alternatives sharing a row
/** A run's latest published thumbnail, drawn at the right of its step card. */
export const THUMB = { w: 56, h: 42, pad: 8 };

export function wrap(text, chars, max) {
  const lines = [];
  let line = "";
  for (const word of String(text ?? "").split(/\s+/).filter(Boolean)) {
    if (line && (line + " " + word).length > chars) {
      lines.push(line);
      line = word;
    } else line = line ? line + " " + word : word;
  }
  if (line) lines.push(line);
  if (lines.length > max) {
    lines.length = max;
    lines[max - 1] = lines[max - 1].slice(0, Math.max(1, chars - 1)).trimEnd() + "…";
  }
  return lines.map((l) => (l.length > chars ? l.slice(0, Math.max(1, chars - 1)) + "…" : l));
}

const plural = (n, one, many = one + "s") => n + " " + (n === 1 ? one : many);

export function kindLabel(step) {
  if (step.kind === "check") return "Automatic check";
  if (step.kind === "agent") return "Agent";
  if (step.kind === "fork")
    return "Runs " + plural(step.forks.length, "workflow") + (step.parallel ? " · ≤" + step.parallel + " at once" : " together");
  if (step.each) return "Runs a workflow per item" + (step.parallel ? " · ≤" + step.parallel + " at once" : "");
  return "Runs a workflow";
}

/** Outcome text for a route, shortened to fit beside a card. */
export function routeLabel(outcomes, max = 11) {
  if (!outcomes.length) return "";
  const text = outcomes.join(", ");
  if (text.length <= max) return text;
  const first = outcomes[0].length > max - 3 ? outcomes[0].slice(0, max - 4) + "…" : outcomes[0];
  return outcomes.length > 1 ? first + " +" + (outcomes.length - 1) : first;
}

// Interval lanes: buses whose row spans overlap get different lanes.
function assignLanes(buses) {
  const lanes = [];
  const sorted = [...buses].sort((a, b) => a.hi - a.lo - (b.hi - b.lo) || a.lo - b.lo);
  for (const bus of sorted) {
    let lane = 0;
    while ((lanes[lane] ?? []).some((o) => !(bus.hi < o.lo || bus.lo > o.hi))) lane++;
    (lanes[lane] ??= []).push(bus);
    bus.lane = lane;
  }
  return lanes.length;
}

/**
 * Steps from `spine[i]` that a run takes one of, in column order, or null.
 * Members share one next step and route nowhere else, except that the first
 * column may also loop back along the left gutter. Each member is entered
 * only from its own start (when the row is first and every start lands in
 * it), from the step just above, or, for the last column only, from one start
 * through the right gutter, so no route has to cross another card.
 */
function alternatives(wf, spine, i, { sides, incoming, outgoing, declared }) {
  const index = new Map(spine.map((s, j) => [s.id, j]));
  const prev = spine[i - 1];
  if (prev && sides.get(prev.id).length) return null;
  for (const k of [3, 2]) {
    const members = spine.slice(i, i + k);
    if (members.length < k) continue;
    const ids = new Set(members.map((m) => m.id));
    const next = spine[i + k]?.id ?? END;
    const looping = [];
    const ok = members.every((m) => {
      if (sides.get(m.id).length) return false;
      const outs = outgoing.get(m.id) ?? [];
      if (!outs.some((e) => e.to === next)) return false;
      let loops = false;
      for (const e of outs) {
        if (e.to === next) continue;
        if (index.get(e.to) < i) loops = true;
        else return false;
      }
      let starts = 0;
      for (const e of incoming.get(m.id) ?? []) {
        if (isStart(e.from)) starts++;
        else if (prev && e.from === prev.id) continue;
        else if (index.get(e.from) >= i + k) loops = true;
        else return false;
      }
      if (starts > 1) return false;
      if (loops) looping.push(m);
      return true;
    });
    if (!ok || looping.length > 1) continue;
    // Starts that land here either all land here, one per member, above the
    // first row; or one start reaches the last column from the right gutter.
    const landing = wf.starts.filter((st) => ids.has(st.at));
    const above = i === 0 && declared && landing.length === wf.starts.length && new Set(landing.map((st) => st.at)).size === landing.length;
    const entered = landing.length === 1 && !above ? members.find((m) => m.id === landing[0].at) : null;
    if (landing.length && !above && (!entered || entered === looping[0] || (prev && (incoming.get(entered.id) ?? []).some((e) => e.from === prev.id)))) continue;
    // A member drawn first keeps the left gutter for its loops; one entered
    // from the right gutter goes last.
    const order = looping.length ? [looping[0], ...members.filter((m) => m !== looping[0])] : members;
    return entered ? [...order.filter((m) => m !== entered), entered] : order;
  }
  return null;
}

/**
 * @param wf {steps, edges, starts}
 * @param opts {width, compact, media: Set of step IDs with a thumbnail,
 *   status: Map of step ID to a one-line status shown on the card}
 */
export function layoutWorkflow(wf, opts = {}) {
  const compact = Boolean(opts.compact);
  const media = opts.media ?? new Set();
  const status = opts.status ?? new Map();
  const steps = wf.steps;
  const byId = new Map(steps.map((s) => [s.id, s]));
  const outgoing = new Map();
  const incoming = new Map();
  for (const e of wf.edges) {
    if (!outgoing.has(e.from)) outgoing.set(e.from, []);
    outgoing.get(e.from).push(e);
    if (!incoming.has(e.to)) incoming.set(e.to, []);
    incoming.get(e.to).push(e);
  }
  const startTargets = new Set(wf.starts.map((s) => s.at));

  // Side steps: reached only from one step and always returning to it.
  const parentOf = new Map();
  for (const s of steps) {
    if (startTargets.has(s.id)) continue;
    const ins = incoming.get(s.id) ?? [];
    const outs = outgoing.get(s.id) ?? [];
    if (!ins.length || !outs.length) continue;
    const p = ins[0].from;
    if (p === s.id || isStart(p) || !byId.has(p)) continue;
    if (ins.every((e) => e.from === p) && outs.every((e) => e.to === p)) parentOf.set(s.id, p);
  }
  for (let changed = true; changed; ) {
    changed = false;
    for (const [s, p] of parentOf)
      if (parentOf.has(p)) {
        parentOf.delete(s);
        changed = true;
      }
  }
  const spine = steps.filter((s) => !parentOf.has(s.id));
  const sides = new Map(spine.map((s) => [s.id, []]));
  for (const s of steps) if (parentOf.has(s.id)) sides.get(parentOf.get(s.id)).push(s);
  const declared = wf.starts.some((s) => s.name !== null);

  // Card width, before rows: alternatives split it into columns.
  const width = opts.width ?? 640;
  const LS = compact ? 8 : 10;
  const LZ = compact ? 54 : 70;

  // Rows: usually one step each. Alternatives, steps a run takes one of that
  // all continue to the same step, share a row so they read as a choice
  // rather than a sequence (see alternatives()).
  const rows = [];
  for (let i = 0; i < spine.length; ) {
    const group = opts.noAlternatives ? null : alternatives(wf, spine, i, { sides, incoming, outgoing, declared });
    rows.push(group ?? [spine[i]]);
    i += group?.length ?? 1;
  }
  const row = new Map();
  rows.forEach((list, i) => list.forEach((s) => row.set(s.id, i)));
  const hasEnd = wf.edges.some((e) => e.to === END);
  if (hasEnd) row.set(END, rows.length);
  const last = rows.length - 1;

  // Classify routes.
  const routes = [];
  for (const e of wf.edges) {
    let cls;
    if (isStart(e.from)) cls = "start";
    else if (parentOf.get(e.to) === e.from) cls = "side-out";
    else if (parentOf.get(e.from) === e.to) cls = "side-back";
    else if (e.to === END) cls = row.get(e.from) === last ? "next" : "skip";
    else if (row.get(e.to) === row.get(e.from) + 1) cls = "next";
    else if (row.get(e.to) > row.get(e.from)) cls = "skip";
    else cls = "back";
    routes.push({ edge: e, cls });
  }

  // Starts: a stem from the start directly above the first step; any other
  // start reaches its step through the right gutter. Starts into
  // alternatives sit above their own column, each with its own stem.
  const startRoutes = routes.filter((r) => r.cls === "start");
  const first = spine[0]?.id;
  const aligned = rows[0]?.length > 1 && wf.starts.some((st) => rows[0].some((m) => m.id === st.at));
  let stemStart = null;
  for (const r of startRoutes) if (r.edge.to === first && !stemStart) stemStart = r;
  for (const r of startRoutes) r.cls = aligned || r === stemStart ? "start-stem" : "skip";

  // Buses per side, grouped by destination.
  const busesOf = (cls) => {
    const map = new Map();
    for (const r of routes.filter((x) => x.cls === cls)) {
      const key = r.edge.to;
      if (!map.has(key)) map.set(key, { to: key, routes: [], lo: Infinity, hi: -Infinity });
      const bus = map.get(key);
      bus.routes.push(r);
      const from = isStart(r.edge.from) ? -1 : row.get(r.edge.from);
      const to = row.get(r.edge.to);
      bus.lo = Math.min(bus.lo, from, to);
      bus.hi = Math.max(bus.hi, from, to);
      r.bus = bus;
    }
    return [...map.values()];
  };
  const backBuses = busesOf("back");
  const skipBuses = busesOf("skip");
  const nL = assignLanes(backBuses);
  const nR = assignLanes(skipBuses);

  const hasLeftLabels = routes.some((r) => r.cls === "back");
  const hasRightLabels = routes.some((r) => r.cls === "skip" && !isStart(r.edge.from));
  const leftW = nL ? M + nL * LS + 8 + (hasLeftLabels ? LZ : 0) : M;
  const rightW = nR || steps.some((s) => sides.get(s.id)?.length) ? (hasRightLabels ? LZ : 16) + 8 + nR * LS + M : M;
  // Three alternatives side by side need a wider card column than one step.
  const widest = Math.max(1, ...rows.map((list) => list.length));
  const W = Math.max(compact ? 190 : 220, Math.min(compact ? 420 : widest >= 3 ? 3 * 172 + 2 * GAP_COL : 380, width - leftW - rightW));
  const cardX = leftW;
  const total = leftW + W + rightW;
  // Alternatives may also take the right gutter when no route runs through
  // it beside their row. Too narrow to read side by side, they go back to
  // one per row.
  const groupRow = rows.findIndex((list) => list.length > 1);
  const minCol = compact ? 112 : 160;
  const roomy = (w) => rows.every((list) => list.length < 2 || (w - GAP_COL * (list.length - 1)) / list.length >= (compact ? 140 : 160));
  const spanW = groupRow < 0 || roomy(W) || skipBuses.some((b) => b.lo <= groupRow && b.hi >= groupRow) ? W : W + rightW - M;
  const colW = (k) => (spanW - GAP_COL * (k - 1)) / k;
  const colX = (k, j) => cardX + j * (colW(k) + GAP_COL);
  if (rows.some((list) => list.length > 1 && colW(list.length) < minCol))
    return layoutWorkflow(wf, { ...opts, noAlternatives: true });

  // Cards carry a title, an optional one-line status (run pages) and an
  // optional thumbnail. Everything else lives in the inspector.
  // A narrow column drops the kind icon and allows a third title line.
  const measure = (s, w, column = false) => {
    const tight = w < 160;
    const thumb = media.has(s.id) && !tight;
    const textW = w - (tight ? 24 : 46) - (thumb ? THUMB.w + THUMB.pad : 0) - 10;
    const titleChars = Math.max(10, Math.floor(textW / 7.6));
    const title = wrap(s.title || s.id, titleChars, tight || (column && w < 240) || (thumb && textW < 160) ? 3 : 2);
    const line = status.get(s.id);
    const statusLine = line ? wrap(line, Math.max(12, Math.floor(textW / 7)), 2) : null;
    const text = PAD_T + title.length * TITLE_LH + (statusLine ? statusLine.length * (STATUS_LH - 1) : 0) + PAD_B - 3;
    const h = Math.max(text, thumb ? THUMB.h + 2 * THUMB.pad : 0, 44);
    return { title, status: statusLine, thumb, h, tight };
  };

  const nodes = [];
  const node = new Map();
  let y = M;

  // Start cards: one line each, named by what a person has in hand.
  if (!declared) {
    const n = { id: "@start", role: "start", x: cardX + STEM - 6, y, w: 12, h: 12, name: null, inputs: wf.starts[0]?.inputs ?? [] };
    nodes.push(n);
    node.set(n.id, n);
    y += 12 + 18;
  } else {
    const ordered = [...wf.starts].sort((a, b) => (a.at === first) - (b.at === first));
    // Starts into alternatives sit above their own column.
    const k = rows[0]?.length ?? 1;
    const column = (st) => (aligned ? rows[0].findIndex((m) => m.id === st.at) : -1);
    const side = aligned || (!compact && ordered.length === 2 && W >= 340);
    const sw = aligned ? colW(k) : side ? (W - 10) / 2 : W;
    let x = cardX;
    let rowH = 0;
    const startNodes = [];
    for (const s of aligned ? [...ordered].sort((a, b) => column(a) - column(b)) : side ? [...ordered].reverse() : ordered) {
      if (aligned) x = colX(k, column(s));
      const chars = Math.max(10, Math.floor((sw - 40) / 6.9));
      const title = wrap(s.description ?? s.name, chars, aligned && sw < 240 ? 3 : 2);
      const h = 12 + title.length * 17 + 10;
      const n = { id: s.name === null ? "@start" : "@start:" + s.name, role: "start", x, y, w: sw, h, name: s.name, title, inputs: s.inputs };
      startNodes.push(n);
      if (side) {
        x += sw + 10;
        rowH = Math.max(rowH, h);
      } else y += h + 8;
    }
    if (side) {
      for (const n of startNodes) n.h = rowH;
      y += rowH + 8;
    }
    for (const n of startNodes) {
      nodes.push(n);
      node.set(n.id, n);
    }
    y += GAP_ROW - 8;
  }

  // Rows of cards: one step with its side steps, or alternatives side by side.
  for (const [i, list] of rows.entries()) {
    if (list.length > 1) {
      const k = list.length;
      const ms = list.map((s) => measure(s, colW(k), true));
      const h = Math.max(...ms.map((m) => m.h));
      list.forEach((s, j) => {
        const n = { id: s.id, role: "step", step: s, x: colX(k, j), y, w: colW(k), ...ms[j], h, column: j, alternatives: k };
        nodes.push(n);
        node.set(s.id, n);
      });
      y += h;
      if (i < rows.length - 1 || hasEnd) y += GAP_ROW;
      continue;
    }
    const s = list[0];
    const m = measure(s, W);
    const n = { id: s.id, role: "step", step: s, x: cardX, y, w: W, h: m.h, ...m };
    nodes.push(n);
    node.set(s.id, n);
    y += m.h;
    const subs = sides.get(s.id);
    if (subs.length) y += GAP_SIDE;
    for (const [k, sub] of subs.entries()) {
      const triggers = (incoming.get(sub.id) ?? []).flatMap((e) => e.outcomes);
      const sm = measure(sub, W - IND);
      const sn = { id: sub.id, role: "side", step: sub, parent: s.id, x: cardX + IND, y, w: W - IND, h: sm.h, triggers, ...sm };
      nodes.push(sn);
      node.set(sub.id, sn);
      y += sm.h + (k < subs.length - 1 ? GAP_SAT : 0);
    }
    if (i < rows.length - 1 || hasEnd) y += GAP_ROW;
  }
  if (hasEnd) {
    const n = { id: END, role: "end", x: cardX, y, w: 72, h: 28 };
    nodes.push(n);
    node.set(END, n);
    y += 28;
  }
  const height = y + M;

  // Ports: where routes leave and enter each card's sides.
  const ports = new Map(); // id -> {left: [], right: []}
  const port = (id, sideName, entry) => {
    if (!ports.has(id)) ports.set(id, { left: [], right: [] });
    const list = ports.get(id)[sideName];
    list.push(entry);
    return entry;
  };
  for (const bus of backBuses) {
    bus.entry = port(bus.to, "left", { kind: "in", order: 0 });
    for (const r of bus.routes) r.tap = port(r.edge.from, "left", { kind: "out", order: 1 });
  }
  for (const bus of skipBuses) {
    bus.entry = port(bus.to, "right", { kind: "in", order: 1 });
    for (const r of bus.routes) r.tap = port(r.edge.from, "right", { kind: "out", order: 0 });
  }
  for (const r of routes.filter((x) => x.cls === "side-back")) r.hook = port(r.edge.to, "right", { kind: "hook", order: 2 });
  for (const [id, sidesOf] of ports) {
    const n = node.get(id);
    for (const list of [sidesOf.left, sidesOf.right]) {
      list.sort((a, b) => a.order - b.order);
      if (n.role === "end" || (n.role === "start" && list.length === 1)) {
        for (const p of list) p.y = n.y + n.h / 2;
        continue;
      }
      const top = n.y + 12;
      const bottom = n.y + n.h - 10;
      const step = list.length > 1 ? Math.min(14, (bottom - top) / (list.length - 1)) : 0;
      const start = list.length > 1 ? top + Math.max(0, (bottom - top - step * (list.length - 1)) / 2) : n.y + n.h / 2;
      list.forEach((p, i) => (p.y = start + i * step));
    }
  }

  const laneX = (side, lane) =>
    side === "left" ? cardX - (hasLeftLabels ? LZ : 0) - 8 - lane * LS : cardX + W + (hasRightLabels ? LZ : 16) + 8 + lane * LS;

  const out = [];
  const stemX = cardX + STEM;
  for (const r of routes) {
    const e = r.edge;
    const from = node.get(e.from);
    const to = node.get(e.to);
    if (!from || !to) continue;
    const item = { id: e.id, from: e.from, to: e.to, outcomes: e.outcomes, cls: r.cls, loop: e.loop, points: [], label: null, dot: null };
    const text = routeLabel(e.outcomes);
    if (r.cls === "next" || r.cls === "start-stem") {
      // Stems run down each card's left; a branch into, or a merge out of,
      // alternatives turns once between the rows.
      const x = to.role === "end" ? Math.min(stemX, to.x + to.w / 2) : to.x + STEM;
      const fromX = from.role === "start" && from.name === null ? from.x + from.w / 2 : r.cls === "start-stem" ? Math.min(from.x + STEM, from.x + from.w / 2) : from.x + STEM;
      const merge = Boolean(from.alternatives);
      const turn = merge ? to.y - 9 : to.y - 12;
      item.points = [
        { x: fromX, y: from.y + from.h },
        { x, y: to.y },
      ];
      if (fromX !== x) item.points.splice(1, 0, { x: fromX, y: turn }, { x, y: turn });
      if (text) item.label = merge ? { x: fromX + 8, y: from.y + from.h + 12, text, anchor: "start" } : { x: x + 8, y: to.y - 11, text, anchor: "start" };
    } else if (r.cls === "side-out") {
      const x = cardX + SIDE_X;
      item.points = [
        { x, y: from.y + from.h },
        { x, y: to.y + Math.min(18, to.h / 2) },
        { x: to.x, y: to.y + Math.min(18, to.h / 2) },
      ];
    } else if (r.cls === "side-back") {
      const k = sides.get(e.to).findIndex((s) => s.id === e.from);
      const hx = from.x + from.w + 7 + k * 6;
      item.points = [
        { x: from.x + from.w, y: from.y + from.h / 2 },
        { x: hx, y: from.y + from.h / 2 },
        { x: hx, y: r.hook.y },
        { x: to.x + to.w, y: r.hook.y },
      ];
    } else if (r.cls === "skip" || r.cls === "back") {
      const side = r.cls === "back" ? "left" : "right";
      const bus = r.bus;
      const lx = laneX(side, bus.lane);
      const edgeX = (n) => (side === "left" ? n.x : n.x + n.w);
      let sy;
      let sx;
      if (from.role === "start") {
        sx = from.x + from.w;
        sy = from.y + from.h / 2;
      } else {
        sx = edgeX(from);
        sy = r.tap.y;
      }
      const ty = bus.entry.y;
      const tx = to.role === "end" ? (side === "left" ? to.x : to.x + to.w) : edgeX(to);
      item.points = [
        { x: sx, y: sy },
        { x: lx, y: sy },
        { x: lx, y: ty },
        { x: tx, y: ty },
      ];
      if (text && from.role !== "start")
        item.label =
          side === "left"
            ? { x: sx - 6, y: sy - 4, text, anchor: "end" }
            : { x: sx + 6, y: sy - 4, text, anchor: "start" };
      // A junction where this route joins a rail it shares with others.
      const ys = bus.routes.map((o) => (node.get(o.edge.from)?.role === "start" ? node.get(o.edge.from).y + node.get(o.edge.from).h / 2 : o.tap.y));
      const far = ys.reduce((a, b) => (Math.abs(b - ty) > Math.abs(a - ty) ? b : a), ty);
      if (bus.routes.length > 1 && sy !== far) item.dot = { x: lx, y: sy };
      item.lane = bus.lane;
      item.side = side;
    }
    out.push(item);
  }
  return { width: total, height, cardX, cardW: W, nodes, edges: out };
}

/**
 * Which laid-out routes draw their outcome label. A label repeated on more
 * than two routes (a shared fallback such as one "recheck" from every step,
 * or "settled" on every stem) is drawn once, on the topmost route a run took
 * or else the topmost route, and again on every loop the run took: a run
 * going back is news. Routes in focus always keep theirs.
 */
export function visibleLabels(edges, { taken = () => 0, focus = () => false } = {}) {
  const byText = new Map();
  for (const e of edges) if (e.label) byText.set(e.label.text, [...(byText.get(e.label.text) ?? []), e]);
  const topmost = (list) => list.reduce((a, b) => (b.label.y < a.label.y ? b : a));
  const show = new Set();
  for (const list of byText.values()) {
    if (list.length <= 2) {
      for (const e of list) show.add(e);
      continue;
    }
    const used = list.filter((e) => taken(e) > 0);
    for (const e of used) if (e.loop) show.add(e);
    if (!used.some((e) => show.has(e))) show.add(topmost(used.length ? used : list));
  }
  for (const e of edges) if (e.label && focus(e)) show.add(e);
  return show;
}

/** Rounded orthogonal SVG path through the given points. */
export function pathOf(points, radius = 7) {
  if (!points.length) return "";
  let d = "M" + points[0].x + "," + points[0].y;
  for (let i = 1; i < points.length; i++) {
    const p = points[i];
    const prev = points[i - 1];
    const next = points[i + 1];
    if (!next) {
      d += "L" + p.x + "," + p.y;
      break;
    }
    const din = Math.hypot(p.x - prev.x, p.y - prev.y);
    const dout = Math.hypot(next.x - p.x, next.y - p.y);
    const r = Math.min(radius, din / 2, dout / 2);
    if (r < 0.5) {
      d += "L" + p.x + "," + p.y;
      continue;
    }
    const ax = p.x - ((p.x - prev.x) / din) * r;
    const ay = p.y - ((p.y - prev.y) / din) * r;
    const bx = p.x + ((next.x - p.x) / dout) * r;
    const by = p.y + ((next.y - p.y) / dout) * r;
    d += "L" + ax + "," + ay + "Q" + p.x + "," + p.y + " " + bx + "," + by;
  }
  return d;
}
