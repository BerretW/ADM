import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { convert3DVehicleToAdm } from '../fivemVehicleConverter';
import { generateHumanoidAdm } from '../humanoidGenerator';
import { parseAndValidateAdm } from '../validator';
import { assembleAdmWorldContainer } from '../worldLoader';
import { unsupportedPreviewExtensions } from '../viewportShader';
import type { AdmWorldJsonManifest, LoadedAdmWorldTile } from '../worldLoader';
import type { AdmModelDocument, ParsedAdmContainer } from '../types';

function assertBlenderValid(admBytes: Uint8Array) {
  const result = spawnSync(process.env.ADM_PYTHON || 'python', [
    '-c',
    [
      'import sys',
      'from adm_blender.core.validate import validate_bytes',
      'result = validate_bytes(sys.stdin.buffer.read())',
      'print("\\n".join(str(issue) for issue in result.errors))',
      'sys.exit(0 if result.ok else 1)',
    ].join('\n'),
  ], {
    cwd: path.resolve(process.cwd(), '..'),
    input: Buffer.from(admBytes),
    encoding: 'utf8',
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, `Blender validation failed:\n${result.stdout}\n${result.stderr}`);
}

describe('Studio interoperability with the Blender validator', () => {
  for (const mode of ['skinned', 'rigid'] as const) {
    for (const includeLods of [false, true]) {
      for (const includeSocketsAndHitboxes of [false, true]) {
        it(`${mode}, LODs=${includeLods}, sockets=${includeSocketsAndHitboxes}`, () => {
          const { admBytes } = generateHumanoidAdm({ mode, includeLods, includeSocketsAndHitboxes });
          assertBlenderValid(admBytes);
        });
      }
    }
  }
  for (const name of ['x000_y000', 'x000_y001', 'x001_y000', 'x001_y001']) {
    it(`validates reference tile ${name}`, () => {
      assertBlenderValid(fs.readFileSync(path.resolve(
        process.cwd(), 'public', 'assets', 'adm', 'reference_world', `${name}.adm`,
      )));
    });
  }
  for (const worldName of ['basic_world', 'reference_world']) {
    it(`validates the Studio-assembled ${worldName}`, () => {
      const root = path.resolve(process.cwd(), 'public', 'assets', 'adm', worldName);
      const manifest: AdmWorldJsonManifest = JSON.parse(fs.readFileSync(path.join(root, 'world.json'), 'utf8'));
      const tiles: LoadedAdmWorldTile[] = Object.entries(manifest.tiles).map(([id, meta], i) => ({
        id,
        fileName: meta.file,
        ix: i % 2,
        iy: Math.floor(i / 2),
        origin_m: meta.origin_m,
        size_m: meta.size_m,
        container: parseAndValidateAdm(fs.readFileSync(path.join(root, meta.file)), meta.file) as ParsedAdmContainer<AdmModelDocument>,
      }));
      const assembled = assembleAdmWorldContainer({
        name: worldName, manifest, tiles, resolvedExternalTextureCount: 0,
      }, 'ALL');
      assert.equal(assembled.ok, true, JSON.stringify(assembled.issues));
      assertBlenderValid(assembled.rawBytes);
      if (worldName === 'basic_world') {
        assert.deepEqual(unsupportedPreviewExtensions(assembled.doc?.extensionsRequired), []);
      }
    });
  }
  it('validates a converted OBJ vehicle and its animation', async () => {
    const obj = 'o chassis\nv -1 0 -2\nv 1 0 -2\nv 1 1 2\nv -1 1 2\nf 1 2 3\nf 1 3 4\n';
    const vehicle = await convert3DVehicleToAdm('car.obj', new TextEncoder().encode(obj));
    for (const [fileName, bytes] of [
      ['car.adm', vehicle.admBytes],
      ['car.adm_anim', vehicle.animBytes],
    ] as const) {
      const studio = parseAndValidateAdm(bytes, fileName);
      assert.equal(studio.ok, true, JSON.stringify(studio.issues));
      assertBlenderValid(bytes);
    }
  });
});
