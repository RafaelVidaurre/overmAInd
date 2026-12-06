import { test } from "node:test";
import assert from "node:assert/strict";

const { parseGLB, LIMITS, ModelError } = await import(new URL("../assets/viewer/model.js", import.meta.url));

// A one-triangle GLB. `edit` may change the glTF JSON before packing.
function glb(edit = (j) => j, { bin } = {}) {
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const indices = new Uint16Array([0, 1, 2, 0]); // padded to 4 bytes
  const data = bin ?? Buffer.concat([Buffer.from(positions.buffer), Buffer.from(indices.buffer)]);
  let json = {
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, translation: [10, 0, 0] }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: "VEC3" },
      { bufferView: 1, componentType: 5123, count: 3, type: "SCALAR" },
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 36 },
      { buffer: 0, byteOffset: 36, byteLength: 6 },
    ],
    buffers: [{ byteLength: data.length }],
  };
  json = edit(json);
  let text = Buffer.from(JSON.stringify(json));
  text = Buffer.concat([text, Buffer.alloc((4 - (text.length % 4)) % 4, 0x20)]);
  const chunk = (len, type) => {
    const b = Buffer.alloc(8);
    b.writeUInt32LE(len, 0);
    b.writeUInt32LE(type, 4);
    return b;
  };
  const head = Buffer.alloc(12);
  head.writeUInt32LE(0x46546c67, 0);
  head.writeUInt32LE(2, 4);
  const out = Buffer.concat([head, chunk(text.length, 0x4e4f534a), text, chunk(data.length, 0x004e4942), data]);
  out.writeUInt32LE(out.length, 8);
  return out.buffer.slice(out.byteOffset, out.byteOffset + out.length);
}

const refuses = async (buffer, kind, pattern, limits) => {
  const error = await parseGLB(buffer, limits).then(() => null, (e) => e);
  assert.ok(error instanceof ModelError, "expected a ModelError, got " + error);
  assert.equal(error.kind, kind);
  assert.match(error.message, pattern);
};

test("a self-contained GLB parses into world-space geometry", async () => {
  const model = await parseGLB(glb());
  assert.equal(model.stats.triangles, 1);
  assert.deepEqual(model.bounds.min, [10, 0, 0]);
  assert.deepEqual(model.bounds.max, [11, 1, 0]);
  assert.equal(model.primitives[0].N.length, 9, "missing normals are computed");
});

test("the GLB renderer refuses what it must not load or cannot draw", async () => {
  await refuses(glb((j) => ({ ...j, extensionsRequired: ["KHR_draco_mesh_compression"] })), "render", /Draco/);
  await refuses(glb((j) => ({ ...j, buffers: [{ byteLength: 44, uri: "https://example.com/mesh.bin" }] })), "render", /separate file/);
  await refuses(glb().slice(0, 40), "damaged", /truncated|description/);
  await refuses(new TextEncoder().encode("not a model at all").buffer, "damaged", /GLB/);
  await refuses(glb((j) => ({ ...j, accessors: [j.accessors[0], { ...j.accessors[1], count: 30 }] })), "damaged", /out of range/);
  await refuses(glb(), "limit", /too much geometry/, { ...LIMITS, triangles: 0 });
});

test("textures outside the file are skipped, never fetched", async () => {
  const model = await parseGLB(
    glb((j) => ({
      ...j,
      materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }],
      textures: [{ source: 0 }],
      images: [{ uri: "https://example.com/texture.png" }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 0 }, indices: 1, material: 0 }] }],
    })),
  );
  assert.equal(model.images.size, 0);
  assert.ok(model.warnings.some((w) => /outside the file/.test(w)));
});
