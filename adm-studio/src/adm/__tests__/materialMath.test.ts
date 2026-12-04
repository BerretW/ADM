import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { blendLayerSurface, triplanarCoordinates } from '../shaders';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');

describe('ADM material-system reference math', () => {
  it('uses signed right-handed triplanar frames and normalized axis weights', () => {
    const cases = [
      { normal: [1, 0, 0], uv: [[-6, 4], [2, -6], [2, 4]], weights: [1, 0, 0] },
      { normal: [-1, 0, 0], uv: [[6, 4], [2, -6], [2, 4]], weights: [1, 0, 0] },
      { normal: [0, -1, 0], uv: [[-6, 4], [2, 6], [2, 4]], weights: [0, 1, 0] },
      { normal: [0, 0, -1], uv: [[-6, 4], [2, -6], [-2, 4]], weights: [0, 0, 1] },
      { normal: [0, 0, 0], uv: [[-6, 4], [2, -6], [2, 4]], weights: [0, 1, 0] },
      { normal: [1, 2, 2], uv: [[-6, 4], [2, -6], [2, 4]], weights: [1 / 33, 16 / 33, 16 / 33] },
    ] as const;
    for (const testCase of cases) {
      const actual = triplanarCoordinates([1, 2, 3], testCase.normal, 2, 4);
      assert.deepEqual(actual.uv, testCase.uv);
      actual.weights.forEach((value, i) => assert.ok(Math.abs(value - testCase.weights[i]) < 1e-14));
    }
    assert.throws(() => triplanarCoordinates([1, 2, 3], [0, 1, 0], 0), /Invalid/);
    assert.throws(() => triplanarCoordinates([1, 2, 3], [0, 1, 0], 1, 17), /Invalid/);
    assert.throws(() => triplanarCoordinates([1, 2, 3], [0, Number.NaN, 0]), /Invalid/);
    assert.throws(() => triplanarCoordinates([1e308, 0, 0], [1, 0, 0], 1000), /numeric range/);
    assert.deepEqual(triplanarCoordinates([1, 2, 3], [1e308, 1e308, 0]).weights, [0.5, 0.5, 0]);
  });

  it('matches the shared linear layer-composition vectors', () => {
    const fixturePath = path.join(
      repoRoot,
      'adm-standard',
      'fixtures',
      'expectations',
      'material_layer_blending_v1.json',
    );
    const fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8')) as {
      extension: string;
      cases: Array<{
        name: string;
        weights: number[];
        baseColors: number[][];
        metallic: number[];
        roughness: number[];
        emissive: number[][];
        expected: {
          base_color: number[];
          metallic: number;
          roughness: number;
          emissive: number[];
        };
      }>;
    };
    assert.equal(fixture.extension, 'ADM_material_system_v1.reference_math@1.0.0');
    for (const testCase of fixture.cases) {
      const actual = blendLayerSurface(
        testCase.weights,
        testCase.baseColors,
        testCase.metallic,
        testCase.roughness,
        testCase.emissive,
      );
      const assertVector = (values: number[], expected: number[]) => {
        assert.equal(values.length, expected.length, testCase.name);
        values.forEach((value, index) => {
          assert.ok(Math.abs(value - expected[index]) <= 1e-14, testCase.name);
        });
      };
      assertVector(actual.base_color, testCase.expected.base_color);
      assert.ok(Math.abs(actual.metallic - testCase.expected.metallic) <= 1e-14, testCase.name);
      assert.ok(Math.abs(actual.roughness - testCase.expected.roughness) <= 1e-14, testCase.name);
      assertVector(actual.emissive, testCase.expected.emissive);
    }
  });

  it('rejects invalid weights, property lengths, and vector dimensions', () => {
    const colors = [[1, 1, 1, 1]];
    const metallic = [0];
    const roughness = [0.5];
    const emissive = [[0, 0, 0]];
    assert.throws(() => blendLayerSurface([], colors, metallic, roughness, emissive));
    assert.throws(() => blendLayerSurface([-1], colors, metallic, roughness, emissive));
    assert.throws(() => blendLayerSurface([1, 1], colors, metallic, roughness, emissive));
    assert.throws(() => blendLayerSurface([1], [[1, 1, 1]], metallic, roughness, emissive));
    assert.throws(() => blendLayerSurface([1], [[Number.NaN, 1, 1, 1]], metallic, roughness, emissive));
  });
});
