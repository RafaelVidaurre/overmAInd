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
const STEM = 18; // stem x inside a card
const IND = 36; // indent of a side step
const SIDE_X = 27; // x of the hook into side steps
const KIND_H = 14;
const TITLE_LH = 19;
const SUM_LH = 17;
const PAD_T = 12;
const PAD_B = 12;
const GAP_ROW = 34;
const GAP_SIDE = 22;
const GAP_SAT = 12;
/** A run's latest published thumbnail, drawn at the foot of its step card. */
export const THUMB = { w: 88, h: 66, gap: 8 };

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
 * @param wf {steps, edges, starts}
 * @param opts {width, compact, called(file) => title, media: Set of step IDs with a thumbnail}
 */
export function layoutWorkflow(wf, opts = {}) {
  const compact = Boolean(opts.compact);
  const called = opts.called ?? ((file) => file);
  const media = opts.media ?? new Set();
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
  const row = new Map(spine.map((s, i) => [s.id, i]));
  const hasEnd = wf.edges.some((e) => e.to === END);
  if (hasEnd) row.set(END, spine.length);
  const last = spine.length - 1;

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
  // start reaches its step through the right gutter.
  const declared = wf.starts.some((s) => s.name !== null);
  const startRoutes = routes.filter((r) => r.cls === "start");
  const first = spine[0]?.id;
  let stemStart = null;
  for (const r of startRoutes) if (r.edge.to === first && !stemStart) stemStart = r;
  for (const r of startRoutes) r.cls = r === stemStart ? "start-stem" : "skip";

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

  const LS = compact ? 8 : 10;
  const LZ = compact ? 54 : 64;
  const hasLeftLabels = routes.some((r) => r.cls === "back");
  const hasRightLabels = routes.some((r) => r.cls === "skip" && !isStart(r.edge.from));
  const leftW = nL ? M + nL * LS + 8 + (hasLeftLabels ? LZ : 0) : M;
  const rightW = nR || steps.some((s) => sides.get(s.id)?.length) ? (hasRightLabels ? LZ : 16) + 8 + nR * LS + M : M;
  const width = opts.width ?? 640;
  const W = Math.max(compact ? 196 : 220, Math.min(compact ? 520 : 400, width - leftW - rightW));
  const cardX = leftW;
  const total = leftW + W + rightW;

  const measure = (s, w, side) => {
    const titleChars = Math.max(12, Math.floor((w - 28) / 7.7));
    const sumChars = Math.max(14, Math.floor((w - 28) / 6.6));
    const title = wrap(s.title || s.id, titleChars, 2);
    const summary = s.summary ? wrap(s.summary, sumChars, side || compact ? 2 : 3) : [];
    const callTitle =
      s.kind === "call" && s.call
        ? called(s.call) + (s.start ? " · " + s.start : "")
        : s.kind === "fork"
          ? s.forks.map((f) => f.name).join(", ")
          : "";
    const call = callTitle ? wrap("↳ " + callTitle, sumChars, 1)[0] : null;
    const thumb = media.has(s.id);
    const h = PAD_T + KIND_H + 5 + title.length * TITLE_LH + (summary.length ? 3 + summary.length * SUM_LH : 0) + (call ? 6 + SUM_LH : 0) + (thumb ? THUMB.gap + 4 + THUMB.h : 0) + PAD_B;
    return { title, summary, call, thumb, h };
  };

  const nodes = [];
  const node = new Map();
  let y = M;

  // Start cards.
  if (!declared) {
    const n = { id: wf.starts[0] ? "@start" : "@start", role: "start", x: cardX + STEM - 7, y, w: 14, h: 14, name: null, inputs: wf.starts[0]?.inputs ?? [] };
    nodes.push(n);
    node.set(n.id, n);
    y += 14 + 22;
  } else {
    const ordered = [...wf.starts].sort((a, b) => (a.at === first) - (b.at === first));
    const side = !compact && ordered.length === 2 && W >= 380;
    const sw = side ? (W - 12) / 2 : W;
    let x = cardX;
    let rowH = 0;
    const startNodes = [];
    for (const s of side ? [...ordered].reverse() : ordered) {
      const chars = Math.floor((sw - 24) / 6.9);
      const title = wrap(s.description ?? s.name, chars, 2);
      const needs = wrap(s.inputs.length ? "needs " + s.inputs.map((i) => i.name).join(", ") : "needs no input", Math.floor((sw - 24) / 6.4), 1);
      const h = 10 + 13 + 4 + title.length * 17 + 3 + 15 + 10;
      const n = { id: s.name === null ? "@start" : "@start:" + s.name, role: "start", x, y, w: sw, h, name: s.name, title, needs, inputs: s.inputs };
      startNodes.push(n);
      if (side) {
        x += sw + 12;
        rowH = Math.max(rowH, h);
      } else y += h + 10;
    }
    if (side) {
      for (const n of startNodes) n.h = rowH;
      y += rowH + 10;
    }
    for (const n of startNodes) {
      nodes.push(n);
      node.set(n.id, n);
    }
    y += GAP_ROW - 10;
  }

  // Spine cards with their side steps.
  for (const [i, s] of spine.entries()) {
    const m = measure(s, W, false);
    const n = { id: s.id, role: "step", step: s, x: cardX, y, w: W, h: m.h, ...m };
    nodes.push(n);
    node.set(s.id, n);
    y += m.h;
    const subs = sides.get(s.id);
    if (subs.length) y += GAP_SIDE;
    for (const [k, sub] of subs.entries()) {
      const triggers = (incoming.get(sub.id) ?? []).flatMap((e) => e.outcomes);
      const sm = measure(sub, W - IND, true);
      const sn = { id: sub.id, role: "side", step: sub, parent: s.id, x: cardX + IND, y, w: W - IND, h: sm.h, triggers, ...sm };
      nodes.push(sn);
      node.set(sub.id, sn);
      y += sm.h + (k < subs.length - 1 ? GAP_SAT : 0);
    }
    if (i < spine.length - 1 || hasEnd) y += GAP_ROW;
  }
  if (hasEnd) {
    const n = { id: END, role: "end", x: cardX, y, w: 64, h: 26 };
    nodes.push(n);
    node.set(END, n);
    y += 26;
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
      const top = n.y + 14;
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
      const x = to.role === "end" ? Math.min(stemX, to.x + to.w / 2) : stemX;
      const fromX = from.role === "start" && from.name === null ? from.x + from.w / 2 : r.cls === "start-stem" ? Math.min(from.x + STEM, from.x + from.w / 2) : x;
      item.points = [
        { x: fromX, y: from.y + from.h },
        { x, y: to.y },
      ];
      if (fromX !== x) item.points.splice(1, 0, { x: fromX, y: to.y - 12 }, { x, y: to.y - 12 });
      if (text) item.label = { x: x + 8, y: to.y - 11, text, anchor: "start" };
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
