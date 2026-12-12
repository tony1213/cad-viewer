import { describe, expect, it } from 'vitest';
import { assertAvailable, detectFormat, extensionOf, sniffFormat, supportedLabel } from '../src/formats';

const bytes = (s: string) => new TextEncoder().encode(s);

describe('extensionOf', () => {
  it('lower-cases the last extension', () => {
    expect(extensionOf('升降机构组件-V1.STEP')).toBe('step');
    expect(extensionOf('a.b.Stp ')).toBe('stp');
    expect(extensionOf('wx_file_1700000000')).toBe('');
  });
});

describe('detectFormat', () => {
  it('goes by the extension first', () => {
    expect(detectFormat('part.stp', new Uint8Array())).toBe('step');
    expect(detectFormat('part.IGS', new Uint8Array())).toBe('iges');
    expect(detectFormat('shape.brp', new Uint8Array())).toBe('brep');
    expect(detectFormat('scene.glb', new Uint8Array())).toBe('gltf');
    expect(detectFormat('robot.URDF', new Uint8Array())).toBe('urdf');
  });

  it('recognises renamed files (chat apps, downloads) by their first bytes', () => {
    expect(detectFormat('wx_file_123', bytes('ISO-10303-21;\nHEADER;\n'))).toBe('step');
    expect(detectFormat('model.step.1', bytes('ISO-10303-21;\n'))).toBe('step');
    expect(detectFormat('download', bytes(`${'IGES file written by CAD'.padEnd(72)}S      1\n`))).toBe('iges');
  });

  it('refuses unknown files with a Chinese message', () => {
    expect(() => detectFormat('notes.txt', bytes('hello'))).toThrow(/无法识别「notes\.txt」的格式/);
  });
});

describe('sniffFormat', () => {
  it('knows the headers', () => {
    expect(sniffFormat(bytes('DBRep_DrawableShape\n\nCASCADE Topology V1, (c) Matra-Datavision\n'))).toBe('brep');
    expect(sniffFormat(bytes('Kaydara FBX Binary  \0\x1a\0'))).toBe('fbx');
    expect(sniffFormat(bytes('; FBX 7.4.0 project file\n'))).toBe('fbx');
    expect(sniffFormat(bytes('glTF\x02\0\0\0'))).toBe('gltf');
    expect(sniffFormat(bytes('ply\nformat binary_little_endian 1.0\n'))).toBe('ply');
    expect(sniffFormat(bytes('<?xml version="1.0"?>\n<COLLADA xmlns="http://www.collada.org/2005/11/COLLADASchema">'))).toBe('dae');
    expect(sniffFormat(bytes('<?xml version="1.0"?>\n<robot name="arm">'))).toBe('urdf');
    expect(sniffFormat(bytes('solid cube\n'))).toBeNull();
    expect(sniffFormat(bytes('solid cube\n  facet normal 0 0 1\n'))).toBe('stl');
    expect(sniffFormat(bytes('# Blender 4.2\nmtllib cube.mtl\no Cube\nv 1 1 1\n'))).toBe('obj');
    expect(sniffFormat(bytes('{\n  "asset": { "version": "2.0" },\n'))).toBe('gltf');
  });

  it('recognises binary STL by its size (its header is free text)', () => {
    const head = new Uint8Array(84);
    head.set(bytes('exported by some CAD'));
    new DataView(head.buffer).setUint32(80, 12, true);
    expect(sniffFormat(head, 84 + 12 * 50)).toBe('stl');
    expect(sniffFormat(head, 84 + 12 * 50 + 1)).toBeNull();
    expect(sniffFormat(head)).toBeNull();
    expect(detectFormat('wx_file_7', head, 684)).toBe('stl');
  });
});

describe('availability', () => {
  it('lists what this build opens', () => {
    expect(supportedLabel()).toBe('STEP、IGES、BREP、FBX、STL、OBJ、PLY、DAE、glTF');
    expect(assertAvailable('step').family).toBe('occt');
    expect(assertAvailable('fbx').family).toBe('fbx');
    expect(assertAvailable('ply').family).toBe('mesh');
  });

  it('refuses recognised formats whose importer is not in this build yet', () => {
    expect(() => assertAvailable('urdf')).toThrow('暂不支持 URDF 文件，后续版本会加入。目前支持 STEP、IGES、BREP、FBX、STL、OBJ、PLY、DAE、glTF。');
  });
});
