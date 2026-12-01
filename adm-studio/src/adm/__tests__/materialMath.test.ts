import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { blendLayerSurface } from '../shaders';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');

describe('ADM material-system reference math', () => {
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
