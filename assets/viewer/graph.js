// Layout for a workflow diagram. Pure: the viewer and the tests both use it.
//
// Two layouts share one output shape. The layered layout (layered()) puts
// steps on parallel paths side by side in rows and is used whenever the
// canvas is wide enough for its cards at a readable width. The stacked
// layout (stacked()) keeps one step per row for narrower canvases.
//
// In the stacked layout steps keep the author's document order as a vertical
// spine. Routes are drawn by what they mean rather than by a general graph
// layout:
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
const PORT = 16; // between routes on one side of a card
/** Height a card needs for `n` routes on one side, PORT apart. */
const portsHeight = (n) => (n > 1 ? 22 + (n - 1) * PORT : 0);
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
  if (outcomes.length === 1) return text.slice(0, max - 1) + "…";
  const first = outcomes[0].length > max - 3 ? outcomes[0].slice(0, max - 4) + "…" : outcomes[0];
  return outcomes.length > 1 ? first + " +" + (outcomes.length - 1) : first;
}

// Cards carry a title, an optional one-line status (run pages) and an
// optional thumbnail. Everything else lives in the inspector. A narrow card
// drops the kind icon and allows a third title line.
function cardText(s, w, { media, status, column = false }) {
  const tight = w < 160;
  const thumb = media.has(s.id) && !tight;
  const textW = w - (tight ? 24 : 46) - (thumb ? THUMB.w + THUMB.pad : 0) - 10;
  const titleChars = Math.max(10, Math.floor(textW / 7.6));
  const title = wrap(s.title || s.id, titleChars, tight || w < 200 || (column && w < 240) || (thumb && textW < 160) ? 3 : 2);
  const line = status.get(s.id);
  const statusLine = line ? wrap(line, Math.max(12, Math.floor(textW / 7)), 2) : null;
  const text = PAD_T + title.length * TITLE_LH + (statusLine ? statusLine.length * (STATUS_LH - 1) : 0) + PAD_B - 3;
  const h = Math.max(text, thumb ? THUMB.h + 2 * THUMB.pad : 0, 44);
  return { title, status: statusLine, thumb, h, tight };
}

/** A declared start card: what a person has in hand, in one or two lines. */
function startText(st, w, lines = 2) {
  const title = wrap(st.description ?? st.name, Math.max(10, Math.floor((w - 40) / 6.9)), lines);
  return { title, h: 12 + title.length * 17 + 10 };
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
  if (opts.noAlternatives) return stacked(wf, opts);
  return layered(wf, opts) ?? stacked(wf, opts);
}

const LABEL_CH = 6.6; // average width of an outcome label character
const TRACK = 10; // between horizontal runs sharing one gap
const LANE = 10; // between loop rails in the left gutter

/**
 * The layered layout. Steps sit in rows by how far into the workflow they
 * come: each step is one row below the furthest step that moves on to it, and
 * a path only a start leads into ends just above where it joins the rest.
 * Steps on parallel paths therefore share rows side by side, and paths that
 * part and meet again read as separate lanes between the step they leave
 * and the step they reach.
 *
 * Moving on is drawn from the bottom of a card to the top of the next. A
 * route that skips rows runs in a lane of its own beside the steps it skips,
 * and routes to one step share that lane. Going back (a loop) runs in the
 * left gutter as before. Rows are ordered to keep routes from crossing, and
 * each card lines up with the cards it connects to; long routes give way to
 * cards, so a sequence of steps stays one straight column.
 *
 * Every card shares one width, from the titles of the workflow, so columns
 * line up. Rows with more cards than fit narrow only their own cards. A
 * canvas too narrow for that at a readable width gets the stacked layout:
 * this returns null.
 */
function layered(wf, opts) {
  const compact = Boolean(opts.compact);
  const media = opts.media ?? new Set();
  const status = opts.status ?? new Map();
  const width = opts.width ?? 640;
  const steps = wf.steps;
  const byId = new Map(steps.map((s) => [s.id, s]));
  const index = new Map(steps.map((s, i) => [s.id, i]));
  const declared = wf.starts.some((s) => s.name !== null);
  const startId = (st) => (st.name === null ? "@start" : "@start:" + st.name);
  const starts = new Map(wf.starts.map((st) => [startId(st), st]));
  const known = (id) => byId.has(id) || starts.has(id) || id === END;
  const edges = wf.edges.filter((e) => known(e.from) && known(e.to));
  const isBack = (e) => e.loop || (!isStart(e.from) && e.to !== END && index.get(e.to) <= index.get(e.from));
  const forward = edges.filter((e) => !isBack(e));
  const loops = edges.filter(isBack);
  const fwdIn = new Map();
  const fwdOut = new Map();
  for (const e of forward) {
    (fwdOut.get(e.from) ?? fwdOut.set(e.from, []).get(e.from)).push(e);
    (fwdIn.get(e.to) ?? fwdIn.set(e.to, []).get(e.to)).push(e);
  }

  // Rows. Document order is already an order in which every step comes after
  // the steps that move on to it, since a route to an earlier step is a loop.
  const rank = new Map();
  for (const s of steps) {
    let r = 0;
    for (const e of fwdIn.get(s.id) ?? []) if (!isStart(e.from)) r = Math.max(r, rank.get(e.from) + 1);
    rank.set(s.id, r);
  }
  // A path that only a start leads into, up to where it parts or joins the
  // rest, ends just above the step where it joins, so it runs beside the
  // path it joins instead of above it.
  const leadIn = new Set();
  const single = (id) => (fwdOut.get(id) ?? []).length === 1;
  for (const s of steps) if ((fwdIn.get(s.id) ?? []).every((e) => isStart(e.from) || (leadIn.has(e.from) && single(e.from)))) leadIn.add(s.id);
  for (const s of [...steps].reverse()) {
    if (!leadIn.has(s.id)) continue;
    const next = (fwdOut.get(s.id) ?? []).filter((e) => e.to !== END).map((e) => rank.get(e.to));
    if (next.length) rank.set(s.id, Math.max(rank.get(s.id), Math.min(...next) - 1));
  }
  for (const [id, st] of starts) rank.set(id, byId.has(st.at) ? rank.get(st.at) - 1 : -1);
  const toEnd = forward.filter((e) => e.to === END);
  if (toEnd.length) rank.set(END, Math.max(...toEnd.map((e) => rank.get(e.from))) + 1);
  const low = Math.min(...rank.values());
  for (const [id, r] of rank) rank.set(id, r - low);
  const R = Math.max(...rank.values()) + 1;

  // Graph of rows: a route that skips rows passes through a waypoint in each
  // row between. Routes to one step share their waypoints, so they share a lane.
  const info = new Map(); // id -> {kind, rank}
  for (const s of steps) info.set(s.id, { kind: "step", rank: rank.get(s.id) });
  for (const id of starts.keys()) info.set(id, { kind: "start", rank: rank.get(id) });
  if (toEnd.length) info.set(END, { kind: "end", rank: rank.get(END) });
  const up = new Map();
  const down = new Map();
  const link = (a, b) => {
    (down.get(a) ?? down.set(a, new Set()).get(a)).add(b);
    (up.get(b) ?? up.set(b, new Set()).get(b)).add(a);
  };
  const via = (to, r) => {
    const id = "\u0000" + to + "\u0000" + r;
    if (!info.has(id)) info.set(id, { kind: "via", rank: r, to });
    return id;
  };
  const chains = new Map();
  for (const e of forward) {
    const path = [e.from];
    for (let r = rank.get(e.from) + 1; r < rank.get(e.to); r++) path.push(via(e.to, r));
    path.push(e.to);
    for (let i = 1; i < path.length; i++) link(path[i - 1], path[i]);
    chains.set(e.id, path);
  }
  const isVia = (id) => info.get(id).kind === "via";

  // Order within rows: document order, then barycentre sweeps, keeping the
  // order with the fewest crossings. On a tie, a step with a loop goes left,
  // nearer the gutter its loop runs in, and a lane goes right of the steps.
  const looped = new Set(loops.flatMap((e) => [e.from, e.to]));
  const key = (id) => {
    const n = info.get(id);
    if (n.kind === "step") return index.get(id);
    if (n.kind === "start") return (index.get(starts.get(id).at) ?? 0) - 0.5;
    if (n.kind === "end") return Infinity;
    return (index.get(n.to) ?? steps.length) - 0.25;
  };
  let rows = Array.from({ length: R }, () => []);
  for (const [id, n] of info) rows[n.rank].push(id);
  rows.forEach((list) => list.sort((a, b) => key(a) - key(b)));
  const pos = new Map();
  const reindex = () => rows.forEach((list) => list.forEach((id, i) => pos.set(id, i)));
  reindex();
  const crossingsBetween = (r) => {
    const segs = [];
    for (const u of rows[r]) for (const v of down.get(u) ?? []) segs.push([pos.get(u), pos.get(v)]);
    let c = 0;
    for (let i = 0; i < segs.length; i++)
      for (let j = i + 1; j < segs.length; j++) if ((segs[i][0] - segs[j][0]) * (segs[i][1] - segs[j][1]) < 0) c++;
    return c;
  };
  const crossings = () => rows.slice(0, -1).reduce((c, _, r) => c + crossingsBetween(r), 0);
  const tie = (id) => (looped.has(id) ? -1 : 0) + (isVia(id) ? 1 : 0);
  const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
  let best = rows.map((l) => [...l]);
  let fewest = crossings();
  for (let it = 0; it < 8; it++) {
    const downward = it % 2 === 0;
    for (let k = 1; k < R; k++) {
      const r = downward ? k : R - 1 - k;
      const near = downward ? up : down;
      const bary = new Map(rows[r].map((id) => [id, near.get(id)?.size ? mean([...near.get(id)].map((n) => pos.get(n))) : pos.get(id)]));
      rows[r].sort((a, b) => bary.get(a) - bary.get(b) || tie(a) - tie(b) || pos.get(a) - pos.get(b));
      rows[r].forEach((id, i) => pos.set(id, i));
    }
    const c = crossings();
    if (c <= fewest) {
      fewest = c;
      best = rows.map((l) => [...l]);
    }
  }
  rows = best;
  reindex();
  // A step with a loop goes first in its row when that adds no crossing,
  // so its loop leaves from its side straight into the gutter.
  for (let r = 0; r < R; r++)
    for (const id of [...rows[r]].filter((x) => looped.has(x))) {
      const at = rows[r].indexOf(id);
      if (at === 0) continue;
      const before = crossings();
      rows[r].splice(at, 1);
      rows[r].unshift(id);
      reindex();
      if (crossings() > before) {
        rows[r].splice(0, 1);
        rows[r].splice(at, 0, id);
        reindex();
      }
    }
  const side = (id) => pos.get(id) === 0 && info.get(id).kind === "step";

  // Loops: one rail per destination in the left gutter, as in the stacked layout.
  const busMap = new Map();
  for (const e of loops) {
    const bus = busMap.get(e.to) ?? { to: e.to, routes: [], lo: Infinity, hi: -Infinity };
    bus.routes.push(e);
    bus.lo = Math.min(bus.lo, rank.get(e.from), rank.get(e.to));
    bus.hi = Math.max(bus.hi, rank.get(e.from), rank.get(e.to));
    busMap.set(e.to, bus);
  }
  const buses = [...busMap.values()];
  const lanes = assignLanes(buses);
  const busOf = (e) => busMap.get(e.to);
  // Ports on a card's left side: the rail into it on top, then the loops it
  // reports, inner rails first so their arms cross no other rail.
  const leftPorts = new Map();
  for (const id of info.keys()) {
    if (!side(id)) continue;
    const list = [];
    if (busMap.has(id)) list.push({ kind: "in", bus: busMap.get(id) });
    for (const e of loops.filter((x) => x.from === id).sort((a, b) => busOf(a).lane - busOf(b).lane)) list.push({ kind: "out", edge: e });
    if (list.length) leftPorts.set(id, list);
  }
  const sideLabels = loops.filter((e) => side(e.from) && e.outcomes.length).map((e) => routeLabel(e.outcomes));
  const LZ = sideLabels.length ? Math.ceil(Math.max(...sideLabels.map((t) => t.length)) * LABEL_CH) + 12 : 0;
  const gutter = lanes ? LZ + 8 + (lanes - 1) * LANE + M : 0;

  // Card widths. One width for the workflow: wide enough for most titles on
  // one line, within bounds; a row with more cards than fit narrows its own.
  const [lo, hi] = compact ? [150, 260] : [200, 300];
  const minCard = compact ? 136 : 160;
  const GAP = compact ? 18 : 32; // between cards in a row
  const VIA = compact ? 14 : 22; // between a lane and a card
  const natural = steps.map((s) => (s.title || s.id).length * 7.6 + 56 + (media.has(s.id) ? THUMB.w + THUMB.pad : 0)).sort((a, b) => a - b);
  const typical = natural.length ? natural[Math.floor((natural.length - 1) * 0.75)] : lo;
  const standard = Math.ceil(Math.min(hi, Math.max(lo, typical)) / 10) * 10;
  // A lane whose route is labelled where it enters keeps room for the label
  // before whatever comes next in its row.
  const labelRoom = new Map();
  for (const e of forward) {
    const at = chains.get(e.id)[1];
    if (isVia(at) && e.outcomes.length) labelRoom.set(at, Math.max(labelRoom.get(at) ?? 0, Math.ceil(routeLabel(e.outcomes).length * LABEL_CH) + 14));
  }
  const sep = (a, b) => Math.max(isVia(a) || isVia(b) ? VIA : GAP, labelRoom.get(a) ?? 0);

  const attempt = (avail) => {
    const W = new Map();
    for (const list of rows) {
      const cards = list.filter((id) => info.get(id).kind === "step" || (info.get(id).kind === "start" && declared));
      let seps = 0;
      for (let i = 1; i < list.length; i++) seps += sep(list[i - 1], list[i]);
      const fixed = list.reduce((a, id) => a + (info.get(id).kind === "end" ? 72 : info.get(id).kind === "start" && !declared ? 12 : 0), 0);
      const w = cards.length ? Math.min(standard, Math.floor((avail - seps - fixed) / cards.length)) : 0;
      if (cards.length && w < minCard) return null;
      for (const id of list) {
        const kind = info.get(id).kind;
        W.set(id, kind === "via" ? 0 : kind === "end" ? 72 : kind === "start" && !declared ? 12 : w);
      }
    }
    // Place: each row packed and centred, then sweeps move each card toward
    // the cards it connects to, most connected first. Lanes give way to cards.
    const X = new Map();
    for (const list of rows) {
      let total = 0;
      list.forEach((id, i) => (total += W.get(id) + (i ? sep(list[i - 1], id) : 0)));
      let x = Math.round((avail - total) / 2);
      list.forEach((id, i) => {
        if (i) x += sep(list[i - 1], id);
        X.set(id, x);
        x += W.get(id);
      });
    }
    const centre = (id) => X.get(id) + W.get(id) / 2;
    const place = (r, near) => {
      const list = rows[r];
      const placed = new Set();
      const prio = (id) => (isVia(id) ? 0 : 1 + (near.get(id)?.size ?? 0));
      const order = list.map((_, i) => i).sort((a, b) => prio(list[b]) - prio(list[a]) || a - b);
      for (const i of order) {
        const id = list[i];
        const ns = [...(near.get(id) ?? [])];
        const cards = ns.filter((n) => !isVia(n));
        if (ns.length) {
          let delta = Math.round(mean((cards.length ? cards : ns).map(centre)) - W.get(id) / 2) - X.get(id);
          if (delta > 0) {
            let edge = X.get(id) + W.get(id);
            let room = null;
            for (let j = i + 1; j < list.length && room === null; j++) {
              edge += sep(list[j - 1], list[j]);
              if (placed.has(list[j])) room = X.get(list[j]) - edge;
              else edge += W.get(list[j]);
            }
            delta = Math.min(delta, Math.max(0, room ?? avail - edge));
            X.set(id, X.get(id) + delta);
            for (let j = i + 1; j < list.length; j++) {
              const min = X.get(list[j - 1]) + W.get(list[j - 1]) + sep(list[j - 1], list[j]);
              if (X.get(list[j]) >= min) break;
              X.set(list[j], min);
            }
          } else if (delta < 0) {
            let edge = X.get(id);
            let room = null;
            for (let j = i - 1; j >= 0 && room === null; j--) {
              edge -= sep(list[j], list[j + 1]);
              if (placed.has(list[j])) room = edge - (X.get(list[j]) + W.get(list[j]));
              else edge -= W.get(list[j]);
            }
            delta = -Math.min(-delta, Math.max(0, room ?? edge));
            X.set(id, X.get(id) + delta);
            for (let j = i - 1; j >= 0; j--) {
              const max = X.get(list[j + 1]) - sep(list[j], list[j + 1]) - W.get(list[j]);
              if (X.get(list[j]) <= max) break;
              X.set(list[j], max);
            }
          }
        }
        placed.add(id);
      }
    };
    for (let it = 0; it < 4; it++) {
      for (let r = 1; r < R; r++) place(r, up);
      for (let r = R - 2; r >= 0; r--) place(r, down);
    }
    for (let r = 1; r < R; r++) place(r, up);
    return { W, X, centre };
  };

  // Heights, rows and the gaps between them.
  const build = (avail) => {
    const placed = attempt(avail);
    if (!placed) return null;
    const { W, X, centre } = placed;
    const nodes = new Map();
    const H = new Array(R).fill(0);
    for (const [id, n] of info) {
      const w = W.get(id);
      let item;
      if (n.kind === "step") {
        const s = byId.get(id);
        const m = cardText(s, w, { media, status, column: rows[n.rank].length > 1 });
        item = { id, role: "step", step: s, x: X.get(id), w, ...m, h: Math.max(m.h, portsHeight(leftPorts.get(id)?.length ?? 0)) };
      } else if (n.kind === "start") {
        const st = starts.get(id);
        item = declared
          ? { id, role: "start", x: X.get(id), w, ...startText(st, w, w < 240 ? 3 : 2), name: st.name, inputs: st.inputs }
          : { id, role: "start", x: X.get(id), w: 12, h: 12, name: null, inputs: st.inputs ?? [] };
      } else if (n.kind === "end") item = { id, role: "end", x: X.get(id), w: 72, h: 28 };
      else continue;
      item.rank = n.rank;
      nodes.set(id, item);
      H[n.rank] = Math.max(H[n.rank], item.h);
    }
    const node = (id) => nodes.get(id);
    // Each loop rail runs just left of the rows it spans, clear of the rails
    // beside it, shortest rails nearest the cards.
    const rowMin = rows.map((list) => Math.min(...list.map((id) => X.get(id))));
    const railed = [];
    for (const bus of [...buses].sort((a, b) => a.hi - a.lo - (b.hi - b.lo) || a.lo - b.lo)) {
      let x = Math.min(...rowMin.slice(bus.lo, bus.hi + 1)) - LZ - 8;
      while (railed.some((o) => !(bus.hi < o.lo || bus.lo > o.hi) && Math.abs(o.x - x) < LANE)) x -= LANE;
      bus.x = x;
      railed.push(bus);
    }
    const laneX = (bus) => bus.x;

    // Port heights on the left sides, filled once rows have their y.
    // Runs through the gaps between rows: g is the gap below row g; -1 is above row 0.
    const gaps = new Map();
    const gap = (g) => gaps.get(g) ?? gaps.set(g, { runs: [], arrive: false, depart: false }).get(g);
    const hops = new Map(); // "u\u0001v" -> run
    for (const [, path] of chains)
      for (let i = 1; i < path.length; i++) {
        const k = path[i - 1] + "\u0001" + path[i];
        if (hops.has(k)) continue;
        const [a, b] = [path[i - 1], path[i]];
        const run = { x1: centre(a), x2: centre(b), keys: ["s:" + a, "t:" + b], g: info.get(a).rank };
        // Cards that nearly line up are joined by a straight route, leaving
        // off-centre from a card with one way on, or arriving off-centre at
        // a card with one way in.
        const within = (x, id) => x >= X.get(id) + 16 && x <= X.get(id) + W.get(id) - 16;
        if (Math.abs(run.x1 - run.x2) < 16 && !isVia(a) && !isVia(b)) {
          if (down.get(a).size === 1 && within(run.x2, a)) run.x1 = run.x2;
          else if (up.get(b).size === 1 && within(run.x1, b)) run.x2 = run.x1;
        }
        hops.set(k, run);
        gap(run.g).runs.push(run);
      }
    const loopRuns = new Map(); // edge id -> {exit, entry}
    const entries = new Map(); // bus target -> run
    const ex = (id) => node(id).x + 14;
    for (const e of loops) {
      const bus = busOf(e);
      const lx = laneX(bus);
      const out = {};
      if (!side(e.from)) {
        out.exit = { x1: ex(e.from), x2: lx, keys: ["x:" + e.id], g: rank.get(e.from) };
        gap(out.exit.g).runs.push(out.exit);
        if (e.outcomes.length) gap(out.exit.g).depart = true;
      }
      if (!side(e.to)) {
        if (!entries.has(e.to)) {
          const run = { x1: lx, x2: ex(e.to), keys: ["l:" + e.to], g: rank.get(e.to) - 1 };
          entries.set(e.to, run);
          gap(run.g).runs.push(run);
        }
        out.entry = entries.get(e.to);
      }
      loopRuns.set(e.id, out);
    }
    // Outcome labels: beside the arrow into the next row, unless another
    // labelled route arrives at the same point; then beside where it leaves,
    // unless that point is shared too; then on its horizontal run.
    const labelAt = new Map(); // edge id -> "arrive" | "depart" | "run"
    const firstRun = (e) => hops.get(chains.get(e.id)[0] + "\u0001" + chains.get(e.id)[1]);
    const labelled = forward.filter((e) => e.outcomes.length);
    for (const e of labelled) {
      const run = firstRun(e);
      const others = labelled.filter((o) => o !== e && firstRun(o).g === run.g);
      const arriveShared = others.some((o) => Math.abs(firstRun(o).x2 - run.x2) < 1);
      const departShared = others.some((o) => o.from === e.from);
      const where = !arriveShared ? "arrive" : !departShared ? "depart" : "run";
      labelAt.set(e.id, where);
      if (where === "arrive") gap(run.g).arrive = true;
      if (where === "depart") gap(run.g).depart = true;
    }
    // Tracks: runs that share a card end share a track; others that overlap
    // get their own.
    for (const [g, gp] of gaps) {
      const parent = new Map();
      const find = (k) => {
        while (parent.has(k) && parent.get(k) !== k) k = parent.get(k);
        return k;
      };
      const turning = gp.runs.filter((run) => Math.abs(run.x1 - run.x2) >= 1);
      for (const run of turning) {
        const roots = run.keys.map(find);
        for (const k of roots.slice(1)) parent.set(k, roots[0]);
      }
      const groups = new Map();
      for (const run of turning) {
        const k = find(run.keys[0]);
        const grp = groups.get(k) ?? { lo: Infinity, hi: -Infinity, runs: [] };
        grp.lo = Math.min(grp.lo, run.x1, run.x2);
        grp.hi = Math.max(grp.hi, run.x1, run.x2);
        grp.runs.push(run);
        groups.set(k, grp);
      }
      const tracks = [];
      for (const grp of [...groups.values()].sort((a, b) => a.lo - b.lo)) {
        let t = 0;
        while ((tracks[t] ?? []).some((o) => !(grp.hi + 6 < o.lo || grp.lo - 6 > o.hi))) t++;
        (tracks[t] ??= []).push(grp);
        for (const run of grp.runs) run.track = t;
      }
      gp.tracks = tracks.length;
      gp.top = gp.depart ? 26 : 14;
      const base = g === -1 || g === R - 1 ? 0 : compact ? 26 : 30;
      gp.h = Math.max(base, gp.tracks ? gp.top + (gp.tracks - 1) * TRACK + (gp.arrive ? 26 : 16) : 0, gp.arrive ? 36 : 0, gp.depart ? 32 : 0);
    }
    const gh = (g) => gaps.get(g)?.h ?? (g === -1 || g === R - 1 ? 0 : compact ? 26 : 30);
    const rowY = [];
    let y = M + gh(-1);
    for (let r = 0; r < R; r++) {
      rowY[r] = y;
      y += H[r] + gh(r);
    }
    const height = y + M;
    for (const n of nodes.values()) n.y = rowY[n.rank];
    const bottomOf = (r) => rowY[r] + H[r];
    const gapTop = (g) => (g === -1 ? M : bottomOf(g));
    const trackY = (run) => gapTop(run.g) + gaps.get(run.g).top + run.track * TRACK;

    for (const [id, list] of leftPorts) {
      const n = node(id);
      const top = n.y + 12;
      const bottom = n.y + n.h - 10;
      const step = list.length > 1 ? Math.min(PORT + 2, (bottom - top) / (list.length - 1)) : 0;
      const start = list.length > 1 ? top + (bottom - top - step * (list.length - 1)) / 2 : n.y + n.h / 2;
      list.forEach((p, i) => (p.y = start + i * step));
    }
    const portOf = (id, pred) => leftPorts.get(id)?.find(pred);

    const out = [];
    const tidy = (pts) => {
      const res = [];
      for (const p of pts) {
        const q = { x: Math.round(p.x * 2) / 2, y: Math.round(p.y * 2) / 2 };
        const a = res.at(-1);
        if (a && a.x === q.x && a.y === q.y) continue;
        const b = res.at(-2);
        if (a && b && ((b.x === a.x && a.x === q.x) || (b.y === a.y && a.y === q.y))) res.pop();
        res.push(q);
      }
      return res;
    };
    for (const e of forward) {
      const path = chains.get(e.id);
      const from = node(e.from);
      const pts = [{ x: hops.get(path[0] + "\u0001" + path[1]).x1, y: from.y + from.h }];
      for (let i = 1; i < path.length; i++) {
        const run = hops.get(path[i - 1] + "\u0001" + path[i]);
        if (run.track !== undefined && Math.abs(run.x1 - run.x2) >= 1) pts.push({ x: run.x1, y: trackY(run) }, { x: run.x2, y: trackY(run) });
        const r = info.get(path[i]).rank;
        pts.push({ x: run.x2, y: rowY[r] });
        if (i < path.length - 1) pts.push({ x: run.x2, y: bottomOf(r) });
      }
      const cls = isStart(e.from) ? "start-stem" : path.length > 2 ? "skip" : "next";
      const item = { id: e.id, from: e.from, to: e.to, outcomes: e.outcomes, cls, loop: e.loop, points: tidy(pts), label: null, dot: null };
      const text = routeLabel(e.outcomes);
      if (text) {
        const run = hops.get(path[0] + "\u0001" + path[1]);
        const where = labelAt.get(e.id);
        const r1 = info.get(path[1]).rank;
        item.label =
          where === "arrive"
            ? { x: run.x2 + 7, y: rowY[r1] - 9, text, anchor: "start" }
            : where === "depart"
              ? { x: run.x1 + 7, y: bottomOf(run.g) + 12, text, anchor: "start" }
              : { x: (run.x1 + run.x2) / 2, y: trackY(run) - 4, text, anchor: "middle" };
      }
      // A route joining a lane that already carries routes from above.
      if (path.length > 2 && up.get(path[1])?.size > 1 && [...up.get(path[1])].some((u) => isVia(u) || (u !== e.from && rank.get(u) < rank.get(e.from)))) {
        const run = hops.get(path[0] + "\u0001" + path[1]);
        if (run.track !== undefined) item.dot = { x: run.x2, y: trackY(run) };
      }
      out.push(item);
    }
    for (const e of loops) {
      const bus = busOf(e);
      const lx = laneX(bus);
      const from = node(e.from);
      const to = node(e.to);
      const runs = loopRuns.get(e.id);
      const pts = [];
      let joinY;
      let label = null;
      const text = routeLabel(e.outcomes);
      if (runs.exit) {
        const ty = trackY(runs.exit);
        pts.push({ x: runs.exit.x1, y: from.y + from.h }, { x: runs.exit.x1, y: ty }, { x: lx, y: ty });
        joinY = ty;
        if (text) label = { x: runs.exit.x1 - 6, y: bottomOf(runs.exit.g) + 12, text, anchor: "end" };
      } else {
        const p = portOf(e.from, (q) => q.kind === "out" && q.edge === e);
        pts.push({ x: from.x, y: p.y }, { x: lx, y: p.y });
        joinY = p.y;
        if (text) label = { x: from.x - 6, y: p.y - 4, text, anchor: "end" };
      }
      if (runs.entry) {
        const ty = trackY(runs.entry);
        pts.push({ x: lx, y: ty }, { x: runs.entry.x2, y: ty }, { x: runs.entry.x2, y: to.y });
      } else {
        const p = portOf(e.to, (q) => q.kind === "in");
        pts.push({ x: lx, y: p.y }, { x: to.x, y: p.y });
      }
      const item = { id: e.id, from: e.from, to: e.to, outcomes: e.outcomes, cls: "back", loop: true, points: tidy(pts), label, dot: null, lane: bus.lane, side: "left" };
      item.joinY = joinY;
      out.push(item);
    }
    // A junction where a loop joins a rail it shares with others.
    for (const bus of buses) {
      const mine = out.filter((o) => o.cls === "back" && o.to === bus.to);
      if (mine.length < 2) continue;
      const far = mine.reduce((a, b) => (b.joinY > a.joinY ? b : a));
      for (const o of mine) if (o !== far) o.dot = { x: laneX(bus), y: o.joinY };
    }
    for (const o of out) delete o.joinY;

    // Fit: shift everything so the leftmost mark sits at the margin.
    const xs = [];
    for (const n of nodes.values()) xs.push(n.x, n.x + n.w + (n.role === "start" && n.name === null ? 44 : 0));
    for (const o of out) {
      for (const p of o.points) xs.push(p.x);
      if (o.label) {
        const len = o.label.text.length * LABEL_CH;
        xs.push(o.label.anchor === "end" ? o.label.x - len : o.label.anchor === "middle" ? o.label.x - len / 2 : o.label.x + len);
      }
    }
    const shift = M - Math.min(...xs);
    const total = Math.ceil(Math.max(...xs) + shift + M);
    for (const n of nodes.values()) n.x += shift;
    for (const o of out) {
      o.points = o.points.map((p) => ({ x: p.x + shift, y: p.y }));
      if (o.label) o.label.x += shift;
      if (o.dot) o.dot.x += shift;
    }
    // Steps sharing a row: which column each takes, for readers of the layout.
    const list = [...nodes.values()].sort((a, b) => a.rank - b.rank || a.x - b.x);
    for (let r = 0; r < R; r++) {
      const row = list.filter((n) => n.rank === r && n.role === "step");
      if (row.length > 1) row.forEach((n, i) => Object.assign(n, { column: i, alternatives: row.length }));
    }
    for (const n of list) delete n.rank;
    return { width: total, height, cardX: Math.min(...list.map((n) => n.x)), cardW: standard, nodes: list, edges: out };
  };

  let avail = width - 2 * M - gutter;
  for (let tries = 0; tries < 3; tries++) {
    const L = build(avail);
    if (!L) return null;
    if (L.width <= width) return L;
    avail -= L.width - width;
  }
  return null;
}

/**
 * The one-column layout: steps in document order, routes in the gutters.
 * Used when a canvas is too narrow for the layered layout.
 */
function stacked(wf, opts = {}) {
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
  // A card is tall enough for the routes that leave or enter its sides to
  // sit PORT apart, so each outcome label keeps its own line.
  const portCount = new Map();
  const addPort = (id, side) => portCount.set(id + side, (portCount.get(id + side) ?? 0) + 1);
  for (const bus of backBuses) {
    addPort(bus.to, "L");
    for (const r of bus.routes) addPort(r.edge.from, "L");
  }
  for (const bus of skipBuses) {
    addPort(bus.to, "R");
    for (const r of bus.routes) addPort(r.edge.from, "R");
  }
  for (const r of routes) if (r.cls === "side-back") addPort(r.edge.to, "R");
  const portH = (id) => portsHeight(Math.max(portCount.get(id + "L") ?? 0, portCount.get(id + "R") ?? 0));

  // Gutters: rails, and beside the cards the outcome labels of the routes
  // that leave from their sides, as wide as the longest label. When the
  // canvas is too narrow, rails move closer together, then cards narrow to a
  // still readable width, and only then are long labels shortened, so the
  // diagram fits the canvas instead of scrolling sideways. A canvas narrower
  // than a phone, or very many long labels, may still need more room.
  const leftOutcomes = routes.filter((r) => r.cls === "back").map((r) => r.edge.outcomes);
  const rightOutcomes = routes.filter((r) => r.cls === "skip" && !isStart(r.edge.from)).map((r) => r.edge.outcomes);
  const hasRightLabels = rightOutcomes.length > 0;
  const rightGutter = nR || steps.some((s) => sides.get(s.id)?.length);
  const zone = (list, max) => (list.length ? Math.ceil(Math.max(0, ...list.map((o) => routeLabel(o, max).length)) * LABEL_CH) + 4 : 0);
  const gutters = ([LS, max, card]) => {
    const LZL = zone(leftOutcomes, max);
    const LZR = zone(rightOutcomes, max);
    const leftW = nL ? M + nL * LS + 8 + LZL : M;
    const rightW = rightGutter ? (hasRightLabels ? LZR : 16) + 8 + nR * LS + M : M;
    return { LS, max, card, LZL, LZR, leftW, rightW, room: width - leftW - rightW };
  };
  const plans = (
    compact
      ? [[8, 11, 160], [6, 11, 160], [5, 11, 160], [5, 11, 150], [5, 11, 140], [5, 9, 140], [5, 8, 140], [5, 7, 140], [5, 6, 140]]
      : [[10, 11, 220], [8, 11, 220], [6, 11, 220], [6, 11, 200], [6, 9, 200], [6, 8, 200]]
  ).map(gutters);
  const plan = plans.find((g) => g.room >= g.card) ?? plans.at(-1);
  const { LS, LZL, LZR, leftW, rightW } = plan;
  // Three alternatives side by side need a wider card column than one step.
  const widest = Math.max(1, ...rows.map((list) => list.length));
  const W = Math.max(plan.card, Math.min(compact ? 420 : widest >= 3 ? 3 * 172 + 2 * GAP_COL : 380, plan.room));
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
    return stacked(wf, { ...opts, noAlternatives: true });

  // Cards carry a title, an optional one-line status (run pages) and an
  // optional thumbnail. Everything else lives in the inspector.
  // A narrow column drops the kind icon and allows a third title line.
  const measure = (s, w, column = false) => {
    const m = cardText(s, w, { media, status, column });
    return { ...m, h: Math.max(m.h, portH(s.id)) };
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
      const step = list.length > 1 ? Math.min(PORT, (bottom - top) / (list.length - 1)) : 0;
      const start = list.length > 1 ? top + Math.max(0, (bottom - top - step * (list.length - 1)) / 2) : n.y + n.h / 2;
      list.forEach((p, i) => (p.y = start + i * step));
    }
  }

  const laneX = (side, lane) =>
    side === "left" ? cardX - LZL - 8 - lane * LS : cardX + W + (hasRightLabels ? LZR : 16) + 8 + lane * LS;

  const out = [];
  const stemX = cardX + STEM;
  for (const r of routes) {
    const e = r.edge;
    const from = node.get(e.from);
    const to = node.get(e.to);
    if (!from || !to) continue;
    const item = { id: e.id, from: e.from, to: e.to, outcomes: e.outcomes, cls: r.cls, loop: e.loop, points: [], label: null, dot: null };
    const text = routeLabel(e.outcomes, plan.max);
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
