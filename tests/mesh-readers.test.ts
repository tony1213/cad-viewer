import { describe, expect, it } from 'vitest';
import { creaseNormals, uniquePairs, weldPositions } from '../src/core/mesh/build';
import { readDae } from '../src/core/mesh/dae';
import { readGltf } from '../src/core/mesh/gltf';
import { importMesh } from '../src/core/mesh/import';
import { readObj } from '../src/core/mesh/obj';
import { readPly } from '../src/core/mesh/ply';
import { readStl } from '../src/core/mesh/stl';
import { parseNumber } from '../src/core/mesh/text';
import { cubeMesh } from './helpers/fbx-writer';

const text = (s: string) => new TextEncoder().encode(s);

/** The unit cube's 12 triangles as a soup of 36 corners. */
function cubeSoup(size = 1): number[][] {
  const c = cubeMesh('Cube', size);
  const tris: number[][] = [];
  for (const p of c.polygons) {
    for (const t of [
      [p[0], p[1], p[2]],
      [p[0], p[2], p[3]],
    ]) {
      tris.push(t.flatMap((v) => c.vertices.slice(3 * v, 3 * v + 3)));
    }
  }
  return tris;
}

function binaryStl(tris: number[][]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(84 + 50 * tris.length);
  const view = new DataView(out.buffer);
  out.set(text('solid exported by a binary writer'));
  view.setUint32(80, tris.length, true);
  tris.forEach((t, i) => t.forEach((v, k) => view.setFloat32(84 + 50 * i + 12 + 4 * k, v, true)));
  return out;
}

function asciiStl(name: string, tris: number[][]): string {
  const facets = tris
    .map((t) => `  facet normal 0 0 0\n    outer loop\n${[0, 1, 2].map((k) => `      vertex ${t[3 * k]} ${t[3 * k + 1]} ${t[3 * k + 2]}`).join('\n')}\n    endloop\n  endfacet`)
    .join('\n');
  return `solid ${name}\n${facets}\nendsolid ${name}\n`;
}

/** Every normal of a mesh is one of the six axis directions. */
function axisNormals(normal: Float32Array): boolean {
  for (let i = 0; i < normal.length; i += 3) {
    const sorted = [Math.abs(normal[i]), Math.abs(normal[i + 1]), Math.abs(normal[i + 2])].sort();
    if (Math.abs(sorted[2] - 1) > 1e-6 || sorted[1] > 1e-6) return false;
  }
  return true;
}

describe('mesh building blocks', () => {
  it('parses numbers from bytes', () => {
    const n = (s: string) => parseNumber(text(s), 0, s.length);
    expect(n('12')).toBe(12);
    expect(n('-0.5')).toBe(-0.5);
    expect(n('+3.25e2')).toBe(325);
    expect(n('1E-3')).toBeCloseTo(0.001, 12);
    expect(n('.5')).toBe(0.5);
    expect(n('nan')).toBeNaN();
    expect(n('1.2.3')).toBeNaN();
  });

  it('welds identical corners (−0 and +0 alike)', () => {
    const w = weldPositions(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, -0, 0, 0, 0, 1, 0, 1, 1, 0]));
    expect(w.position.length / 3).toBe(4);
    expect(Array.from(w.index)).toEqual([0, 1, 2, 0, 2, 3]);
  });

  it('keeps one vertex per distinct pair', () => {
    const u = uniquePairs([5, 5, 7, 5], [1, 2, 1, 1], 4);
    expect(Array.from(u.corner)).toEqual([0, 1, 2, 0]);
    expect(Array.from(u.first)).toEqual([5, 5, 7]);
    expect(Array.from(u.second!)).toEqual([1, 2, 1]);
  });

  it('splits vertices at sharp edges and keeps flat faces shared', () => {
    const soup = new Float32Array(cubeSoup().flat());
    const w = weldPositions(soup);
    expect(w.position.length / 3).toBe(8);
    const c = creaseNormals(w.position, w.index);
    // every cube corner has three faces at right angles: three vertices
    expect(c.position.length / 3).toBe(24);
    expect(c.index.length).toBe(36);
    expect(axisNormals(c.normal)).toBe(true);
    // a gentle fold (10°) stays smooth: one vertex per position
    const fold = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0, 0, 0, 0, 0, 1, 0, -1, 0, 0.176, -1, 1, 0.176]);
    const fw = weldPositions(new Float32Array([...fold.slice(0, 9), ...fold.slice(3, 6), ...fold.slice(9, 12), ...fold.slice(6, 9), ...fold.slice(12, 21), ...fold.slice(15, 18), ...fold.slice(21, 24), ...fold.slice(18, 21)]));
    const fc = creaseNormals(fw.position, fw.index);
    expect(fc.position.length).toBe(fw.position.length);
  });
});

describe('STL', () => {
  it('reads binary files into an indexed mesh with crease normals', () => {
    const [m] = readStl(binaryStl(cubeSoup(10)));
    expect(m.index.length).toBe(36);
    expect(m.position.length / 3).toBe(24);
    expect(axisNormals(m.normal!)).toBe(true);
    expect(Math.max(...m.position)).toBe(10);
    expect(m.weld!.length).toBe(24);
  });

  it('reads ASCII files, one mesh per solid', () => {
    const tris = cubeSoup();
    const meshes = readStl(text(`${asciiStl('base', tris.slice(0, 6))}${asciiStl('lid part', tris.slice(6))}`));
    expect(meshes.map((m) => m.name)).toEqual(['base', 'lid part']);
    expect(meshes[0].index.length + meshes[1].index.length).toBe(36);
  });

  it('opens as a scene with one part per solid', async () => {
    const tris = cubeSoup();
    const r = await importMesh('stl', text(`${asciiStl('a', tris.slice(0, 6))}${asciiStl('b', tris.slice(6))}`));
    expect(r.root.children.map((c) => c.name)).toEqual(['a', 'b']);
    expect(r.stats.triangles).toBe(12);
    expect(r.upAxis).toBeUndefined();
    // a unit cube: too small for millimetres, so metres (as meshes from robot packages are)
    expect(r.mm).toBe(1000);
    expect(r.stats.details).toContainEqual(['单位', '米（文件不记录单位；模型很小，推测为米）']);
    const big = await importMesh('stl', binaryStl(cubeSoup(40)));
    expect(big.mm).toBe(1);
  });
});

describe('OBJ', () => {
  const cube = cubeMesh('Cube', 2);
  const v = Array.from({ length: 8 }, (_, i) => `v ${cube.vertices.slice(3 * i, 3 * i + 3).join(' ')}`).join('\n');

  it('reads objects, material groups and missing normals', () => {
    const faces = cube.polygons.map((p) => `f ${p.map((i) => i + 1).join(' ')}`);
    const src = `# test\nmtllib cube.mtl\n${v}\no Body\nusemtl red\n${faces.slice(0, 3).join('\n')}\nusemtl blue\n${faces.slice(3, 5).join('\n')}\no Lid\n${faces[5]}\n`;
    const r = readObj(text(src));
    expect(r.mtllibs).toEqual(['cube.mtl']);
    expect(r.meshes.map((m) => m.name)).toEqual(['Body', 'Lid']);
    const body = r.meshes[0];
    expect(body.index.length).toBe(5 * 6);
    expect(body.groups!.map((g) => g.count)).toEqual([18, 12]);
    expect(r.groupMaterials[0]).toEqual(['red', 'blue']);
    expect(axisNormals(body.normal!)).toBe(true);
    // the lid is one quad: four corners of one flat face
    expect(r.meshes[1].position.length / 3).toBe(4);
  });

  it('uses the file normals, negative indices and vertex colours', () => {
    const src = 'v 0 0 0 1 0 0\nv 1 0 0 0 1 0\nv 0 1 0 0 0 1\nvn 0 0 1\nvt 0 0\nf -3/1/1 -2/1/1 -1/1/1\n';
    const [m] = readObj(text(src)).meshes;
    expect(Array.from(m.index)).toEqual([0, 1, 2]);
    expect(Array.from(m.normal!)).toEqual([0, 0, 1, 0, 0, 1, 0, 0, 1]);
    expect(Array.from(m.vertexColors!.slice(0, 3))).toEqual([1, 0, 0]);
  });

  it('refuses faces that point past the vertices', () => {
    expect(() => readObj(text('v 0 0 0\nf 1 2 3\n'))).toThrow(/不存在的顶点/);
  });
});

describe('PLY', () => {
  const header = (format: string, faces: number, extra = '') =>
    `ply\nformat ${format} 1.0\ncomment made by a test\nelement vertex 4\nproperty float x\nproperty float y\nproperty float z\nproperty uchar red\nproperty uchar green\nproperty uchar blue\n${extra}element face ${faces}\nproperty list uchar int vertex_indices\nend_header\n`;
  const quad = [0, 0, 0, 255, 0, 0, 1, 0, 0, 0, 255, 0, 1, 1, 0, 0, 0, 255, 0, 1, 0, 255, 255, 255];

  it('reads binary little-endian files with colours and quads', () => {
    const head = text(header('binary_little_endian', 1));
    const body = new Uint8Array(4 * 15 + 1 + 16);
    const view = new DataView(body.buffer);
    for (let i = 0; i < 4; i++) {
      for (let k = 0; k < 3; k++) view.setFloat32(15 * i + 4 * k, quad[6 * i + k], true);
      for (let k = 0; k < 3; k++) view.setUint8(15 * i + 12 + k, quad[6 * i + 3 + k]);
    }
    view.setUint8(60, 4);
    [0, 1, 2, 3].forEach((v, k) => view.setInt32(61 + 4 * k, v, true));
    const m = readPly(new Uint8Array([...head, ...body]));
    expect(Array.from(m.index)).toEqual([0, 1, 2, 0, 2, 3]);
    expect(Array.from(m.position.slice(6, 9))).toEqual([1, 1, 0]);
    // colours: linear RGBA uint16
    expect(Array.from(m.vertexColors!.slice(0, 4))).toEqual([65535, 0, 0, 65535]);
    expect(m.normal![2]).toBeCloseTo(1, 6);
  });

  it('reads ASCII files and skips other elements', () => {
    const rows = [0, 1, 2, 3].map((i) => quad.slice(6 * i, 6 * i + 6).join(' ')).join('\n');
    // an edge element between vertices and faces, as some scanners write
    const src = `${header('ascii', 1, 'element edge 1\nproperty int vertex1\nproperty int vertex2\n')}${rows}\n0 1\n3 0 1 2\n`;
    const m = readPly(text(src));
    expect(Array.from(m.index)).toEqual([0, 1, 2]);
  });

  it('refuses point clouds', () => {
    const src = 'ply\nformat ascii 1.0\nelement vertex 2\nproperty float x\nproperty float y\nproperty float z\nend_header\n0 0 0\n1 1 1\n';
    expect(() => readPly(text(src))).toThrow(/点云/);
  });
});

describe('COLLADA', () => {
  const dae = (extra = '') => `<?xml version="1.0" encoding="utf-8"?>
<COLLADA xmlns="http://www.collada.org/2005/11/COLLADASchema" version="1.4.1">
  <asset><contributor><authoring_tool>Test exporter</authoring_tool></contributor><unit name="millimeter" meter="0.001"/><up_axis>Z_UP</up_axis></asset>
  <library_effects>
    <effect id="red-fx"><profile_COMMON><technique sid="common"><phong><diffuse><color>0.8 0.1 0.1 1</color></diffuse></phong></technique></profile_COMMON></effect>
  </library_effects>
  <library_materials><material id="red" name="red"><instance_effect url="#red-fx"/></material></library_materials>
  <library_geometries>
    <geometry id="quad" name="Quad"><mesh>
      <source id="quad-pos"><float_array id="quad-pos-array" count="12">0 0 0 1 0 0 1 1 0 0 1 0</float_array>
        <technique_common><accessor source="#quad-pos-array" count="4" stride="3"/></technique_common></source>
      <vertices id="quad-vtx"><input semantic="POSITION" source="#quad-pos"/></vertices>
      <polylist material="mat" count="1"><input semantic="VERTEX" source="#quad-vtx" offset="0"/><vcount>4</vcount><p>0 1 2 3</p></polylist>
    </mesh></geometry>
  </library_geometries>
  <library_visual_scenes><visual_scene id="scene">
    <node id="n1" name="Part &amp; base"><translate>10 0 0</translate><rotate>0 0 1 90</rotate>
      <instance_geometry url="#quad"><bind_material><technique_common><instance_material symbol="mat" target="#red"/></technique_common></bind_material></instance_geometry>
      ${extra}
    </node>
  </visual_scene></library_visual_scenes>
  <scene><instance_visual_scene url="#scene"/></scene>
</COLLADA>`;

  it('reads geometry, transforms, units, up axis and material colours', () => {
    const r = readDae(text(dae()));
    expect(r.mm).toBeCloseTo(1, 9);
    expect(r.upAxis).toBe('+Z');
    expect(r.generator).toBe('Test exporter');
    const part = r.root.children[0];
    expect(part.name).toBe('Part & base');
    // translate, then rotate 90° about z: column-major, translation in elements 12..14
    expect(part.matrix![12]).toBeCloseTo(10, 9);
    expect(part.matrix![0]).toBeCloseTo(0, 9);
    expect(part.matrix![1]).toBeCloseTo(1, 9);
    expect(r.meshes).toHaveLength(1);
    const m = r.meshes[0];
    expect(m.color).toEqual([0.8, 0.1, 0.1]);
    expect(m.index.length).toBe(6);
    expect(m.position.length / 3).toBe(4);
    expect(m.normal![2]).toBeCloseTo(1, 6);
  });

  it('shares geometry between nodes and follows node instances', () => {
    const r = readDae(text(dae('<node name="copy"><instance_geometry url="#quad"/></node>')));
    // the bound and the unbound instance differ in colour: two meshes over the same arrays
    expect(r.meshes).toHaveLength(2);
    expect(r.meshes[1].position).toBe(r.meshes[0].position);
    expect(r.meshes[1].color).toBeNull();
    expect(r.root.children[0].children[0].name).toBe('copy');
  });
});

describe('glTF', () => {
  /** A .glb with one red triangle in a node moved by (1, 2, 3). */
  function glb(json: Record<string, unknown>, bin: Uint8Array): Uint8Array<ArrayBuffer> {
    const pad = (b: Uint8Array, fill: number) => {
      const out = new Uint8Array(Math.ceil(b.length / 4) * 4).fill(fill);
      out.set(b);
      return out;
    };
    const j = pad(text(JSON.stringify(json)), 0x20);
    const b = pad(bin, 0);
    const out = new Uint8Array(12 + 8 + j.length + 8 + b.length);
    const view = new DataView(out.buffer);
    view.setUint32(0, 0x46546c67, true);
    view.setUint32(4, 2, true);
    view.setUint32(8, out.length, true);
    view.setUint32(12, j.length, true);
    view.setUint32(16, 0x4e4f534a, true);
    out.set(j, 20);
    view.setUint32(20 + j.length, b.length, true);
    view.setUint32(24 + j.length, 0x004e4942, true);
    out.set(b, 28 + j.length);
    return out;
  }
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const triangle = () =>
    glb(
      {
        asset: { version: '2.0', generator: 'test writer' },
        scene: 0,
        scenes: [{ nodes: [0] }],
        nodes: [{ name: 'Tri', mesh: 0, translation: [1, 2, 3] }],
        meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }],
        materials: [{ pbrMetallicRoughness: { baseColorFactor: [1, 0, 0, 1] } }],
        accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] }],
        bufferViews: [{ buffer: 0, byteLength: 36 }],
        buffers: [{ byteLength: 36 }],
      },
      new Uint8Array(positions.buffer),
    );

  it('reads nodes, geometry and material colours (metres, +Y up)', async () => {
    const r = await importMesh('gltf', triangle());
    expect(r.mm).toBe(1000);
    expect(r.upAxis).toBe('+Y');
    expect(r.stats.details).toContainEqual(['生成软件', 'test writer']);
    const node = r.root.children[0];
    expect(node.name).toBe('Tri');
    expect(node.matrix!.slice(12, 15)).toEqual([1, 2, 3]);
    const m = r.meshes[node.meshes[0]];
    expect(m.index.length).toBe(3);
    expect(m.color![0]).toBeCloseTo(1, 6);
    expect(m.color![1]).toBeCloseTo(0, 6);
    expect(m.normal![2]).toBeCloseTo(1, 6);
  });

  it('refuses data in other files and Draco compression', async () => {
    const external = text(JSON.stringify({ asset: { version: '2.0' }, buffers: [{ uri: 'model%20data.bin', byteLength: 36 }] }));
    await expect(readGltf(external)).rejects.toThrow('另一个文件「model data.bin」');
    const draco = text(JSON.stringify({ asset: { version: '2.0' }, extensionsRequired: ['KHR_draco_mesh_compression'] }));
    await expect(readGltf(draco)).rejects.toThrow(/Draco/);
  });
});
