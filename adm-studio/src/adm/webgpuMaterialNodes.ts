import { NoColorSpace, SRGBColorSpace, Vector2, Vector3, type Node, type Texture } from 'three/webgpu';
import { attribute, cos, float, mix, negateOnBackSide, positionView, positionWorld, select, sin, texture, uniform, uv, vec2, vec3, vec4 } from 'three/tsl';

function admUvAttribute(uvSet: number) {
  return attribute(uvSet === 0 ? 'aAdmUv0' : uvSet === 1 ? 'aAdmWaterUv1' : `aAdmUvSet${uvSet}`, 'vec2');
}

type UvTransform = (coordinates: Node<'vec2'>) => Node<'vec2'>;

export function createAdmTriplanarCoordinates(
  position: Node<'vec3'>, normal: Node<'vec3'>, scale: Node<'float'>, blendPower: Node<'float'>,
  transform?: { uv: UvTransform; stages: readonly { scale: Node<'vec2'>; rotation: Node<'float'> }[] },
) {
  const maximum = normal.abs().x.max(normal.abs().y).max(normal.abs().z);
  const nonzero = maximum.greaterThan(0);
  const n = select(nonzero, normal.div(select(nonzero, maximum, float(1))), vec3(0, 1, 0));
  const signX = select(n.x.lessThan(0), float(-1), float(1));
  const signY = select(n.y.lessThan(0), float(-1), float(1));
  const signZ = select(n.z.lessThan(0), float(-1), float(1));
  const p = position.mul(scale);
  const weighted = n.abs().pow(blendPower);
  const weights = weighted.div(weighted.x.add(weighted.y).add(weighted.z));
  const axes = [vec2(p.z.negate().mul(signX), p.y), vec2(p.x, p.z.negate().mul(signY)),
    vec2(p.x.mul(signZ), p.y)] as const;
  const frames = [
      [vec3(0, 0, signX.negate()), vec3(0, 1, 0), vec3(signX, 0, 0)],
      [vec3(1, 0, 0), vec3(0, 0, signY.negate()), vec3(0, signY, 0)],
      [vec3(signZ, 0, 0), vec3(0, 1, 0), vec3(0, 0, signZ)],
  ] as const;
  let transformedTangent: Node<'vec2'> = vec2(1, 0);
  for (const stage of [...(transform?.stages ?? [])].reverse()) {
    const c = cos(stage.rotation);
    const s = sin(stage.rotation);
    const tangent = transformedTangent;
    transformedTangent = vec2(
      tangent.x.mul(c).add(tangent.y.mul(s)).div(stage.scale.x),
      tangent.y.mul(c).sub(tangent.x.mul(s)).div(stage.scale.y),
    ).normalize();
  }
  const transformedFrame = (frame: readonly [Node<'vec3'>, Node<'vec3'>, Node<'vec3'>]) => {
    if (!transform) return frame;
    const tangent = frame[0].mul(transformedTangent.x).add(frame[1].mul(transformedTangent.y)).normalize();
    return [tangent, frame[2].cross(tangent), frame[2]] as const;
  };
  return {
    uv: transform ? [transform.uv(axes[0]), transform.uv(axes[1]), transform.uv(axes[2])] as const : axes,
    weights, normal: n.normalize(),
    frames: [transformedFrame(frames[0]), transformedFrame(frames[1]), transformedFrame(frames[2])] as const,
  };
}

export function createAdmTriplanarNormal(
  map: Texture, coordinates: ReturnType<typeof createAdmTriplanarCoordinates>,
  scale: Node<'vec2'>, bc5: boolean,
) {
  if (map.colorSpace !== NoColorSpace) throw new Error('Triplanar normal texture must use the linear color space.');
  const project = (index: 0 | 1 | 2) => {
    const packed = texture(map, coordinates.uv[index]).rgb.mul(2).sub(1);
    const z = bc5 ? float(1).sub(packed.xy.dot(packed.xy)).max(0).sqrt() : packed.z;
    const decoded = vec3(packed.xy.mul(scale), z);
    const tangentNormal = select(decoded.dot(decoded).greaterThan(1e-12),
      decoded.div(decoded.dot(decoded).max(1e-12).sqrt()), vec3(0, 0, 1));
    const [tangent, bitangent, axis] = coordinates.frames[index];
    const mapped = tangent.mul(tangentNormal.x).add(bitangent.mul(tangentNormal.y))
      .add(axis.mul(tangentNormal.z));
    const v = axis.cross(coordinates.normal);
    const first = v.cross(mapped);
    return mapped.add(first).add(v.cross(first).div(float(1).add(axis.dot(coordinates.normal))));
  };
  const sum = project(0).mul(coordinates.weights.x).add(project(1).mul(coordinates.weights.y))
    .add(project(2).mul(coordinates.weights.z));
  return select(sum.dot(sum).greaterThan(1e-12),
    sum.div(sum.dot(sum).max(1e-12).sqrt()), coordinates.normal);
}

export function createAdmDirectionNode(map: Texture, uvSet: number, strength: number, transform?: UvTransform) {
  if (map.colorSpace !== NoColorSpace) throw new Error('Direction texture must use the linear color space.');
  if (!Number.isInteger(uvSet) || uvSet < 0 || uvSet > 7) throw new Error('Direction UV set must be from 0 to 7.');
  const coordinates = admUvAttribute(uvSet);
  const direction = texture(map, transform ? transform(coordinates) : coordinates).rg.mul(2).sub(1);
  const lengthSquared = direction.dot(direction);
  return select(lengthSquared.greaterThan(1e-12),
    direction.div(lengthSquared.max(1e-12).sqrt()), vec2(1, 0)).mul(strength);
}

function blendAdmTangentNormal(
  base: Node<'vec3'>, geometric: Node<'vec3'>, detail: Node<'vec3'>, uv: Node<'vec2'>,
): Node<'vec3'> {
  const geom = geometric.normalize();
  const dp1 = positionView.dFdx();
  const dp2 = positionView.dFdy();
  const duv1 = uv.dFdx();
  const duv2 = uv.dFdy();
  const det = duv1.x.mul(duv2.y).sub(duv1.y.mul(duv2.x));
  const sign = select(det.lessThan(0), float(-1), float(1));
  const rawTangent = dp1.mul(duv2.y).sub(dp2.mul(duv1.y)).mul(sign);
  const bitangent = dp2.mul(duv1.x).sub(dp1.mul(duv2.x)).mul(sign);
  const tangentProjected = rawTangent.sub(geom.mul(geom.dot(rawTangent)));
  const tangentLength = tangentProjected.dot(tangentProjected);
  const tangent = tangentProjected.div(tangentLength.max(1e-12).sqrt());
  const binormal = geom.cross(tangent).normalize();
  const orientedBinormal = binormal.mul(select(binormal.dot(bitangent).lessThan(0), float(-1), float(1)));
  const frameTangent = negateOnBackSide(tangent);
  const frameBinormal = negateOnBackSide(orientedBinormal);
  const baseTangent = vec3(base.dot(frameTangent), base.dot(frameBinormal), base.dot(geom)).normalize();
  const t = baseTangent.add(vec3(0, 0, 1));
  const u = detail.mul(vec3(-1, -1, 1));
  const combined = t.mul(t.dot(u)).sub(u.mul(t.z));
  const inView = frameTangent.mul(combined.x).add(frameBinormal.mul(combined.y)).add(geom.mul(combined.z));
  const valid = det.abs().greaterThan(1e-12).and(tangentLength.greaterThan(1e-12))
    .and(bitangent.dot(bitangent).greaterThan(1e-12)).and(combined.dot(combined).greaterThan(1e-12));
  return select(valid, inView.div(inView.dot(inView).max(1e-12).sqrt()), base);
}

export function createAdmMappedNormalNode(
  map: Texture, geometric: Node<'vec3'>, scale: Node<'vec2'>, bc5: boolean, coordinates: Node<'vec2'>,
) {
  const packed = texture(map, coordinates).rgb.mul(2).sub(1);
  const z = bc5 ? float(1).sub(packed.xy.dot(packed.xy)).max(0).sqrt() : packed.z;
  const scaled = vec3(packed.xy.mul(scale), z);
  const decoded = select(scaled.dot(scaled).greaterThan(1e-12),
    scaled.div(scaled.dot(scaled).max(1e-12).sqrt()), vec3(0, 0, 1));
  return blendAdmTangentNormal(geometric, geometric, decoded, coordinates);
}

export function createAdmCoreUv1NormalNode(
  map: Texture, geometric: Node<'vec3'>, scale: Node<'vec2'>, bc5: boolean,
) {
  const sampler = texture(map);
  const matrix = uniform(map.matrix).onRenderUpdate(() => {
    if (map.matrixAutoUpdate) map.updateMatrix();
    return map.matrix;
  });
  const coordinates = matrix.mul(vec3(uv(1), 1)).xy;
  const packed = sampler.rgb.mul(2).sub(1);
  const z = bc5 ? float(1).sub(packed.xy.dot(packed.xy)).max(0).sqrt() : packed.z;
  const scaled = vec3(packed.xy.mul(scale), z);
  const decoded = select(scaled.dot(scaled).greaterThan(1e-12),
    scaled.div(scaled.dot(scaled).max(1e-12).sqrt()), vec3(0, 0, 1));
  return blendAdmTangentNormal(geometric, geometric, decoded, coordinates);
}

export function createAdmMacroNormalNode(
  base: Node<'vec3'>,
  geometric: Node<'vec3'>,
  map: Texture,
  projection: 'LOCAL_UV' | 'SHARED_WORLD',
  uvSet: number,
  strength: number,
  bc5: boolean,
  transform?: UvTransform,
) {
  if (map.colorSpace !== NoColorSpace) throw new Error('Macro normal texture must use the linear color space.');
  if (!Number.isInteger(uvSet) || uvSet < 0 || uvSet > 7) {
    throw new Error('Macro normal UV set must be an integer from 0 to 7.');
  }
  if (!Number.isFinite(strength) || strength < 0 || strength > 4) {
    throw new Error('Macro normal strength must be between 0 and 4.');
  }
  const localUv = admUvAttribute(uvSet);
  const uv = projection === 'SHARED_WORLD' ? positionWorld.xz : transform ? transform(localUv) : localUv;
  const packed = texture(map, uv).rgb.mul(2).sub(1);
  const z = bc5 ? float(1).sub(packed.xy.dot(packed.xy)).max(0).sqrt() : packed.z;
  const weight = uniform(strength);
  const scaled = vec3(packed.xy.mul(weight.clamp(0, 4)), z);
  const decoded = select(scaled.dot(scaled).greaterThan(1e-12),
    scaled.div(scaled.dot(scaled).max(1e-12).sqrt()), vec3(0, 0, 1));
  return {
    normal: select(weight.greaterThan(0), blendAdmTangentNormal(base, geometric, decoded, uv), base),
    strength: weight,
  };
}

export function createAdmDetailSurfaceNodes(
  base: Node<'vec4'>,
  roughness: Node<'float'>,
  options: {
    scale: readonly [number, number];
    strength: number;
    albedo?: { map: Texture; uvSet: number };
    roughness?: { map: Texture; uvSet: number };
    normal?: { map: Texture; uvSet: number; bc5: boolean };
    baseNormal?: Node<'vec3'>;
    geometricNormal?: Node<'vec3'>;
    transform?: UvTransform;
  },
) {
  if (options.scale.length !== 2
    || options.scale.some((component) => !Number.isFinite(component) || component < 0.001 || component > 1000)) {
    throw new Error('Detail scale components must be between 0.001 and 1000.');
  }
  if (!Number.isFinite(options.strength) || options.strength < 0 || options.strength > 1) {
    throw new Error('Detail strength must be between 0 and 1.');
  }
  for (const [name, slot] of [
    ['albedo', options.albedo], ['roughness', options.roughness], ['normal', options.normal],
  ] as const) {
    if (!slot) continue;
    if (!Number.isInteger(slot.uvSet) || slot.uvSet < 0 || slot.uvSet > 7) {
      throw new Error(`Detail ${name} UV set must be an integer from 0 to 7.`);
    }
    if (slot.map.colorSpace !== (name === 'albedo' ? SRGBColorSpace : NoColorSpace)) {
      throw new Error(`Detail ${name} texture must use the ${name === 'albedo' ? 'sRGB' : 'linear'} color space.`);
    }
  }
  const scale = uniform(new Vector2(...options.scale));
  const strength = uniform(options.strength);
  const coordinates = (slot: { uvSet: number }) => {
    const uv = admUvAttribute(slot.uvSet);
    return (options.transform ? options.transform(uv) : uv).mul(scale);
  };
  const color = options.albedo
    ? base.rgb.mul(mix(vec3(1), texture(options.albedo.map, coordinates(options.albedo)).rgb, strength.clamp(0, 1)))
    : base.rgb;
  const resultRoughness = options.roughness
    ? roughness.mul(mix(float(1), texture(options.roughness.map, coordinates(options.roughness)).r, strength.clamp(0, 1))).max(0.0525)
    : roughness;
  let normal = options.baseNormal;
  if (options.normal) {
    if (!normal || !options.geometricNormal) {
      throw new Error('Detail normals require base and geometric view-space normals.');
    }
    const uv = coordinates(options.normal);
    const packed = texture(options.normal.map, uv).rgb.mul(2).sub(1);
    const decoded = options.normal.bc5
      ? vec3(packed.xy, float(1).sub(packed.xy.dot(packed.xy)).max(0).sqrt())
      : packed;
    const blended = mix(vec3(0, 0, 1), decoded, strength.clamp(0, 1));
    const detail = select(blended.dot(blended).greaterThan(1e-12),
      blended.div(blended.dot(blended).max(1e-12).sqrt()), vec3(0, 0, 1));
    normal = blendAdmTangentNormal(normal, options.geometricNormal, detail, uv);
  }
  return { color: vec4(color, base.a), roughness: resultRoughness, normal, scale, strength };
}

export function createAdmMaterialSystemColorNode(base: Node<'vec4'>, options: {
  tint?: {
    palette: Texture;
    size: number;
    strength: number;
    source: 'COLOR_0' | 'COLOR_1';
    channel: 'R' | 'G' | 'B' | 'A';
  };
  macro?: {
    map: Texture;
    projection: 'LOCAL_UV' | 'SHARED_WORLD';
    uvSet: number;
    blend: 'MULTIPLY' | 'TINT' | 'LERP';
    influence: number;
    transform?: UvTransform;
  };
}) {
  const tint = options.tint && createAdmTintPaletteNode(
    options.tint.palette, options.tint.size, options.tint.strength, options.tint.source, options.tint.channel,
  );
  const tinted = tint ? base.rgb.mul(tint.factor) : base.rgb;
  const macro = options.macro && createAdmMacroColorNode(
    tinted, options.macro.map, options.macro.projection, options.macro.uvSet,
    options.macro.blend, options.macro.influence, options.macro.transform,
  );
  return {
    color: vec4(macro ? macro.color : tinted, base.a),
    tintStrength: tint?.strength,
    macroInfluence: macro?.influence,
  };
}

type VertexChannel = { source: 'COLOR_0' | 'COLOR_1'; channel: 'R' | 'G' | 'B' | 'A' };

function admBoundVertexChannel(binding: VertexChannel) {
  const { source, channel } = binding;
  if ((source !== 'COLOR_0' && source !== 'COLOR_1') || !['R', 'G', 'B', 'A'].includes(channel)) {
    throw new Error('Invalid material-system vertex binding.');
  }
  const color = attribute(source === 'COLOR_0' ? 'aAdmColor0' : 'aAdmColor1', 'vec4');
  const missing = attribute('aAdmMsMissingColors', 'vec4');
  const values = { R: color.r, G: color.g, B: color.b, A: color.a };
  const value = source === 'COLOR_1' && channel === 'R'
    ? select(missing.z.greaterThan(0.5), missing.w, values[channel])
    : values[channel];
  return select((source === 'COLOR_0' ? missing.x : missing.y).greaterThan(0.5), float(0), value).clamp(0, 1);
}

type SurfaceEffectTexture = { map: Texture; uvSet: number };
type SurfaceTintEffect = {
  tint: readonly [number, number, number]; strength: number; mask?: SurfaceEffectTexture; binding?: VertexChannel;
};

export function createAdmSurfaceEffectNodes(base: Node<'vec4'>, roughness: Node<'float'>, metalness: Node<'float'>, options: {
  overlay?: { opacity: number; color?: SurfaceEffectTexture; mask?: SurfaceEffectTexture; binding?: VertexChannel };
  dirt?: SurfaceTintEffect;
  weathering?: SurfaceTintEffect;
  edgeWear?: { strength: number; mask?: SurfaceEffectTexture; binding?: VertexChannel };
  transform?: UvTransform;
}) {
  for (const [name, value] of [
    ['overlay opacity', options.overlay?.opacity],
    ['dirt strength', options.dirt?.strength],
    ['weathering strength', options.weathering?.strength],
    ['edge wear strength', options.edgeWear?.strength],
  ] as const) {
    if (value !== undefined && (!Number.isFinite(value) || value < 0 || value > 1)) {
      throw new Error(`${name} must be between 0 and 1.`);
    }
  }
  for (const [name, tint] of [['dirt', options.dirt?.tint], ['weathering', options.weathering?.tint]] as const) {
    if (tint && (tint.length !== 3 || tint.some((value) => !Number.isFinite(value) || value < 0 || value > 1))) {
      throw new Error(`${name} tint must have three components between 0 and 1.`);
    }
  }
  for (const [name, slot, colorSpace] of [
    ['overlay color', options.overlay?.color, SRGBColorSpace],
    ['overlay mask', options.overlay?.mask, NoColorSpace],
    ['dirt mask', options.dirt?.mask, NoColorSpace],
    ['weathering mask', options.weathering?.mask, NoColorSpace],
    ['edge wear mask', options.edgeWear?.mask, NoColorSpace],
  ] as const) {
    if (!slot) continue;
    if (!Number.isInteger(slot.uvSet) || slot.uvSet < 0 || slot.uvSet > 7) {
      throw new Error(`${name} UV set must be an integer from 0 to 7.`);
    }
    if (slot.map.colorSpace !== colorSpace) throw new Error(`Invalid ${name} texture color space.`);
  }
  const sample = (slot: SurfaceEffectTexture) => {
    const uv = admUvAttribute(slot.uvSet);
    return texture(slot.map, options.transform ? options.transform(uv) : uv);
  };
  const overlayOpacity = options.overlay && uniform(options.overlay.opacity);
  const dirtStrength = options.dirt && uniform(options.dirt.strength);
  const dirtTint = options.dirt && uniform(new Vector3(...options.dirt.tint));
  const weatherStrength = options.weathering && uniform(options.weathering.strength);
  const weatherTint = options.weathering && uniform(new Vector3(...options.weathering.tint));
  const edgeStrength = options.edgeWear && uniform(options.edgeWear.strength);
  let color = base.rgb;
  let resultRoughness = roughness;
  let resultMetalness = metalness;
  if (options.overlay?.color && overlayOpacity) {
    const overlay = sample(options.overlay.color);
    const mask = (options.overlay.mask ? sample(options.overlay.mask).r : float(1))
      .mul(options.overlay.binding ? admBoundVertexChannel(options.overlay.binding) : 1);
    color = mix(color, overlay.rgb, overlayOpacity.mul(mask).mul(overlay.a).clamp(0, 1));
  }
  if (options.dirt && dirtStrength && dirtTint) {
    const mask = (options.dirt.mask ? sample(options.dirt.mask).r : float(1))
      .mul(options.dirt.binding ? admBoundVertexChannel(options.dirt.binding) : 1);
    const weight = dirtStrength.mul(mask).clamp(0, 1);
    color = mix(color, dirtTint, weight);
    resultRoughness = mix(resultRoughness, float(0.92), weight);
  }
  if (options.weathering && weatherStrength && weatherTint) {
    const mask = (options.weathering.mask ? sample(options.weathering.mask).r : float(1))
      .mul(options.weathering.binding ? admBoundVertexChannel(options.weathering.binding) : 1);
    const weight = weatherStrength.mul(mask).clamp(0, 1);
    color = mix(color, weatherTint, weight);
    resultRoughness = mix(resultRoughness, float(0.92), weight);
  }
  if (options.edgeWear && edgeStrength) {
    let mask = options.edgeWear.mask ? sample(options.edgeWear.mask).r : float(0);
    if (options.edgeWear.binding) {
      const binding = admBoundVertexChannel(options.edgeWear.binding);
      mask = options.edgeWear.mask ? mask.mul(binding) : binding;
    }
    const weight = edgeStrength.mul(mask).clamp(0, 1);
    color = mix(color, vec3(0.82), weight);
    resultRoughness = mix(resultRoughness, float(0.25), weight);
    resultMetalness = mix(resultMetalness, float(0.9), weight);
  }
  return {
    color: vec4(color, base.a), roughness: resultRoughness, metalness: resultMetalness,
    overlayOpacity, dirtStrength, dirtTint, weatherStrength, weatherTint, edgeStrength,
  };
}

export function createAdmMacroColorNode(
  base: Node<'vec3'>,
  map: Texture,
  projection: 'LOCAL_UV' | 'SHARED_WORLD',
  uvSet: number,
  blend: 'MULTIPLY' | 'TINT' | 'LERP',
  influence: number,
  transform?: UvTransform,
) {
  if (map.colorSpace !== SRGBColorSpace) {
    throw new Error('Macro color texture must use the sRGB color space.');
  }
  if (!Number.isInteger(uvSet) || uvSet < 0 || uvSet > 7) {
    throw new Error('Macro color UV set must be an integer from 0 to 7.');
  }
  if (!Number.isFinite(influence) || influence < 0 || influence > 1) {
    throw new Error('Macro color influence must be between 0 and 1.');
  }
  const localUv = admUvAttribute(uvSet);
  const coordinates = projection === 'SHARED_WORLD'
    ? positionWorld.xz
    : transform ? transform(localUv) : localUv;
  const sampled = texture(map, coordinates);
  const weight = uniform(influence);
  const effectiveWeight = blend === 'MULTIPLY' ? weight.clamp(0, 1) : weight.clamp(0, 1).mul(sampled.a);
  const target = blend === 'LERP' ? sampled.rgb : base.mul(sampled.rgb);
  return { color: mix(base, target, effectiveWeight), influence: weight };
}

export function createAdmTintPaletteNode(
  palette: Texture,
  size: number,
  strength: number,
  source: 'COLOR_0' | 'COLOR_1',
  channel: 'R' | 'G' | 'B' | 'A',
) {
  if (!Number.isInteger(size) || size < 1 || size > 256) {
    throw new Error('Tint palette size must be an integer from 1 to 256.');
  }
  if (!Number.isFinite(strength) || strength < 0 || strength > 1) {
    throw new Error('Tint palette strength must be between 0 and 1.');
  }
  if (palette.colorSpace !== SRGBColorSpace) {
    throw new Error('Tint palette texture must use the sRGB color space.');
  }
  const bound = admBoundVertexChannel({ source, channel });
  const index = bound.clamp(0, 1).mul(size).floor().min(size - 1);
  const tint = texture(palette, vec2(index.add(0.5).div(size), 0.5)).rgb;
  const weight = uniform(strength);
  return { factor: mix(vec3(1), tint, weight.clamp(0, 1)), strength: weight };
}
