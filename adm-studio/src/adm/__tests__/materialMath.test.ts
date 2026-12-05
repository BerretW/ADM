import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  blendLayerSurface,
  materialDistanceLodFactor,
  materialSystemAntiTilingBlend,
  materialSystemAntiTilingBlendNormal,
  materialSystemAntiTilingDerivatives,
  materialSystemAntiTilingNormal,
  materialSystemAntiTilingTaps,
  materialSystemStochasticBlend,
  materialSystemStochasticBlendNormal,
  materialSystemStochasticDerivatives,
  materialSystemStochasticTaps,
  triplanarCoordinates,
} from '../shaders';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');

describe('ADM material-system reference math', () => {
  it('matches smooth detail-quality transitions for material distance LOD', () => {
    const fixturePath = path.join(
      repoRoot,
      'adm-standard',
      'fixtures',
      'expectations',
      'material_system_distance_lod_v1.json',
    );
    const fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8')) as {
      reference: string;
      parameters: {
        near_distance_m: number;
        far_distance_m: number;
        transition_width_m: number;
      };
      vectors: Array<{ name: string; distanceMeters: number; detailQuality: number }>;
    };
    assert.equal(fixture.reference, 'adm-studio-detail-distance-lod-reference-v1');
    for (const vector of fixture.vectors) {
      const actual = materialDistanceLodFactor(
        vector.distanceMeters,
        fixture.parameters.near_distance_m,
        fixture.parameters.far_distance_m,
        fixture.parameters.transition_width_m,
      );
      assert.ok(Math.abs(actual - vector.detailQuality) <= 1e-14, vector.name);
    }
    assert.equal(materialDistanceLodFactor(90, 0, 100, 0), 1);
    assert.equal(materialDistanceLodFactor(100, 0, 100, 0), 0);
    assert.equal(materialDistanceLodFactor(0, 10, 100, 200), 1);
    assert.throws(() => materialDistanceLodFactor(-1, 0, 100, 20), /Invalid/);
    assert.throws(() => materialDistanceLodFactor(10, 10, 10, 0), /Invalid/);
    assert.throws(() => materialDistanceLodFactor(10, 0, 100, Number.NaN), /Invalid/);
  });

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

  it('matches deterministic material-system anti-tiling reference vectors', () => {
    const vector = JSON.parse(fs.readFileSync(path.join(
      repoRoot,
      'adm-standard',
      'fixtures',
      'expectations',
      'material_system_anti_tiling_v1.json',
    ), 'utf8')) as {
      reference: string;
      uv: [number, number];
      seed: number;
      cellSize: number;
      taps: Array<{ uv: [number, number]; weight: number; transform: [[number, number], [number, number]] }>;
      derivatives: {
        duvdx: [number, number];
        duvdy: [number, number];
        transform: [[number, number], [number, number]];
        cellSize: number;
        expected: [[number, number], [number, number]];
      };
      normal: {
        sample: [number, number, number];
        transform: [[number, number], [number, number]];
        expected: [number, number, number];
      };
      normalBlend: {
        base: [number, number, number];
        samples: [number, number, number][];
        strength: number;
        expected: [number, number, number];
      };
      blend: {
        base: number[];
        samples: number[][];
        strength: number;
        expected: number[];
      };
    };
    assert.equal(vector.reference, 'material-system-anti-tiling-reference-v1');
    const taps = materialSystemAntiTilingTaps(vector.uv, vector.seed, vector.cellSize);
    for (const [index, tap] of taps.entries()) {
      assert.deepEqual(tap.uv, vector.taps[index].uv);
      assert.equal(tap.weight, vector.taps[index].weight);
      assert.deepEqual(tap.transform, vector.taps[index].transform);
    }
    assert.equal(taps.reduce((sum, tap) => sum + tap.weight, 0), 1);
    assert.deepEqual(
      materialSystemAntiTilingDerivatives(
        vector.derivatives.duvdx,
        vector.derivatives.duvdy,
        vector.derivatives.transform,
        vector.derivatives.cellSize,
      ),
      vector.derivatives.expected,
    );
    assert.deepEqual(
      materialSystemAntiTilingNormal(vector.normal.sample, vector.normal.transform),
      vector.normal.expected,
    );
    const normalBlend = materialSystemAntiTilingBlendNormal(
      vector.normalBlend.base,
      taps,
      vector.normalBlend.samples,
      vector.normalBlend.strength,
    );
    normalBlend.forEach((value, index) => {
      assert.ok(Math.abs(value - vector.normalBlend.expected[index]) < 1e-14);
    });
    const blended = materialSystemAntiTilingBlend(
      vector.blend.base,
      taps,
      vector.blend.samples,
      vector.blend.strength,
    );
    blended.forEach((value, index) => assert.ok(Math.abs(value - vector.blend.expected[index]) < 1e-14));
  });

  it('rejects invalid material-system anti-tiling inputs', () => {
    assert.throws(() => materialSystemAntiTilingTaps([0, 0], -1), /Invalid/);
    assert.throws(() => materialSystemAntiTilingTaps([0, Number.NaN]), /Invalid/);
    assert.throws(() => materialSystemAntiTilingTaps([0, 0], 0, 0), /Invalid/);
    assert.throws(() => materialSystemAntiTilingTaps([0x80000000, 0]), /signed 32-bit/);
    const taps = materialSystemAntiTilingTaps([0.25, 0.75], 37);
    assert.throws(
      () => materialSystemAntiTilingBlend([1], taps, [[1], [1], [1]], 1),
      /Invalid/,
    );
    assert.throws(
      () => materialSystemAntiTilingBlend([1], taps, [[1], [1], [1], [1]], 2),
      /Invalid/,
    );
    assert.throws(
      () => materialSystemAntiTilingDerivatives([0, 0], [1, 1], [[1, 1], [0, 1]], 1),
      /orthogonal/,
    );
    assert.throws(
      () => materialSystemAntiTilingNormal([0, 0, 1], [[1, 1], [0, 1]]),
      /orthogonal/,
    );
  });

  it('matches deterministic material-system stochastic-sampling reference vectors', () => {
    const vector = JSON.parse(fs.readFileSync(path.join(
      repoRoot,
      'adm-standard',
      'fixtures',
      'expectations',
      'material_system_stochastic_sampling_v1.json',
    ), 'utf8')) as {
      reference: string;
      uv: [number, number];
      seed: number;
      cellSize: number;
      offsetStrength: number;
      blendSharpness: number;
      taps: Array<{ uv: [number, number]; weight: number }>;
      derivatives: {
        duvdx: [number, number];
        duvdy: [number, number];
        expected: [[number, number], [number, number]];
      };
      blend: {
        base: number[];
        samples: number[][];
        variationStrength: number;
        expected: number[];
      };
      normalBlend: {
        base: [number, number, number];
        samples: [number, number, number][];
        variationStrength: number;
        expected: [number, number, number];
      };
    };
    assert.equal(vector.reference, 'material-system-stochastic-sampling-reference-v1');
    const taps = materialSystemStochasticTaps(
      vector.uv,
      vector.seed,
      vector.cellSize,
      vector.offsetStrength,
      vector.blendSharpness,
    );
    for (const [index, tap] of taps.entries()) {
      tap.uv.forEach((value, axis) => {
        assert.ok(Math.abs(value - vector.taps[index].uv[axis]) <= 1e-14);
      });
      assert.ok(Math.abs(tap.weight - vector.taps[index].weight) <= 1e-14);
    }
    assert.ok(Math.abs(taps.reduce((sum, tap) => sum + tap.weight, 0) - 1) <= 1e-14);
    const derivatives = materialSystemStochasticDerivatives(
      vector.derivatives.duvdx,
      vector.derivatives.duvdy,
      vector.cellSize,
    );
    for (const [index, actual] of derivatives.entries()) {
      actual.forEach((value, axis) => {
        assert.ok(Math.abs(value - vector.derivatives.expected[index][axis]) <= 1e-14);
      });
    }
    const blended = materialSystemStochasticBlend(
      vector.blend.base,
      taps,
      vector.blend.samples,
      vector.blend.variationStrength,
    );
    blended.forEach((value, index) => {
      assert.ok(Math.abs(value - vector.blend.expected[index]) <= 1e-14);
    });
    const normalBlend = materialSystemStochasticBlendNormal(
      vector.normalBlend.base,
      taps,
      vector.normalBlend.samples,
      vector.normalBlend.variationStrength,
    );
    normalBlend.forEach((value, index) => {
      assert.ok(Math.abs(value - vector.normalBlend.expected[index]) <= 1e-14);
    });

    const weightedSample = (x: number) => materialSystemStochasticTaps(
      [x, 0.37], 21, 1, 0.65, 2,
    ).reduce((sum, tap) => sum + tap.weight * Math.sin(tap.uv[0]), 0);
    assert.ok(Math.abs(weightedSample(1 - 1e-7) - weightedSample(1 + 1e-7)) < 1e-6);
  });

  it('rejects invalid material-system stochastic-sampling inputs', () => {
    assert.throws(() => materialSystemStochasticTaps([0, 0], -1), /Invalid/);
    assert.throws(() => materialSystemStochasticTaps([0, Number.NaN]), /Invalid/);
    assert.throws(() => materialSystemStochasticTaps([0, 0], 0, 0), /Invalid/);
    assert.throws(() => materialSystemStochasticTaps([0, 0], 0, 1, 1.1), /Invalid/);
    assert.throws(() => materialSystemStochasticTaps([0, 0], 0, 1, 0.5, 0), /Invalid/);
    assert.throws(() => materialSystemStochasticTaps([0x80000000, 0]), /signed 32-bit/);
    assert.throws(() => materialSystemStochasticDerivatives([0, 0], [1, 1], 0), /Invalid/);
    const taps = materialSystemStochasticTaps([0.25, 0.75], 37);
    assert.throws(
      () => materialSystemStochasticBlend([1], taps, [[1], [1], [1]], 1),
      /Invalid/,
    );
    assert.throws(
      () => materialSystemStochasticBlend([1], taps, [[1], [1], [1], [1]], 2),
      /Invalid/,
    );
    assert.throws(
      () => materialSystemStochasticBlendNormal([0, 0, 0], taps, [[0, 0, 1], [0, 0, 1], [0, 0, 1], [0, 0, 1]], 1),
      /degenerate/,
    );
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
