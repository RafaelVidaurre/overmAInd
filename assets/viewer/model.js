// A small, self-contained GLB viewer for published 3D models.
//
// Only binary glTF 2.0 with every buffer and image inside the file is drawn.
// Nothing referenced by URI is fetched, no extension code runs, and the parse
// enforces geometry and texture budgets before anything reaches the GPU.
// Materials are approximated: base colour (factor, texture, vertex colour),
// alpha mode, double-sidedness and emission, lit by a soft headlight.

export const LIMITS = {
  bytes: 50 * 1024 * 1024,
  triangles: 2_000_000,
  vertices: 3_000_000,
  textureSide: 4096,
  texturePixels: 48 * 1024 * 1024,
  textures: 64,
  nodes: 10_000,
  depth: 64,
};

export class ModelError extends Error {
  constructor(message, kind = "render") {
    super(message);
    this.kind = kind;
  }
}

const SUPPORTED_EXTENSIONS = new Set(["KHR_materials_unlit", "KHR_materials_emissive_strength", "KHR_texture_transform", "KHR_mesh_quantization"]);
const EXTENSION_NAMES = {
  KHR_draco_mesh_compression: "Draco mesh compression",
  EXT_meshopt_compression: "meshopt compression",
  KHR_texture_basisu: "Basis Universal textures",
  EXT_texture_webp: "WebP textures",
};
const COMPONENTS = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };
const SIZES = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);

// ---------- parsing ----------

/**
 * Parse a GLB into world-space primitives. Throws ModelError with a reason a
 * person can read ("uses Draco mesh compression", "the file is damaged").
 */
export async function parseGLB(buffer, limits = LIMITS) {
  if (!(buffer instanceof ArrayBuffer)) throw new ModelError("Not a binary file.", "damaged");
  if (buffer.byteLength > limits.bytes) throw new ModelError("The file is over the interactive model limit.", "limit");
  if (buffer.byteLength < 20) throw new ModelError("The file is too short to be a GLB.", "damaged");
  const dv = new DataView(buffer);
  if (dv.getUint32(0, true) !== 0x46546c67) throw new ModelError("This file isn't a binary glTF (GLB) model.", "damaged");
  if (dv.getUint32(4, true) !== 2) throw new ModelError("Only glTF 2.0 models can be shown.", "render");
  const total = Math.min(dv.getUint32(8, true), buffer.byteLength);
  let json = null;
  let bin = null;
  for (let at = 12; at + 8 <= total; ) {
    const length = dv.getUint32(at, true);
    const type = dv.getUint32(at + 4, true);
    const start = at + 8;
    if (start + length > total) throw new ModelError("The file is truncated.", "damaged");
    if (type === 0x4e4f534a && !json) json = new Uint8Array(buffer, start, length);
    else if (type === 0x004e4942 && !bin) bin = new Uint8Array(buffer, start, length);
    at = start + length + ((4 - (length % 4)) % 4);
  }
  if (!json) throw new ModelError("The file has no glTF description.", "damaged");
  let gltf;
  try {
    gltf = JSON.parse(new TextDecoder().decode(json));
  } catch {
    throw new ModelError("The model's description is damaged.", "damaged");
  }
  if (!gltf || typeof gltf !== "object") throw new ModelError("The model's description is damaged.", "damaged");

  const required = (gltf.extensionsRequired ?? []).filter((x) => !SUPPORTED_EXTENSIONS.has(x));
  if (required.length)
    throw new ModelError("This model uses " + required.map((x) => EXTENSION_NAMES[x] ?? x).join(", ") + ", which this viewer can't decode.", "render");

  const warnings = [];
  const buffers = gltf.buffers ?? [];
  buffers.forEach((b, i) => {
    if (b.uri !== undefined) throw new ModelError("This model refers to a separate file" + (i ? "" : " for its geometry") + ". Only self-contained GLB files are shown.", "render");
  });
  const views = gltf.bufferViews ?? [];
  const accessors = gltf.accessors ?? [];

  const viewBytes = (index) => {
    const v = views[index];
    if (!v) throw new ModelError("The model refers to missing data.", "damaged");
    if (v.buffer !== 0 || !bin) throw new ModelError("The model refers to data outside the file.", "render");
    const off = v.byteOffset ?? 0;
    if (off < 0 || off + v.byteLength > bin.byteLength) throw new ModelError("The model's data is out of range.", "damaged");
    return { bytes: new Uint8Array(bin.buffer, bin.byteOffset + off, v.byteLength), stride: v.byteStride ?? 0 };
  };

  const cache = new Map();
  const read = (index) => {
    if (cache.has(index)) return cache.get(index);
    const a = accessors[index];
    const n = COMPONENTS[a?.type];
    const size = SIZES[a?.componentType];
    if (!a || !n || !size || !(a.count >= 0)) throw new ModelError("The model's geometry is damaged.", "damaged");
    if (a.count > limits.vertices * 3) throw new ModelError("The model has too much geometry to show here.", "limit");
    const out = new Float32Array(a.count * n);
    if (a.bufferView !== undefined) {
      const { bytes, stride } = viewBytes(a.bufferView);
      const step = stride || n * size;
      const base = a.byteOffset ?? 0;
      if (a.count && base + (a.count - 1) * step + n * size > bytes.byteLength) throw new ModelError("The model's geometry is out of range.", "damaged");
      const d = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const get = {
        5120: (o) => d.getInt8(o),
        5121: (o) => d.getUint8(o),
        5122: (o) => d.getInt16(o, true),
        5123: (o) => d.getUint16(o, true),
        5125: (o) => d.getUint32(o, true),
        5126: (o) => d.getFloat32(o, true),
      }[a.componentType];
      const scale = a.normalized ? { 5120: 1 / 127, 5121: 1 / 255, 5122: 1 / 32767, 5123: 1 / 65535 }[a.componentType] ?? 1 : 1;
      const signed = a.componentType === 5120 || a.componentType === 5122;
      for (let i = 0; i < a.count; i++)
        for (let c = 0; c < n; c++) {
          let v = get(base + i * step + c * size) * scale;
          if (a.normalized && signed) v = Math.max(v, -1);
          out[i * n + c] = v;
        }
    }
    if (a.sparse) warnings.push("Sparse geometry edits are not applied.");
    const result = { data: out, n, count: a.count, componentType: a.componentType };
    cache.set(index, result);
    return result;
  };

  // Scene graph to world matrices.
  const nodes = gltf.nodes ?? [];
  if (nodes.length > limits.nodes) throw new ModelError("The model has too many parts to show here.", "limit");
  const sceneIndex = gltf.scene ?? 0;
  const roots = gltf.scenes?.[sceneIndex]?.nodes ?? nodes.map((_, i) => i).filter((i) => !nodes.some((n) => n.children?.includes(i)));
  const instances = [];
  const visit = (index, parent, depth, seen) => {
    const node = nodes[index];
    if (!node || depth > limits.depth || seen.has(index)) return;
    seen.add(index);
    const world = mul(parent, localMatrix(node));
    if (node.mesh !== undefined) instances.push({ mesh: node.mesh, world });
    for (const c of node.children ?? []) visit(c, world, depth + 1, seen);
    seen.delete(index);
  };
  for (const r of roots) visit(r, IDENTITY, 0, new Set());
  if (!instances.length && gltf.meshes?.length) gltf.meshes.forEach((_, i) => instances.push({ mesh: i, world: IDENTITY }));

  const materials = (gltf.materials ?? []).map(material);
  const usedImages = new Map(); // image index -> sampler info
  const primitives = [];
  let triangles = 0;
  let vertices = 0;
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];

  for (const inst of instances) {
    const mesh = gltf.meshes?.[inst.mesh];
    if (!mesh) continue;
    const nm = normalMatrix(inst.world);
    for (const p of mesh.primitives ?? []) {
      const mode = p.mode ?? 4;
      if (mode < 4) {
        warnings.push("Points and lines are not drawn.");
        continue;
      }
      if (p.attributes?.POSITION === undefined) continue;
      const pos = read(p.attributes.POSITION);
      let index = p.indices !== undefined ? read(p.indices).data : null;
      const count = index ? index.length : pos.count;
      let tris = mode === 4 ? Math.floor(count / 3) : Math.max(0, count - 2);
      triangles += tris;
      vertices += pos.count;
      if (triangles > limits.triangles || vertices > limits.vertices) throw new ModelError("The model has too much geometry to show here (over " + (limits.triangles / 1e6).toFixed(0) + " million triangles).", "limit");
      let order = index ? Uint32Array.from(index) : null;
      if (mode !== 4) order = expandStrip(order ?? Uint32Array.from({ length: count }, (_, i) => i), mode);
      for (const i of order ?? []) if (i >= pos.count) throw new ModelError("The model's geometry is out of range.", "damaged");
      const P = new Float32Array(pos.count * 3);
      for (let i = 0; i < pos.count; i++) {
        const v = apply(inst.world, pos.data[i * 3], pos.data[i * 3 + 1], pos.data[i * 3 + 2]);
        P.set(v, i * 3);
        for (let c = 0; c < 3; c++) {
          if (v[c] < min[c]) min[c] = v[c];
          if (v[c] > max[c]) max[c] = v[c];
        }
      }
      let N;
      if (p.attributes.NORMAL !== undefined) {
        const nr = read(p.attributes.NORMAL).data;
        N = new Float32Array(pos.count * 3);
        for (let i = 0; i < pos.count; i++) {
          const v = apply3(nm, nr[i * 3], nr[i * 3 + 1], nr[i * 3 + 2]);
          const l = Math.hypot(v[0], v[1], v[2]) || 1;
          N[i * 3] = v[0] / l;
          N[i * 3 + 1] = v[1] / l;
          N[i * 3 + 2] = v[2] / l;
        }
      } else N = computeNormals(P, order, pos.count);
      if (det3(nm) < 0 && order) for (let i = 0; i + 2 < order.length; i += 3) [order[i + 1], order[i + 2]] = [order[i + 2], order[i + 1]];
      const mat = materials[p.material] ?? DEFAULT_MATERIAL;
      const uvSet = mat.texture?.texCoord ?? 0;
      const uvAccessor = p.attributes["TEXCOORD_" + uvSet];
      let UV = uvAccessor !== undefined && mat.texture ? read(uvAccessor).data : null;
      if (UV && mat.texture.transform) UV = transformUV(UV, mat.texture.transform);
      let COL = null;
      if (p.attributes.COLOR_0 !== undefined) {
        const c = read(p.attributes.COLOR_0);
        COL = new Float32Array(pos.count * 4);
        for (let i = 0; i < pos.count; i++) {
          COL[i * 4] = c.data[i * c.n];
          COL[i * 4 + 1] = c.data[i * c.n + 1];
          COL[i * 4 + 2] = c.data[i * c.n + 2];
          COL[i * 4 + 3] = c.n === 4 ? c.data[i * c.n + 3] : 1;
        }
      }
      const texture = UV && mat.texture ? textureRef(gltf, mat.texture.index) : null;
      if (texture !== null && texture !== undefined) usedImages.set(texture.image, texture);
      if (mat.texture && !UV) warnings.push("A texture without coordinates is not applied.");
      const center = [0, 0, 0];
      for (let i = 0; i < pos.count; i++) for (let c = 0; c < 3; c++) center[c] += P[i * 3 + c] / pos.count;
      primitives.push({ P, N, UV, COL, index: order, count: order ? order.length : pos.count, material: mat, texture, center });
    }
  }
  if (!primitives.length) throw new ModelError("The model has no triangles to draw.", "render");

  // Embedded images only, decoded within the texture budget.
  const images = new Map();
  let pixels = 0;
  for (const [index] of usedImages) {
    if (images.size >= limits.textures) {
      warnings.push("Some textures were skipped to stay within the memory budget.");
      break;
    }
    const img = gltf.images?.[index];
    if (!img) continue;
    if (img.uri !== undefined || img.bufferView === undefined) {
      warnings.push("A texture stored outside the file was not loaded.");
      continue;
    }
    if (!IMAGE_TYPES.has(img.mimeType)) {
      warnings.push("A texture in an unsupported format was skipped.");
      continue;
    }
    try {
      const { bytes } = viewBytes(img.bufferView);
      const blob = new Blob([bytes], { type: img.mimeType });
      let bitmap = await createImageBitmap(blob);
      const side = Math.max(bitmap.width, bitmap.height);
      let w = bitmap.width;
      let h = bitmap.height;
      const room = Math.max(0, limits.texturePixels - pixels);
      const scale = Math.min(1, limits.textureSide / side, Math.sqrt(room / Math.max(1, w * h)));
      if (scale < 1) {
        w = Math.max(1, Math.floor(w * scale));
        h = Math.max(1, Math.floor(h * scale));
        bitmap.close();
        if (w * h < 16) {
          warnings.push("Some textures were skipped to stay within the memory budget.");
          continue;
        }
        bitmap = await createImageBitmap(blob, { resizeWidth: w, resizeHeight: h, resizeQuality: "high" });
        warnings.push("Large textures are shown at reduced resolution.");
      }
      pixels += w * h;
      images.set(index, bitmap);
    } catch {
      warnings.push("A texture couldn't be decoded and is not applied.");
    }
  }
  for (const p of primitives) if (p.texture && !images.has(p.texture.image)) p.texture = null;

  const center = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
  const radius = Math.max(1e-6, Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]) / 2);
  return {
    primitives,
    images,
    bounds: { min, max, center, radius },
    stats: { triangles, vertices, materials: (gltf.materials ?? []).length, textures: images.size },
    warnings: [...new Set(warnings)],
  };
}

const DEFAULT_MATERIAL = { color: [0.8, 0.8, 0.8, 1], texture: null, emissive: [0, 0, 0], alpha: "OPAQUE", cutoff: 0.5, doubleSided: false, unlit: false, roughness: 1, metallic: 0 };

function material(m) {
  const pbr = m?.pbrMetallicRoughness ?? {};
  const t = pbr.baseColorTexture;
  const strength = m?.extensions?.KHR_materials_emissive_strength?.emissiveStrength ?? 1;
  return {
    color: Array.isArray(pbr.baseColorFactor) && pbr.baseColorFactor.length === 4 ? pbr.baseColorFactor.map(Number) : [1, 1, 1, 1],
    texture: t && Number.isInteger(t.index) ? { index: t.index, texCoord: t.texCoord ?? 0, transform: t.extensions?.KHR_texture_transform ?? null } : null,
    // Emission scaled by a texture this viewer doesn't sample would wash the
    // whole surface out, so it's left off.
    emissive: (Array.isArray(m?.emissiveFactor) && !m.emissiveTexture ? m.emissiveFactor : [0, 0, 0]).map((x) => Number(x) * strength),
    alpha: m?.alphaMode ?? "OPAQUE",
    cutoff: m?.alphaCutoff ?? 0.5,
    doubleSided: Boolean(m?.doubleSided),
    unlit: Boolean(m?.extensions?.KHR_materials_unlit),
    roughness: pbr.roughnessFactor ?? 1,
    metallic: pbr.metallicFactor ?? 1,
  };
}

function textureRef(gltf, index) {
  const t = gltf.textures?.[index];
  if (!t) return null;
  const image = t.source ?? t.extensions?.EXT_texture_webp?.source;
  if (!Number.isInteger(image)) return null;
  const sampler = gltf.samplers?.[t.sampler] ?? {};
  return { image, wrapS: sampler.wrapS ?? 10497, wrapT: sampler.wrapT ?? 10497 };
}

function transformUV(uv, t) {
  const [ox, oy] = t.offset ?? [0, 0];
  const [sx, sy] = t.scale ?? [1, 1];
  const r = t.rotation ?? 0;
  const c = Math.cos(r);
  const s = Math.sin(r);
  const out = new Float32Array(uv.length);
  for (let i = 0; i < uv.length; i += 2) {
    const u = uv[i] * sx;
    const v = uv[i + 1] * sy;
    out[i] = c * u + s * v + ox;
    out[i + 1] = -s * u + c * v + oy;
  }
  return out;
}

function expandStrip(order, mode) {
  const out = [];
  for (let i = 2; i < order.length; i++)
    if (mode === 5) out.push(...(i % 2 ? [order[i - 1], order[i - 2], order[i]] : [order[i - 2], order[i - 1], order[i]]));
    else out.push(order[0], order[i - 1], order[i]);
  return Uint32Array.from(out);
}

function computeNormals(P, order, count) {
  const N = new Float32Array(count * 3);
  const idx = order ?? Uint32Array.from({ length: count }, (_, i) => i);
  for (let i = 0; i + 2 < idx.length; i += 3) {
    const [a, b, c] = [idx[i] * 3, idx[i + 1] * 3, idx[i + 2] * 3];
    const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2];
    const vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    for (const k of [a, b, c]) {
      N[k] += nx;
      N[k + 1] += ny;
      N[k + 2] += nz;
    }
  }
  for (let i = 0; i < count; i++) {
    const l = Math.hypot(N[i * 3], N[i * 3 + 1], N[i * 3 + 2]) || 1;
    N[i * 3] /= l;
    N[i * 3 + 1] /= l;
    N[i * 3 + 2] /= l;
  }
  return N;
}

// ---------- matrices (column-major, as glTF) ----------

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

function localMatrix(node) {
  if (Array.isArray(node.matrix) && node.matrix.length === 16) return node.matrix.map(Number);
  const [tx, ty, tz] = node.translation ?? [0, 0, 0];
  const [x, y, z, w] = node.rotation ?? [0, 0, 0, 1];
  const [sx, sy, sz] = node.scale ?? [1, 1, 1];
  return [
    (1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0,
    2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0,
    2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0,
    tx, ty, tz, 1,
  ];
}

function mul(a, b) {
  const o = new Array(16);
  for (let c = 0; c < 4; c++)
    for (let r = 0; r < 4; r++) o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
  return o;
}

const apply = (m, x, y, z) => [m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]];
const apply3 = (m, x, y, z) => [m[0] * x + m[3] * y + m[6] * z, m[1] * x + m[4] * y + m[7] * z, m[2] * x + m[5] * y + m[8] * z];
const det3 = (m) => m[0] * (m[4] * m[8] - m[7] * m[5]) - m[3] * (m[1] * m[8] - m[7] * m[2]) + m[6] * (m[1] * m[5] - m[4] * m[2]);

// Inverse transpose of the upper 3x3, column-major.
function normalMatrix(m) {
  const a = [m[0], m[1], m[2], m[4], m[5], m[6], m[8], m[9], m[10]];
  const [a00, a01, a02, a10, a11, a12, a20, a21, a22] = a;
  const b01 = a22 * a11 - a12 * a21;
  const b11 = -a22 * a10 + a12 * a20;
  const b21 = a21 * a10 - a11 * a20;
  const det = a00 * b01 + a01 * b11 + a02 * b21 || 1;
  const inv = [
    b01 / det, (-a22 * a01 + a02 * a21) / det, (a12 * a01 - a02 * a11) / det,
    b11 / det, (a22 * a00 - a02 * a20) / det, (-a12 * a00 + a02 * a10) / det,
    b21 / det, (-a21 * a00 + a01 * a20) / det, (a11 * a00 - a01 * a10) / det,
  ];
  // transpose
  return [inv[0], inv[3], inv[6], inv[1], inv[4], inv[7], inv[2], inv[5], inv[8]];
}

function perspective(fov, aspect, near, far) {
  const f = 1 / Math.tan(fov / 2);
  const nf = 1 / (near - far);
  return [f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * nf, -1, 0, 0, 2 * far * near * nf, 0];
}

function lookAt(eye, target, up) {
  let zx = eye[0] - target[0], zy = eye[1] - target[1], zz = eye[2] - target[2];
  let l = Math.hypot(zx, zy, zz) || 1;
  zx /= l; zy /= l; zz /= l;
  let xx = up[1] * zz - up[2] * zy, xy = up[2] * zx - up[0] * zz, xz = up[0] * zy - up[1] * zx;
  l = Math.hypot(xx, xy, xz) || 1;
  xx /= l; xy /= l; xz /= l;
  const yx = zy * xz - zz * xy, yy = zz * xx - zx * xz, yz = zx * xy - zy * xx;
  return [
    xx, yx, zx, 0,
    xy, yy, zy, 0,
    xz, yz, zz, 0,
    -(xx * eye[0] + xy * eye[1] + xz * eye[2]), -(yx * eye[0] + yy * eye[1] + yz * eye[2]), -(zx * eye[0] + zy * eye[1] + zz * eye[2]), 1,
  ];
}

// ---------- camera ----------

const HOME = { yaw: -0.62, pitch: 0.38, zoom: 1 };

/** An orbit shared by every view attached to it, for side-by-side compare. */
export function createOrbit() {
  const views = new Set();
  const cam = {
    ...HOME,
    views,
    changed() {
      for (const v of views) v.redraw();
    },
    orbit(dx, dy) {
      cam.yaw += dx;
      cam.pitch = Math.max(-1.45, Math.min(1.45, cam.pitch + dy));
      cam.changed();
    },
    scale(f) {
      cam.zoom = Math.max(0.25, Math.min(4, cam.zoom * f));
      cam.changed();
    },
    reset() {
      Object.assign(cam, HOME);
      cam.changed();
    },
  };
  return cam;
}

// ---------- rendering ----------

const VS = `
attribute vec3 aPos; attribute vec3 aNor; attribute vec2 aUv; attribute vec4 aCol;
uniform mat4 uViewProj;
varying vec3 vNor; varying vec2 vUv; varying vec4 vCol; varying vec3 vPos;
void main() { vNor = aNor; vUv = aUv; vCol = aCol; vPos = aPos; gl_Position = uViewProj * vec4(aPos, 1.0); }`;

const FS = `
precision mediump float;
varying vec3 vNor; varying vec2 vUv; varying vec4 vCol; varying vec3 vPos;
uniform vec4 uBase; uniform vec3 uEmissive; uniform sampler2D uTex;
uniform float uHasTex; uniform float uMask; uniform float uCutoff; uniform float uUnlit; uniform float uRough;
uniform vec3 uEye; uniform vec3 uKey;
vec3 lin(vec3 c) { return pow(c, vec3(2.2)); }
void main() {
  vec4 base = uBase * vCol;
  if (uHasTex > 0.5) { vec4 t = texture2D(uTex, vUv); base *= vec4(lin(t.rgb), t.a); }
  if (uMask > 0.5 && base.a < uCutoff) discard;
  vec3 n = normalize(vNor);
  if (!gl_FrontFacing) n = -n;
  vec3 v = normalize(uEye - vPos);
  vec3 color;
  if (uUnlit > 0.5) color = base.rgb;
  else {
    float hemi = 0.5 + 0.5 * n.y;
    vec3 ambient = mix(vec3(0.20, 0.19, 0.18), vec3(0.42, 0.44, 0.48), hemi);
    float key = max(dot(n, uKey), 0.0);
    float fill = max(dot(n, normalize(vec3(-uKey.x, 0.35, -uKey.z))), 0.0) * 0.25;
    vec3 hlf = normalize(uKey + v);
    float spec = pow(max(dot(n, hlf), 0.0), mix(64.0, 8.0, uRough)) * (1.0 - uRough) * 0.35;
    color = base.rgb * (ambient + vec3(1.0, 0.97, 0.92) * key * 0.95 + fill) + vec3(spec);
  }
  color += uEmissive;
  gl_FragColor = vec4(pow(color, vec3(1.0 / 2.2)), base.a);
}`;

function compile(gl, type, src) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new ModelError("The 3D view couldn't start on this device.", "render");
  return sh;
}

/**
 * Draw a parsed model into a canvas. The view redraws only when the shared
 * orbit changes or the canvas resizes.
 */
export function createModelView(canvas, model, orbit, opts = {}) {
  const gl = canvas.getContext("webgl2", { antialias: true, alpha: true, premultipliedAlpha: true }) ?? canvas.getContext("webgl", { antialias: true, alpha: true });
  if (!gl) throw new ModelError("This browser can't show 3D models (WebGL is unavailable).", "render");
  const webgl2 = typeof WebGL2RenderingContext !== "undefined" && gl instanceof WebGL2RenderingContext;
  const uint32 = webgl2 || gl.getExtension("OES_element_index_uint");
  const prog = gl.createProgram();
  gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, VS));
  gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, FS));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new ModelError("The 3D view couldn't start on this device.", "render");
  const loc = (n) => gl.getAttribLocation(prog, n);
  const uni = Object.fromEntries(["uViewProj", "uBase", "uEmissive", "uTex", "uHasTex", "uMask", "uCutoff", "uUnlit", "uRough", "uEye", "uKey"].map((n) => [n, gl.getUniformLocation(prog, n)]));
  const A = { pos: loc("aPos"), nor: loc("aNor"), uv: loc("aUv"), col: loc("aCol") };

  const textures = new Map();
  const pot = (n) => (n & (n - 1)) === 0;
  for (const [index, bmp] of model.images) {
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bmp);
    const mip = webgl2 || (pot(bmp.width) && pot(bmp.height));
    if (mip) gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mip ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    textures.set(index, { tex, mip });
  }

  const buffers = [];
  const upload = (target, data) => {
    const b = gl.createBuffer();
    gl.bindBuffer(target, b);
    gl.bufferData(target, data, gl.STATIC_DRAW);
    buffers.push(b);
    return b;
  };
  const prims = model.primitives.map((p) => {
    let index = null;
    let type = null;
    if (p.index) {
      const max = p.index.reduce((m, x) => (x > m ? x : m), 0);
      if (max < 65536) {
        index = upload(gl.ELEMENT_ARRAY_BUFFER, Uint16Array.from(p.index));
        type = gl.UNSIGNED_SHORT;
      } else if (uint32) {
        index = upload(gl.ELEMENT_ARRAY_BUFFER, p.index);
        type = gl.UNSIGNED_INT;
      } else throw new ModelError("This model is too detailed for this device's 3D support.", "render");
    }
    const tex = p.texture ? textures.get(p.texture.image) : null;
    return {
      pos: upload(gl.ARRAY_BUFFER, p.P),
      nor: upload(gl.ARRAY_BUFFER, p.N),
      uv: p.UV && tex ? upload(gl.ARRAY_BUFFER, p.UV) : null,
      col: p.COL ? upload(gl.ARRAY_BUFFER, p.COL) : null,
      index,
      type,
      count: p.count,
      material: p.material,
      tex,
      wrap: p.texture,
      center: p.center,
    };
  });

  let frame = 0;
  let lost = false;
  const draw = () => {
    frame = 0;
    if (lost) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(1, Math.round(canvas.clientWidth * dpr));
    const h = Math.max(1, Math.round(canvas.clientHeight * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    gl.viewport(0, 0, w, h);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.useProgram(prog);

    const frameBounds = opts.frame?.() ?? model.bounds;
    const fov = 0.62;
    const aspect = w / h;
    const fit = frameBounds.radius / Math.sin(fov / 2) / Math.min(1, aspect);
    const dist = fit * 1.05 * orbit.zoom;
    const c = frameBounds.center;
    const eye = [c[0] + dist * Math.cos(orbit.pitch) * Math.sin(orbit.yaw), c[1] + dist * Math.sin(orbit.pitch), c[2] + dist * Math.cos(orbit.pitch) * Math.cos(orbit.yaw)];
    const view = lookAt(eye, c, [0, 1, 0]);
    const proj = perspective(fov, aspect, dist / 200, dist * 10 + frameBounds.radius * 4);
    gl.uniformMatrix4fv(uni.uViewProj, false, mul(proj, view));
    gl.uniform3fv(uni.uEye, eye);
    // Key light from the upper left of the camera, so the model stays lit as it turns.
    const fwd = [c[0] - eye[0], c[1] - eye[1], c[2] - eye[2]].map((x) => x / dist);
    const right = [Math.cos(orbit.yaw), 0, -Math.sin(orbit.yaw)];
    const key = [-fwd[0] - right[0] * 0.55, -fwd[1] + 0.75, -fwd[2] - right[2] * 0.55];
    const kl = Math.hypot(...key) || 1;
    gl.uniform3fv(uni.uKey, key.map((x) => x / kl));
    gl.uniform1i(uni.uTex, 0);

    const opaque = prims.filter((p) => p.material.alpha !== "BLEND");
    const blend = prims
      .filter((p) => p.material.alpha === "BLEND")
      .sort((a, b) => Math.hypot(...b.center.map((x, i) => x - eye[i])) - Math.hypot(...a.center.map((x, i) => x - eye[i])));
    gl.disable(gl.BLEND);
    gl.depthMask(true);
    for (const p of opaque) drawPrim(p);
    if (blend.length) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
      for (const p of blend) drawPrim(p);
      gl.depthMask(true);
      gl.disable(gl.BLEND);
    }
  };

  const bind = (attr, buffer, size, fallback) => {
    if (attr < 0) return;
    if (buffer) {
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.enableVertexAttribArray(attr);
      gl.vertexAttribPointer(attr, size, gl.FLOAT, false, 0, 0);
    } else {
      gl.disableVertexAttribArray(attr);
      if (size === 2) gl.vertexAttrib2f(attr, ...fallback);
      else gl.vertexAttrib4f(attr, ...fallback);
    }
  };

  function drawPrim(p) {
    const m = p.material;
    if (m.doubleSided) gl.disable(gl.CULL_FACE);
    else {
      gl.enable(gl.CULL_FACE);
      gl.cullFace(gl.BACK);
    }
    bind(A.pos, p.pos, 3);
    bind(A.nor, p.nor, 3);
    bind(A.uv, p.uv, 2, [0, 0]);
    bind(A.col, p.col, 4, [1, 1, 1, 1]);
    gl.uniform4fv(uni.uBase, m.color);
    gl.uniform3fv(uni.uEmissive, m.emissive);
    gl.uniform1f(uni.uMask, m.alpha === "MASK" ? 1 : 0);
    gl.uniform1f(uni.uCutoff, m.cutoff);
    gl.uniform1f(uni.uUnlit, m.unlit ? 1 : 0);
    gl.uniform1f(uni.uRough, Math.max(0, Math.min(1, m.roughness)));
    const hasTex = p.tex && p.uv;
    gl.uniform1f(uni.uHasTex, hasTex ? 1 : 0);
    if (hasTex) {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, p.tex.tex);
      const wrap = (mode) => (!p.tex.mip ? gl.CLAMP_TO_EDGE : mode === 33071 ? gl.CLAMP_TO_EDGE : mode === 33648 ? gl.MIRRORED_REPEAT : gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap(p.wrap.wrapS));
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap(p.wrap.wrapT));
    }
    if (p.index) {
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, p.index);
      gl.drawElements(gl.TRIANGLES, p.count, p.type, 0);
    } else gl.drawArrays(gl.TRIANGLES, 0, p.count);
  }

  const view = {
    canvas,
    redraw() {
      if (!frame) frame = requestAnimationFrame(draw);
    },
    dispose() {
      orbit.views.delete(view);
      resize.disconnect();
      if (frame) cancelAnimationFrame(frame);
      for (const b of buffers) gl.deleteBuffer(b);
      for (const { tex } of textures.values()) gl.deleteTexture(tex);
      gl.deleteProgram(prog);
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
  canvas.addEventListener("webglcontextlost", (e) => {
    e.preventDefault();
    lost = true;
    opts.onLost?.();
  });
  const resize = new ResizeObserver(() => view.redraw());
  resize.observe(canvas);
  orbit.views.add(view);
  view.redraw();
  return view;
}

/**
 * Mouse always orbits. Touch orbits (one finger) and zooms (two fingers) only
 * while `active()` is true, so the page never gets stuck inside the canvas.
 */
export function attachOrbitControls(canvas, orbit, { active = () => true } = {}) {
  const pointers = new Map();
  let pinch = 0;
  const sync = () => (canvas.style.touchAction = active() ? "none" : "pan-y pinch-zoom");
  sync();
  canvas.addEventListener("pointerdown", (e) => {
    sync();
    if (e.pointerType === "touch" && !active()) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    canvas.setPointerCapture(e.pointerId);
    canvas.classList.add("dragging");
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      pinch = Math.hypot(a.x - b.x, a.y - b.y);
    }
  });
  canvas.addEventListener("pointermove", (e) => {
    const p = pointers.get(e.pointerId);
    if (!p) return;
    if (pointers.size === 1) orbit.orbit((e.clientX - p.x) * -0.009, (e.clientY - p.y) * 0.007);
    p.x = e.clientX;
    p.y = e.clientY;
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (pinch && d) orbit.scale(pinch / d);
      pinch = d;
    }
  });
  const up = (e) => {
    pointers.delete(e.pointerId);
    pinch = 0;
    if (!pointers.size) canvas.classList.remove("dragging");
  };
  canvas.addEventListener("pointerup", up);
  canvas.addEventListener("pointercancel", up);
  // Plain wheel scrolls the page; pinch on a trackpad (ctrl+wheel) zooms.
  canvas.addEventListener(
    "wheel",
    (e) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      orbit.scale(Math.exp(e.deltaY * 0.01));
    },
    { passive: false },
  );
  canvas.addEventListener("keydown", (e) => {
    const k = e.key;
    if (k === "ArrowLeft") orbit.orbit(0.2, 0);
    else if (k === "ArrowRight") orbit.orbit(-0.2, 0);
    else if (k === "ArrowUp") orbit.orbit(0, 0.15);
    else if (k === "ArrowDown") orbit.orbit(0, -0.15);
    else if (k === "+" || k === "=") orbit.scale(1 / 1.15);
    else if (k === "-" || k === "_") orbit.scale(1.15);
    else if (k === "0" || k === "Home") orbit.reset();
    else return;
    e.preventDefault();
  });
  return { sync };
}
