/**
 * Generated ADM material profiles and their Studio reference evaluators.
 * The profile data comes from adm-standard/materials/registry.json.
 */

import {
  AdmModelDocument,
  AdmPhysicalMaterial,
  AdmPhysicalSurfaceRegistry,
  AdmPhysicalSurfaceTypeRecord,
  AdmShaderParameterDef,
  AdmShaderParameterType,
  AdmTerrainControlMapMapping,
  AdmTerrainControlMapMode,
  AdmTerrainMacroColorBlendMode,
  AdmTerrainMacroProjection,
} from './types';
import {
  LEGACY_COLOR_TEXTURE_PARAMETERS,
  LEGACY_SHADER_PROFILES,
} from './materialRegistry.generated';

export const SHADER_REGISTRY_VERSION = '1.2.0';
export const SHADER_PROFILE_V1_1 = '1.1.0';
export const SHADER_PROFILE_V2 = '2.0.0';
export const SHADER_PROFILE_V2_1 = '2.1.0';
export const SHADER_PROFILE_V2_2 = '2.2.0';
export const SHADER_LAYERED_HEIGHT_CAPABILITY = 'ADM-SHADER-LAYERED-HEIGHT-1';
export const SHADER_PARALLAX_MODES = ['NONE', 'PARALLAX', 'PARALLAX_OCCLUSION'] as const;
export const SHADER_MASK_CHANNELS = ['R', 'G', 'B', 'A'] as const;
export type ShaderMaskChannel = (typeof SHADER_MASK_CHANNELS)[number];

export const TERRAIN_CONTROL_MAP_MODES = [
  'VERTEX_ONLY',
  'TEXTURE_RGBA',
  'TEXTURE_RGB_IMPLICIT',
  'VERTEX_MULTIPLY',
  'VERTEX_OVERRIDE',
  'VERTEX_MODULATE',
] as const;

export const TERRAIN_MACRO_COLOR_MODES = ['MULTIPLY', 'TINT', 'LERP'] as const;

export const MATERIAL_DISTANCE_LOD_FEATURES = new Set<string>([
  'HEIGHT_BLEND',
  'NORMAL_MAPS',
  'PARALLAX',
  'POM',
  'SELF_SHADOW',
  'DETAIL_MAPS',
  'MACRO_COLOR',
  'MACRO_NORMAL',
  'ANTI_TILING',
  'TRIPLANAR',
]);

export const SHADER_LAYERED_HEIGHT_COUNTS: Record<string, number> = {
  'adm.terrain.four_layer@1.1.0': 4,
  'adm.terrain.four_layer@2.1.0': 4,
  'adm.terrain.four_layer@2.2.0': 4,
  'adm.surface.two_layer@1.1.0': 2,
  'adm.pbr.layered@2.1.0': 4,
};

export const TERRAIN_CONTROL_MAP_PROFILES = new Set<string>([
  'adm.terrain.four_layer@1.0.0',
  'adm.terrain.four_layer@2.0.0',
  'adm.terrain.four_layer@1.1.0',
  'adm.terrain.four_layer@2.1.0',
  'adm.terrain.four_layer@2.2.0',
  'adm.pbr.layered@2.1.0',
]);
export const TERRAIN_MACRO_COLOR_PROFILES = TERRAIN_CONTROL_MAP_PROFILES;
export const TERRAIN_MACRO_NORMAL_PROFILES = TERRAIN_CONTROL_MAP_PROFILES;
export const TERRAIN_BLEND_SOFTNESS_PROFILES = new Set<string>([
  'adm.terrain.four_layer@2.2.0',
]);

export const PHYSICAL_SURFACE_REGISTRY: AdmPhysicalSurfaceRegistry = {
  registryVersion: '1.0.0',
  unknownType: 'adm.physical.unknown.v1',
  types: [
    {
      id: 'adm.physical.unknown.v1',
      label: 'Unknown',
      subtypes: ['adm.physical.unknown.unspecified.v1'],
    },
    {
      id: 'adm.physical.asphalt.v1',
      label: 'Asphalt',
      subtypes: ['adm.physical.asphalt.paved.v1', 'adm.physical.asphalt.cracked.v1'],
    },
    {
      id: 'adm.physical.bark.v1',
      label: 'Bark',
      subtypes: ['adm.physical.bark.rough.v1', 'adm.physical.bark.smooth.v1'],
    },
    {
      id: 'adm.physical.concrete.v1',
      label: 'Concrete',
      subtypes: ['adm.physical.concrete.polished.v1', 'adm.physical.concrete.rough.v1'],
    },
    {
      id: 'adm.physical.fabric.v1',
      label: 'Fabric',
      subtypes: ['adm.physical.fabric.coarse.v1', 'adm.physical.fabric.fine.v1'],
    },
    {
      id: 'adm.physical.flesh.v1',
      label: 'Flesh',
      subtypes: ['adm.physical.flesh.soft.v1', 'adm.physical.flesh.firm.v1'],
    },
    {
      id: 'adm.physical.foliage.v1',
      label: 'Foliage',
      subtypes: ['adm.physical.foliage.dense.v1', 'adm.physical.foliage.sparse.v1'],
    },
    {
      id: 'adm.physical.glass.v1',
      label: 'Glass',
      subtypes: ['adm.physical.glass.smooth.v1', 'adm.physical.glass.frosted.v1'],
    },
    {
      id: 'adm.physical.grass.v1',
      label: 'Grass',
      subtypes: ['adm.physical.grass.short.v1', 'adm.physical.grass.tall.v1'],
    },
    {
      id: 'adm.physical.gravel.v1',
      label: 'Gravel',
      subtypes: ['adm.physical.gravel.fine.v1', 'adm.physical.gravel.coarse.v1'],
    },
    {
      id: 'adm.physical.ice.v1',
      label: 'Ice',
      subtypes: ['adm.physical.ice.smooth.v1', 'adm.physical.ice.rough.v1'],
    },
    {
      id: 'adm.physical.metal.v1',
      label: 'Metal',
      subtypes: ['adm.physical.metal.ferrous.v1', 'adm.physical.metal.nonferrous.v1'],
    },
    {
      id: 'adm.physical.mud.v1',
      label: 'Mud',
      subtypes: ['adm.physical.mud.soft.v1', 'adm.physical.mud.compacted.v1'],
    },
    {
      id: 'adm.physical.sand.v1',
      label: 'Sand',
      subtypes: ['adm.physical.sand.fine.v1', 'adm.physical.sand.coarse.v1'],
    },
    {
      id: 'adm.physical.snow.v1',
      label: 'Snow',
      subtypes: ['adm.physical.snow.powder.v1', 'adm.physical.snow.compacted.v1'],
    },
    {
      id: 'adm.physical.soil.v1',
      label: 'Soil',
      subtypes: ['adm.physical.soil.loose.v1', 'adm.physical.soil.compacted.v1'],
    },
    {
      id: 'adm.physical.stone.v1',
      label: 'Stone',
      subtypes: ['adm.physical.stone.smooth.v1', 'adm.physical.stone.rough.v1'],
    },
    {
      id: 'adm.physical.water.v1',
      label: 'Water',
      subtypes: ['adm.physical.water.shallow.v1', 'adm.physical.water.deep.v1'],
    },
    {
      id: 'adm.physical.wood.v1',
      label: 'Wood',
      subtypes: ['adm.physical.wood.soft.v1', 'adm.physical.wood.hard.v1'],
    },
  ],
  tags: [
    'adm.physical.tag.absorbent.v1',
    'adm.physical.tag.cold.v1',
    'adm.physical.tag.conductive.v1',
    'adm.physical.tag.manufactured.v1',
    'adm.physical.tag.organic.v1',
    'adm.physical.tag.porous.v1',
    'adm.physical.tag.rough.v1',
    'adm.physical.tag.slippery.v1',
    'adm.physical.tag.smooth.v1',
    'adm.physical.tag.transparent.v1',
    'adm.physical.tag.vegetated.v1',
    'adm.physical.tag.wet.v1',
  ],
};

export const PHYSICAL_SURFACE_TYPES = new Map<string, AdmPhysicalSurfaceTypeRecord>(
  PHYSICAL_SURFACE_REGISTRY.types.map((record) => [record.id, record])
);
export const PHYSICAL_SURFACE_TAGS = new Set<string>(PHYSICAL_SURFACE_REGISTRY.tags);

export function isV2ShaderVersion(version: string | undefined): boolean {
  return (
    version === SHADER_PROFILE_V2 ||
    version === SHADER_PROFILE_V2_1 ||
    version === SHADER_PROFILE_V2_2
  );
}

export function isLayeredHeightShaderProfile(id: string | undefined, version: string | undefined): boolean {
  if (!id || !version) return false;
  return `${id}@${version}` in SHADER_LAYERED_HEIGHT_COUNTS;
}

export type OfficialShaderKind =
  | 'CORE'
  | 'LAYERED'
  | 'CUTOUT'
  | 'EMISSIVE'
  | 'DECAL'
  | 'GLASS'
  | 'FOLIAGE'
  | 'TERRAIN_4'
  | 'TWO_LAYER'
  | 'VEHICLE_PAINT'
  | 'SKIN'
  | 'FUR'
  | 'FEATHER'
  | 'SCALES'
  | 'CONCRETE'
  | 'BRICK'
  | 'ROOF'
  | 'BARK'
  | 'ROCK'
  | 'WATER'
  | 'FABRIC'
  | 'INTERACTIVE';

export type Color1OpKind =
  | 'surface'
  | 'factor'
  | 'multiply'
  | 'coverage'
  | 'color'
  | 'contrast'
  | 'normal'
  | 'layer';

export interface Color1ChannelEffectSpec {
  label: string;
  op: Color1OpKind;
  target?: string;
  value?: number;
  color?: [number, number, number];
  metallic?: number;
  roughness?: number;
  index?: number;
  animatable?: boolean;
}

export interface OfficialShaderProfile {
  id: string;
  version: string;
  kind: OfficialShaderKind;
  contract: string;
  capability?: string;
  approximatePreview?: boolean;
  parameters: AdmShaderParameterDef[];
  color1Effects?: readonly [
    Color1ChannelEffectSpec,
    Color1ChannelEffectSpec,
    Color1ChannelEffectSpec,
    Color1ChannelEffectSpec,
  ];
  color1Contract?: readonly [
    Color1ChannelEffectSpec,
    Color1ChannelEffectSpec,
    Color1ChannelEffectSpec,
    Color1ChannelEffectSpec,
  ];
}

export const APPROXIMATE_PREVIEW_KINDS = new Set<OfficialShaderKind>([
  'SKIN',
  'FUR',
  'FABRIC',
  'GLASS',
  'FOLIAGE',
  'FEATHER',
  'SCALES',
]);

function p(
  name: string,
  type: AdmShaderParameterType,
  dflt: any,
  description: string,
  minimum?: number | number[],
  maximum?: number | number[],
  animatable = false,
  values?: readonly string[]
): AdmShaderParameterDef {
  const def: AdmShaderParameterDef = { name, type, default: dflt, description };
  if (minimum !== undefined) def.minimum = minimum;
  if (maximum !== undefined) def.maximum = maximum;
  if (values !== undefined) def.values = [...values];
  if (animatable) def.animatable = true;
  return def;
}

function texP(name: string, description: string): AdmShaderParameterDef {
  return p(name, 'TEXTURE', null, description);
}

function scalarMapParams(prefix: string): AdmShaderParameterDef[] {
  return (['metallic', 'roughness'] as const).flatMap((prop) => [
    texP(`${prefix}_${prop}_texture`, `Optional linear ${prop} map for ${prefix}.`),
    p(
      `${prefix}_${prop}_channel`,
      'F32',
      0.0,
      `Texture channel for ${prefix} ${prop}: 0=R, 1=G, 2=B, 3=A.`,
      0.0,
      3.0
    ),
    p(
      `${prefix}_${prop}_invert`,
      'BOOL',
      false,
      `Invert the selected ${prefix} ${prop} texture channel.`
    ),
  ]);
}

export function buildLayeredHeightParameters(
  baseParams: AdmShaderParameterDef[],
  layerCount: number
): AdmShaderParameterDef[] {
  const params: AdmShaderParameterDef[] = baseParams.map((prm) => ({ ...prm }));
  for (let index = 0; index < layerCount; index++) {
    const prefix = `layer${index}`;
    params.push(
      texP(`${prefix}_ao_texture`, `Optional linear ambient-occlusion map for ${prefix}.`),
      p(
        `${prefix}_ao_channel`,
        'F32',
        0.0,
        `Texture channel for ${prefix} ambient occlusion: 0=R, 1=G, 2=B, 3=A.`,
        0.0,
        3.0
      ),
      p(`${prefix}_ao_invert`, 'BOOL', false, `Invert the selected ${prefix} ambient-occlusion channel.`),
      p(
        `${prefix}_ao_strength`,
        'F32',
        1.0,
        `Ambient-occlusion strength for ${prefix}.`,
        0.0,
        1.0
      ),
      texP(`${prefix}_height_texture`, `Optional linear height map for ${prefix}.`),
      p(
        `${prefix}_height_channel`,
        'F32',
        0.0,
        `Texture channel for ${prefix} height: 0=R, 1=G, 2=B, 3=A.`,
        0.0,
        3.0
      ),
      p(`${prefix}_height_invert`, 'BOOL', false, `Invert the selected ${prefix} height channel.`),
      p(
        `${prefix}_height_scale`,
        'F32',
        1.0,
        `Scale the selected ${prefix} height sample.`,
        0.0,
        1000.0
      ),
      p(
        `${prefix}_height_bias`,
        'F32',
        0.0,
        `Bias the selected ${prefix} height sample.`,
        -1.0,
        1.0
      ),
      p(
        `${prefix}_parallax_scale`,
        'F32',
        0.0,
        `Maximum parallax displacement for ${prefix}, in scaled UV units.`,
        0.0,
        1.0
      ),
      texP(`${prefix}_emissive_texture`, `Optional sRGB emission map for ${prefix}.`)
    );
  }
  params.push(
    p('height_blend_enabled', 'BOOL', false, 'Enable height-based layer blending.'),
    p(
      'height_blend_transition',
      'F32',
      0.2,
      'Positive height range controlling the height-blend transition.',
      0.001,
      1.0
    ),
    p(
      'height_blend_strength',
      'F32',
      1.0,
      'Blend from base weights to height-aware weights.',
      0.0,
      1.0
    ),
    p(
      'parallax_mode',
      'ENUM',
      'NONE',
      'Per-layer height-map parallax method.',
      undefined,
      undefined,
      false,
      SHADER_PARALLAX_MODES
    ),
    p(
      'parallax_reference_height',
      'F32',
      0.5,
      'Height at which parallax produces no UV offset.',
      0.0,
      1.0
    ),
    p(
      'parallax_min_steps',
      'F32',
      8.0,
      'Integer minimum ray-march steps for parallax occlusion.',
      1.0,
      256.0
    ),
    p(
      'parallax_max_steps',
      'F32',
      32.0,
      'Integer maximum ray-march steps for parallax occlusion.',
      1.0,
      256.0
    )
  );
  return params;
}

const TERRAIN_4_PARAMETERS: AdmShaderParameterDef[] = [
  texP('layer0_texture', 'Albedo texture for terrain layer 0.'),
  texP('layer1_texture', 'Albedo texture for terrain layer 1.'),
  texP('layer2_texture', 'Albedo texture for terrain layer 2.'),
  texP('layer3_texture', 'Albedo texture for terrain layer 3.'),
  p('layer0_base_color', 'VEC4', [1, 1, 1, 1], 'Linear base color factor for layer 0.', [0, 0, 0, 0], [1, 1, 1, 1]),
  p('layer1_base_color', 'VEC4', [1, 1, 1, 1], 'Linear base color factor for layer 1.', [0, 0, 0, 0], [1, 1, 1, 1]),
  p('layer2_base_color', 'VEC4', [1, 1, 1, 1], 'Linear base color factor for layer 2.', [0, 0, 0, 0], [1, 1, 1, 1]),
  p('layer3_base_color', 'VEC4', [1, 1, 1, 1], 'Linear base color factor for layer 3.', [0, 0, 0, 0], [1, 1, 1, 1]),
  p('layer0_metallic', 'F32', 0.0, 'Metallic factor for layer 0.', 0.0, 1.0),
  p('layer1_metallic', 'F32', 0.0, 'Metallic factor for layer 1.', 0.0, 1.0),
  p('layer2_metallic', 'F32', 0.0, 'Metallic factor for layer 2.', 0.0, 1.0),
  p('layer3_metallic', 'F32', 0.0, 'Metallic factor for layer 3.', 0.0, 1.0),
  p('layer0_roughness', 'F32', 0.8, 'Roughness factor for layer 0.', 0.0, 1.0),
  p('layer1_roughness', 'F32', 0.8, 'Roughness factor for layer 1.', 0.0, 1.0),
  p('layer2_roughness', 'F32', 0.8, 'Roughness factor for layer 2.', 0.0, 1.0),
  p('layer3_roughness', 'F32', 0.8, 'Roughness factor for layer 3.', 0.0, 1.0),
  texP('layer0_metallic_texture', 'Linear metallic map for layer 0.'),
  texP('layer1_metallic_texture', 'Linear metallic map for layer 1.'),
  texP('layer2_metallic_texture', 'Linear metallic map for layer 2.'),
  texP('layer3_metallic_texture', 'Linear metallic map for layer 3.'),
  texP('layer0_roughness_texture', 'Linear roughness map for layer 0.'),
  texP('layer1_roughness_texture', 'Linear roughness map for layer 1.'),
  texP('layer2_roughness_texture', 'Linear roughness map for layer 2.'),
  texP('layer3_roughness_texture', 'Linear roughness map for layer 3.'),
  p('layer0_metallic_channel', 'F32', 0.0, 'Texture channel for layer 0 metallic: 0=R, 1=G, 2=B, 3=A.', 0.0, 3.0),
  p('layer0_roughness_channel', 'F32', 0.0, 'Texture channel for layer 0 roughness: 0=R, 1=G, 2=B, 3=A.', 0.0, 3.0),
  p('layer1_metallic_channel', 'F32', 0.0, 'Texture channel for layer 1 metallic: 0=R, 1=G, 2=B, 3=A.', 0.0, 3.0),
  p('layer1_roughness_channel', 'F32', 0.0, 'Texture channel for layer 1 roughness: 0=R, 1=G, 2=B, 3=A.', 0.0, 3.0),
  p('layer2_metallic_channel', 'F32', 0.0, 'Texture channel for layer 2 metallic: 0=R, 1=G, 2=B, 3=A.', 0.0, 3.0),
  p('layer2_roughness_channel', 'F32', 0.0, 'Texture channel for layer 2 roughness: 0=R, 1=G, 2=B, 3=A.', 0.0, 3.0),
  p('layer3_metallic_channel', 'F32', 0.0, 'Texture channel for layer 3 metallic: 0=R, 1=G, 2=B, 3=A.', 0.0, 3.0),
  p('layer3_roughness_channel', 'F32', 0.0, 'Texture channel for layer 3 roughness: 0=R, 1=G, 2=B, 3=A.', 0.0, 3.0),
  p('layer0_metallic_invert', 'BOOL', false, 'Invert the selected layer 0 metallic texture channel.'),
  p('layer0_roughness_invert', 'BOOL', false, 'Invert the selected layer 0 roughness texture channel.'),
  p('layer1_metallic_invert', 'BOOL', false, 'Invert the selected layer 1 metallic texture channel.'),
  p('layer1_roughness_invert', 'BOOL', false, 'Invert the selected layer 1 roughness texture channel.'),
  p('layer2_metallic_invert', 'BOOL', false, 'Invert the selected layer 2 metallic texture channel.'),
  p('layer2_roughness_invert', 'BOOL', false, 'Invert the selected layer 2 roughness texture channel.'),
  p('layer3_metallic_invert', 'BOOL', false, 'Invert the selected layer 3 metallic texture channel.'),
  p('layer3_roughness_invert', 'BOOL', false, 'Invert the selected layer 3 roughness texture channel.'),
  p('layer0_emissive', 'VEC3', [0, 0, 0], 'Linear emissive factor for layer 0.', [0, 0, 0]),
  p('layer1_emissive', 'VEC3', [0, 0, 0], 'Linear emissive factor for layer 1.', [0, 0, 0]),
  p('layer2_emissive', 'VEC3', [0, 0, 0], 'Linear emissive factor for layer 2.', [0, 0, 0]),
  p('layer3_emissive', 'VEC3', [0, 0, 0], 'Linear emissive factor for layer 3.', [0, 0, 0]),
  texP('layer0_normal', 'Optional tangent-space normal map for layer 0.'),
  texP('layer1_normal', 'Optional tangent-space normal map for layer 1.'),
  texP('layer2_normal', 'Optional tangent-space normal map for layer 2.'),
  texP('layer3_normal', 'Optional tangent-space normal map for layer 3.'),
  texP('blend_mask', 'RGBA layer weight mask texture.'),
  p('uv_scale', 'VEC4', [1, 1, 1, 1], 'Per-layer UV tiling multiplier.', [0.001, 0.001, 0.001, 0.001], [1000, 1000, 1000, 1000]),
];

const TWO_LAYER_PARAMETERS: AdmShaderParameterDef[] = TERRAIN_4_PARAMETERS.filter(
  (prm) => !prm.name.startsWith('layer2_') && !prm.name.startsWith('layer3_')
).map((prm) =>
  prm.name === 'blend_mask'
    ? { ...prm, description: 'Linear red channel blends layer 0 (black) into layer 1 (white).' }
    : { ...prm }
);

export const CORE_V2_1_COLOR1_CONTRACT: readonly [
  Color1ChannelEffectSpec,
  Color1ChannelEffectSpec,
  Color1ChannelEffectSpec,
  Color1ChannelEffectSpec,
] = [
  { label: 'Detail blend', op: 'surface', color: [0.72, 0.72, 0.72], roughness: 0.6 },
  {
    label: 'Dirt mask (Engine dirt coverage)',
    op: 'surface',
    color: [0.18, 0.14, 0.1],
    roughness: 0.95,
    metallic: 0.0,
  },
  {
    label: 'Edge wear (Convex + Normal-Map edges)',
    op: 'surface',
    color: [0.82, 0.82, 0.82],
    roughness: 0.3,
    metallic: 0.0,
  },
  { label: 'Clearcoat', op: 'factor', target: 'Coat Weight', value: 0.5 },
];

export const COLOR1_CONTRACTS: Record<
  string,
  | readonly [
      Color1ChannelEffectSpec,
      Color1ChannelEffectSpec,
      Color1ChannelEffectSpec,
      Color1ChannelEffectSpec,
    ]
  | undefined
> = {
  CORE: [
    { label: 'Detail blend', op: 'surface', color: [0.72, 0.72, 0.72], roughness: 0.6 },
    { label: 'Dirt mask', op: 'surface', color: [0.18, 0.14, 0.1], roughness: 0.95 },
    { label: 'Edge wear', op: 'surface', color: [0.82, 0.82, 0.82], roughness: 0.3 },
    { label: 'Clearcoat', op: 'factor', target: 'Coat Weight', value: 0.5 },
  ],
  LAYERED: [
    { label: 'Layer 1', op: 'layer', index: 0 },
    { label: 'Layer 2', op: 'layer', index: 1 },
    { label: 'Layer 3', op: 'layer', index: 2 },
    { label: 'Layer 4', op: 'layer', index: 3 },
  ],
  CUTOUT: [
    { label: 'Cutout variation', op: 'factor', target: 'Alpha', value: 0.0 },
    { label: 'Edge fade', op: 'factor', target: 'Alpha', value: 1.0 },
    { label: 'Detail mask', op: 'surface', color: [0.8, 0.8, 0.8], roughness: 0.7 },
    { label: 'Damage', op: 'surface', color: [0.28, 0.22, 0.18], roughness: 0.9 },
  ],
  EMISSIVE: [
    { label: 'Emission intensity', op: 'factor', target: 'Emission Strength', value: 1.0 },
    { label: 'Color blend', op: 'color', target: 'Emission Color', color: [1.0, 0.8, 0.55] },
    { label: 'Flicker influence', op: 'multiply', target: 'Emission Strength', value: 0.0, animatable: true },
    { label: 'Emissive coverage', op: 'coverage', target: 'Emission Strength' },
  ],
  DECAL: [
    { label: 'Opacity', op: 'factor', target: 'Alpha', value: 0.0 },
    { label: 'Dirt blend', op: 'surface', color: [0.18, 0.14, 0.1], roughness: 0.95 },
    { label: 'Wear', op: 'surface', color: [0.8, 0.8, 0.8], roughness: 0.3 },
    { label: 'Detail blend', op: 'surface', color: [0.72, 0.72, 0.72], roughness: 0.6 },
  ],
  GLASS: [
    { label: 'Local opacity', op: 'factor', target: 'Alpha', value: 0.5 },
    { label: 'Frosting', op: 'factor', target: 'Roughness', value: 0.65 },
    { label: 'Dirt', op: 'surface', color: [0.2, 0.18, 0.14], roughness: 0.9 },
    { label: 'Tint variation', op: 'color', target: 'Base Color', color: [0.7, 0.85, 1.0] },
  ],
  FOLIAGE: [
    { label: 'Translucency', op: 'factor', target: 'Subsurface Weight', value: 0.35 },
    { label: 'Color variation', op: 'surface', color: [0.38, 0.62, 0.2], roughness: 0.75 },
    { label: 'Dryness', op: 'factor', target: 'Roughness', value: 0.95 },
    { label: 'Detail mask', op: 'surface', color: [0.72, 0.72, 0.72], roughness: 0.6 },
  ],
  TERRAIN_4: [
    { label: 'Layer 1', op: 'layer', index: 0 },
    { label: 'Layer 2', op: 'layer', index: 1 },
    { label: 'Layer 3', op: 'layer', index: 2 },
    { label: 'Layer 4', op: 'layer', index: 3 },
  ],
  VEHICLE_PAINT: [
    { label: 'Metallic flakes', op: 'factor', target: 'Metallic', value: 0.8 },
    { label: 'Dirt', op: 'surface', color: [0.16, 0.13, 0.1], roughness: 0.95 },
    { label: 'Scratches', op: 'surface', color: [0.75, 0.75, 0.75], roughness: 0.35 },
    { label: 'Clearcoat', op: 'factor', target: 'Coat Weight', value: 0.8 },
  ],
  SKIN: [
    { label: 'Subsurface', op: 'factor', target: 'Subsurface Weight', value: 0.35 },
    { label: 'Detail normals', op: 'normal' },
    { label: 'Roughness variation', op: 'factor', target: 'Roughness', value: 0.55 },
    { label: 'Scar/detail', op: 'surface', color: [0.35, 0.08, 0.06], roughness: 0.8 },
  ],
  FUR: [
    { label: 'Fur density', op: 'factor', target: 'Anisotropic', value: 0.7 },
    { label: 'Color variation', op: 'surface', color: [0.65, 0.48, 0.32], roughness: 0.55 },
    { label: 'Roughness variation', op: 'factor', target: 'Roughness', value: 0.75 },
    { label: 'Detail', op: 'normal' },
  ],
  FEATHER: [
    { label: 'Color variation', op: 'surface', color: [0.4, 0.55, 0.8], roughness: 0.55 },
    { label: 'Iridescence', op: 'color', target: 'Emission Color', color: [0.25, 0.35, 0.7] },
    { label: 'Detail', op: 'normal' },
    { label: 'Wear', op: 'factor', target: 'Roughness', value: 0.9 },
  ],
  SCALES: [
    { label: 'Scale contrast', op: 'contrast', value: 1.8 },
    { label: 'Reflectivity variation', op: 'factor', target: 'Specular IOR Level', value: 0.8 },
    { label: 'Roughness variation', op: 'factor', target: 'Roughness', value: 0.65 },
    { label: 'Detail', op: 'surface', color: [0.72, 0.72, 0.72], roughness: 0.6 },
  ],
  CONCRETE: [
    { label: 'Dirt', op: 'surface', color: [0.2, 0.17, 0.13], roughness: 0.95 },
    { label: 'Damage', op: 'surface', color: [0.45, 0.38, 0.3], roughness: 0.9 },
    { label: 'Moisture stains', op: 'surface', color: [0.16, 0.17, 0.18], roughness: 0.28 },
    { label: 'Secondary texture', op: 'surface', color: [1.0, 1.0, 1.0], roughness: 0.8 },
  ],
  BRICK: [
    { label: 'Mortar variation', op: 'surface', color: [0.58, 0.54, 0.48], roughness: 0.9 },
    { label: 'Dirt', op: 'surface', color: [0.18, 0.14, 0.1], roughness: 0.95 },
    { label: 'Wear', op: 'surface', color: [0.78, 0.74, 0.68], roughness: 0.55 },
    { label: 'Moss', op: 'surface', color: [0.08, 0.2, 0.04], roughness: 0.95 },
  ],
  ROOF: [
    { label: 'Dirt', op: 'surface', color: [0.18, 0.14, 0.1], roughness: 0.95 },
    { label: 'Wear', op: 'surface', color: [0.78, 0.74, 0.68], roughness: 0.55 },
    { label: 'Moss', op: 'surface', color: [0.08, 0.2, 0.04], roughness: 0.95 },
    { label: 'Secondary texture', op: 'surface', color: [1.0, 1.0, 1.0], roughness: 0.8 },
  ],
  BARK: [
    { label: 'Moss', op: 'surface', color: [0.08, 0.2, 0.04], roughness: 0.95 },
    { label: 'Cracks/detail', op: 'normal' },
    { label: 'Color variation', op: 'surface', color: [0.4, 0.26, 0.12], roughness: 0.8 },
    { label: 'Secondary texture', op: 'surface', color: [1.0, 1.0, 1.0], roughness: 0.8 },
  ],
  ROCK: [
    { label: 'Moss', op: 'surface', color: [0.08, 0.2, 0.04], roughness: 0.95 },
    { label: 'Dirt', op: 'surface', color: [0.2, 0.16, 0.12], roughness: 0.95 },
    { label: 'Snow', op: 'surface', color: [0.92, 0.95, 1.0], roughness: 0.75 },
    { label: 'Secondary texture', op: 'surface', color: [1.0, 1.0, 1.0], roughness: 0.8 },
  ],
  WATER: [
    { label: 'Foam', op: 'surface', color: [0.9, 0.95, 1.0], roughness: 0.85 },
    { label: 'Depth tint influence', op: 'color', target: 'Base Color', color: [0.02, 0.12, 0.24] },
    { label: 'Surface variation', op: 'factor', target: 'Roughness', value: 0.3 },
    { label: 'Shoreline', op: 'factor', target: 'Alpha', value: 0.25 },
  ],
  FABRIC: [
    { label: 'Fiber detail', op: 'normal' },
    { label: 'Dirt', op: 'surface', color: [0.2, 0.16, 0.12], roughness: 0.95 },
    { label: 'Wear', op: 'surface', color: [0.78, 0.74, 0.68], roughness: 0.6 },
    { label: 'Secondary texture', op: 'surface', color: [1.0, 1.0, 1.0], roughness: 0.8 },
  ],
};

function buildV2Parameters(
  kind: Exclude<OfficialShaderKind, 'INTERACTIVE' | 'TWO_LAYER'>,
  v1Params: AdmShaderParameterDef[],
  customEffects?: readonly [
    Color1ChannelEffectSpec,
    Color1ChannelEffectSpec,
    Color1ChannelEffectSpec,
    Color1ChannelEffectSpec,
  ]
): AdmShaderParameterDef[] {
  const params: AdmShaderParameterDef[] =
    kind === 'LAYERED'
      ? [
          texP('layer0_texture', 'Albedo texture for PBR layer 1.'),
          texP('layer1_texture', 'Albedo texture for PBR layer 2.'),
          texP('layer2_texture', 'Albedo texture for PBR layer 3.'),
          texP('layer3_texture', 'Albedo texture for PBR layer 4.'),
          p('layer0_base_color', 'VEC4', [1, 1, 1, 1], 'Linear base color factor for layer 1.', [0, 0, 0, 0], [1, 1, 1, 1]),
          p('layer1_base_color', 'VEC4', [1, 1, 1, 1], 'Linear base color factor for layer 2.', [0, 0, 0, 0], [1, 1, 1, 1]),
          p('layer2_base_color', 'VEC4', [1, 1, 1, 1], 'Linear base color factor for layer 3.', [0, 0, 0, 0], [1, 1, 1, 1]),
          p('layer3_base_color', 'VEC4', [1, 1, 1, 1], 'Linear base color factor for layer 4.', [0, 0, 0, 0], [1, 1, 1, 1]),
          p('layer0_metallic', 'F32', 0.0, 'Metallic factor for layer 1.', 0.0, 1.0),
          p('layer1_metallic', 'F32', 0.0, 'Metallic factor for layer 2.', 0.0, 1.0),
          p('layer2_metallic', 'F32', 0.0, 'Metallic factor for layer 3.', 0.0, 1.0),
          p('layer3_metallic', 'F32', 0.0, 'Metallic factor for layer 4.', 0.0, 1.0),
          p('layer0_roughness', 'F32', 0.8, 'Roughness factor for layer 1.', 0.0, 1.0),
          p('layer1_roughness', 'F32', 0.8, 'Roughness factor for layer 2.', 0.0, 1.0),
          p('layer2_roughness', 'F32', 0.8, 'Roughness factor for layer 3.', 0.0, 1.0),
          p('layer3_roughness', 'F32', 0.8, 'Roughness factor for layer 4.', 0.0, 1.0),
          ...[0, 1, 2, 3].flatMap((i) => scalarMapParams(`layer${i}`)),
          p('layer0_emissive', 'VEC3', [0, 0, 0], 'Linear emissive factor for layer 1.', [0, 0, 0]),
          p('layer1_emissive', 'VEC3', [0, 0, 0], 'Linear emissive factor for layer 2.', [0, 0, 0]),
          p('layer2_emissive', 'VEC3', [0, 0, 0], 'Linear emissive factor for layer 3.', [0, 0, 0]),
          p('layer3_emissive', 'VEC3', [0, 0, 0], 'Linear emissive factor for layer 4.', [0, 0, 0]),
          texP('layer0_normal', 'Optional tangent-space normal map for layer 1.'),
          texP('layer1_normal', 'Optional tangent-space normal map for layer 2.'),
          texP('layer2_normal', 'Optional tangent-space normal map for layer 3.'),
          texP('layer3_normal', 'Optional tangent-space normal map for layer 4.'),
          p('uv_scale', 'VEC4', [1, 1, 1, 1], 'Per-layer UV tiling multiplier.', [0.001, 0.001, 0.001, 0.001], [1000, 1000, 1000, 1000]),
        ]
      : v1Params.map((prm) => ({ ...prm }));

  const effects = customEffects || COLOR1_CONTRACTS[kind];
  if (!effects) return params;
  for (let i = 0; i < 4; i++) {
    const channel = SHADER_MASK_CHANNELS[i];
    const ch = channel.toLowerCase();
    const effect = effects[i];
    params.push(
      p(
        `color1_${ch}_strength`,
        'F32',
        1.0,
        `Strength for the COLOR_1.${channel} mask (${effect.label}).`,
        0.0,
        1.0
      )
    );
    if (effect.op === 'surface') {
      params.push(
        p(
          `color1_${ch}_color`,
          'VEC3',
          effect.color ?? [1, 1, 1],
          `Linear overlay color for COLOR_1.${channel} (${effect.label}).`,
          [0, 0, 0],
          [1, 1, 1]
        ),
        p(
          `color1_${ch}_metallic`,
          'F32',
          effect.metallic ?? 0.0,
          `Overlay metallic factor for COLOR_1.${channel}.`,
          0.0,
          1.0
        ),
        p(
          `color1_${ch}_roughness`,
          'F32',
          effect.roughness ?? 0.8,
          `Overlay roughness for COLOR_1.${channel}.`,
          0.0,
          1.0
        ),
        texP(`color1_${ch}_texture`, `Optional sRGB albedo overlay for COLOR_1.${channel}.`),
        texP(`color1_${ch}_normal`, `Optional linear tangent-space normal overlay for COLOR_1.${channel}.`),
        ...scalarMapParams(`color1_${ch}`)
      );
    } else if (effect.op === 'factor' || effect.op === 'multiply' || effect.op === 'contrast') {
      const maximum =
        effect.op === 'multiply' || effect.op === 'contrast' || effect.target === 'Emission Strength'
          ? 4.0
          : 1.0;
      params.push(
        p(
          `color1_${ch}_value`,
          'F32',
          effect.value ?? 0.0,
          `Target value for COLOR_1.${channel} (${effect.label}).`,
          0.0,
          maximum,
          Boolean(effect.animatable)
        )
      );
    } else if (effect.op === 'color') {
      params.push(
        p(
          `color1_${ch}_color`,
          'VEC3',
          effect.color ?? [1, 1, 1],
          `Linear target color for COLOR_1.${channel} (${effect.label}).`,
          [0, 0, 0],
          [1, 1, 1]
        )
      );
    } else if (effect.op === 'normal') {
      params.push(
        texP(`color1_${ch}_normal`, `Optional linear tangent-space normal detail for COLOR_1.${channel}.`)
      );
    }
  }
  return params;
}

const CORE_20_V1_PROFILES: OfficialShaderProfile[] = [
  {
    id: 'adm.pbr.metallic_roughness',
    version: '1.0.0',
    kind: 'CORE',
    contract: '../ADM-1.0-SPEC.md#83-required-core-shader-and-reference-parameter-table',
    parameters: [],
  },
  {
    id: 'adm.pbr.layered',
    version: '1.0.0',
    kind: 'LAYERED',
    contract: '../ADM-1.0-SPEC.md#84-standard-optional-layered-shader-adm-shader-layered-1',
    parameters: [
      p(
        'layer_factor',
        'F32',
        0.0,
        'Blend factor between the base and overlay layer.',
        0.0,
        1.0,
        true
      ),
    ],
  },
  {
    id: 'adm.surface.cutout',
    version: '1.0.0',
    kind: 'CUTOUT',
    contract: 'adm.surface.cutout.v1.md',
    parameters: [],
  },
  {
    id: 'adm.surface.emissive',
    version: '1.0.0',
    kind: 'EMISSIVE',
    contract: 'adm.surface.emissive.v1.md',
    parameters: [],
  },
  {
    id: 'adm.surface.decal',
    version: '1.0.0',
    kind: 'DECAL',
    contract: 'adm.surface.decal.v1.md',
    parameters: [],
  },
  {
    id: 'adm.surface.glass',
    version: '1.0.0',
    kind: 'GLASS',
    contract: 'adm.surface.glass.v1.md',
    parameters: [
      p('glass_tint', 'VEC3', [0.8, 0.9, 1.0], 'Linear tint applied to transmitted light.', [0, 0, 0], [1, 1, 1]),
      p('reflection_tint', 'VEC3', [1.0, 1.0, 1.0], 'Linear tint applied to Fresnel reflection.', [0, 0, 0], [1, 1, 1]),
      p('transparency', 'F32', 0.9, 'Fraction of non-reflected light passed through.', 0.0, 1.0, true),
      p('ior', 'F32', 1.5, 'Index of refraction used only by the thin-surface Fresnel term.', 1.0, 2.5),
    ],
  },
  {
    id: 'adm.surface.foliage',
    version: '1.0.0',
    kind: 'FOLIAGE',
    contract: 'adm.surface.foliage.v1.md',
    parameters: [
      p('backface_tint', 'VEC3', [0.75, 0.9, 0.65], 'Linear tint for the back-face contribution.', [0, 0, 0], [1, 1, 1]),
      p('transmission', 'F32', 0.2, 'Bounded back-light transmission weight.', 0.0, 1.0),
    ],
  },
  {
    id: 'adm.terrain.four_layer',
    version: '1.0.0',
    kind: 'TERRAIN_4',
    contract: 'adm.terrain.four_layer.v1.md',
    parameters: TERRAIN_4_PARAMETERS,
  },
  {
    id: 'adm.vehicle.paint',
    version: '1.0.0',
    kind: 'VEHICLE_PAINT',
    contract: 'adm.vehicle.paint.v1.md',
    parameters: [
      p('clearcoat', 'F32', 0.5, 'Clearcoat layer weight.', 0.0, 1.0, true),
      p('clearcoat_roughness', 'F32', 0.1, 'Clearcoat roughness.', 0.0, 1.0, true),
      p('edge_tint', 'VEC3', [1.0, 0.8, 0.5], 'Linear grazing-angle paint tint.', [0, 0, 0], [1, 1, 1]),
      p('edge_tint_strength', 'F32', 0.15, 'Grazing-angle tint blend strength.', 0.0, 1.0),
    ],
  },
  {
    id: 'adm.character.skin',
    version: '1.0.0',
    kind: 'SKIN',
    contract: 'adm.character.skin.v1.md',
    approximatePreview: true,
    parameters: [
      p('subsurface_strength', 'F32', 0.1, 'Wrapped diffuse lighting strength.', 0.0, 1.0),
      p('subsurface_color', 'VEC3', [1.0, 0.5, 0.35], 'Linear subsurface tint.', [0, 0, 0], [1, 1, 1]),
      texP('detail_normal', 'Tangent-space pore detail normal texture.'),
    ],
  },
  {
    id: 'adm.animal.fur',
    version: '1.0.0',
    kind: 'FUR',
    contract: 'adm.animal.fur.v1.md',
    approximatePreview: true,
    parameters: [
      texP('fur_detail', 'Linear fur strand detail mask.'),
      p('fiber_tint', 'VEC3', [0.8, 0.7, 0.6], 'Linear fiber highlight tint.', [0, 0, 0], [1, 1, 1]),
      p('fiber_roughness', 'F32', 0.35, 'Along-tangent fiber roughness.', 0.0, 1.0),
      p('anisotropy', 'F32', 0.35, 'Tangent specular anisotropy weight.', 0.0, 1.0),
    ],
  },
  {
    id: 'adm.animal.feather',
    version: '1.0.0',
    kind: 'FEATHER',
    contract: 'adm.animal.feather.v1.md',
    parameters: [
      texP('detail_normal', 'Tangent-space barbule normal texture.'),
      p('sheen_strength', 'F32', 0.3, 'Grazing-angle sheen weight.', 0.0, 1.0),
      p('sheen_tint', 'VEC3', [0.8, 0.85, 1.0], 'Linear sheen tint.', [0, 0, 0], [1, 1, 1]),
    ],
  },
  {
    id: 'adm.animal.scales',
    version: '1.0.0',
    kind: 'SCALES',
    contract: 'adm.animal.scales.v1.md',
    parameters: [
      texP('detail_texture', 'Scale albedo detail texture.'),
      texP('scale_normal', 'Tangent-space scale normal texture.'),
      p('specular_strength', 'F32', 0.5, 'Dielectric F0 multiplier in [0.04, 0.08].', 0.0, 1.0),
      p('scale_metallic', 'F32', 0.0, 'Iridescent/metallic scale weight.', 0.0, 1.0),
    ],
  },
  {
    id: 'adm.building.concrete',
    version: '1.0.0',
    kind: 'CONCRETE',
    contract: 'adm.building.concrete.v1.md',
    parameters: [
      texP('detail_texture', 'Concrete albedo detail texture.'),
      texP('detail_normal', 'Concrete micro-normal texture.'),
      texP('dirt_mask', 'Linear dirt/weathering mask.'),
      p('detail_scale', 'F32', 4.0, 'Detail UV tiling multiplier.', 0.01, 100.0),
      p('dirt_amount', 'F32', 0.0, 'Dirt darkening weight.', 0.0, 1.0, true),
    ],
  },
  {
    id: 'adm.building.brick',
    version: '1.0.0',
    kind: 'BRICK',
    contract: 'adm.building.brick.v1.md',
    parameters: [
      texP('mortar_mask', 'Linear mortar joint mask (1 = mortar).'),
      texP('dirt_mask', 'Linear dirt/weathering mask.'),
      p('mortar_color', 'VEC3', [0.55, 0.53, 0.5], 'Linear RGB mortar color.', [0, 0, 0], [1, 1, 1]),
      p('mortar_roughness', 'F32', 0.9, 'Roughness inside mortar joints.', 0.0, 1.0),
      p('brick_roughness', 'F32', 0.75, 'Roughness on brick faces.', 0.0, 1.0),
      p('uv_scale', 'VEC2', [1.0, 1.0], 'Brick pattern UV scale.', [0.001, 0.001], [1000, 1000]),
    ],
  },
  {
    id: 'adm.building.roof',
    version: '1.0.0',
    kind: 'ROOF',
    contract: 'adm.building.roof.v1.md',
    parameters: [
      texP('detail_mask', 'Linear weathering/overlap mask.'),
      p('weather_tint', 'VEC3', [0.5, 0.5, 0.5], 'Linear weathering tint.', [0, 0, 0], [1, 1, 1]),
      p('weather_amount', 'F32', 0.0, 'Weathering mask multiplier.', 0.0, 1.0, true),
    ],
  },
  {
    id: 'adm.nature.bark',
    version: '1.0.0',
    kind: 'BARK',
    contract: 'adm.nature.bark.v1.md',
    parameters: [
      texP('detail_normal', 'Optional bark detail normal texture.'),
      texP('moss_mask', 'Linear moss/dirt coverage mask.'),
      p('uv_scale', 'VEC2', [1.0, 1.0], 'Bark texture tiling multiplier.', [0.001, 0.001], [1000, 1000]),
      p('moss_amount', 'F32', 0.0, 'Moss mask multiplier.', 0.0, 1.0, true),
    ],
  },
  {
    id: 'adm.nature.rock',
    version: '1.0.0',
    kind: 'ROCK',
    contract: 'adm.nature.rock.v1.md',
    parameters: [
      texP('detail_texture', 'Rock albedo detail texture.'),
      texP('detail_normal', 'Rock detail normal texture.'),
      texP('moss_mask', 'Linear moss/dirt mask.'),
      p('detail_scale', 'F32', 4.0, 'Detail texture tiling multiplier.', 0.01, 100.0),
      p('triplanar_scale', 'F32', 1.0, 'Object-space triplanar frequency.', 0.001, 1000.0),
    ],
  },
  {
    id: 'adm.nature.water',
    version: '1.0.0',
    kind: 'WATER',
    contract: 'adm.nature.water.v1.md',
    parameters: [
      p('water_tint', 'VEC3', [0.05, 0.25, 0.35], 'Linear water color.', [0, 0, 0], [1, 1, 1]),
      p('transparency', 'F32', 0.8, 'Base thin-surface transparency.', 0.0, 1.0, true),
      p('ior', 'F32', 1.333, 'Index of refraction for Schlick Fresnel.', 1.0, 2.5),
      p('uv_velocity', 'VEC2', [0.0, 0.0], 'UV offset velocity in cycles per second.', [-10, -10], [10, 10], true),
    ],
  },
  {
    id: 'adm.surface.fabric',
    version: '1.0.0',
    kind: 'FABRIC',
    contract: 'adm.surface.fabric.v1.md',
    approximatePreview: true,
    parameters: [
      texP('fiber_detail', 'Linear fabric fiber detail texture.'),
      texP('detail_normal', 'Tangent-space fabric detail normal texture.'),
      p('fiber_tint', 'VEC3', [0.9, 0.85, 0.8], 'Linear grazing-angle fiber tint.', [0, 0, 0], [1, 1, 1]),
      p('fiber_strength', 'F32', 0.25, 'Grazing-angle fiber lobe weight.', 0.0, 1.0),
      p('anisotropy', 'F32', 0.4, 'Tangent-oriented specular lobe strength.', 0.0, 1.0),
    ],
  },
];

const CORE_20_V2_PROFILES: OfficialShaderProfile[] = CORE_20_V1_PROFILES.map((v1Prof) => {
  const kind = v1Prof.kind as Exclude<OfficialShaderKind, 'INTERACTIVE' | 'TWO_LAYER'>;
  return {
    id: v1Prof.id,
    version: SHADER_PROFILE_V2,
    kind: v1Prof.kind,
    contract: 'ADM_shader_vertex_masks_v2.md',
    approximatePreview: v1Prof.approximatePreview,
    parameters: buildV2Parameters(kind, v1Prof.parameters),
    color1Effects: COLOR1_CONTRACTS[kind],
  };
});

export const OFFICIAL_SHADER_REGISTRY: OfficialShaderProfile[] =
  LEGACY_SHADER_PROFILES.map((profile) => {
    const kind = profile.materialKind as OfficialShaderKind;
    const color1Effects =
      profile.version === SHADER_PROFILE_V2
        ? COLOR1_CONTRACTS[kind]
        : profile.version === SHADER_PROFILE_V2_1
          ? profile.id === 'adm.pbr.metallic_roughness'
            ? CORE_V2_1_COLOR1_CONTRACT
            : COLOR1_CONTRACTS[kind]
          : profile.version === SHADER_PROFILE_V2_2 && kind === 'TERRAIN_4'
            ? COLOR1_CONTRACTS[kind]
            : undefined;
    return {
      id: profile.id,
      version: profile.version,
      kind,
      contract: profile.contract,
      ...(profile.capability ? { capability: profile.capability } : {}),
      ...(APPROXIMATE_PREVIEW_KINDS.has(kind) ? { approximatePreview: true } : {}),
      parameters: profile.parameters,
      ...(color1Effects ? { color1Effects } : {}),
    };
  });

export const OFFICIAL_SHADERS_MAP = new Map<string, OfficialShaderProfile>(
  OFFICIAL_SHADER_REGISTRY.map((prof) => [`${prof.id}@${prof.version}`, prof])
);

/**
 * TEXTURE parameters that carry sRGB-encoded albedo/emission; every other TEXTURE parameter is linear data.
 * Matches adm_blender/core/shaders.py::SHADER_COLOR_TEXTURES.
 */
export const SHADER_COLOR_TEXTURES = LEGACY_COLOR_TEXTURE_PARAMETERS;

// ============================================================================
// Reference Evaluators from adm_blender/core/shader_math.py,
// adm_blender/core/material_math.py & ADM_layered_height_profiles_v1.md
// ============================================================================

export const VERTEX_CONTROL_DEFAULTS = {
  tintOffset: 0.0,
  normalMultiplier: 1.0,
  reflectionMultiplier: 1.0,
  wetnessOffset: 0.0,
} as const;

export const COLOR0_DEFAULT: [number, number, number, number] = [0.0, 1.0, 1.0, 0.0];
export const COLOR1_DEFAULT: [number, number, number, number] = [0.0, 0.0, 0.0, 0.0];

const CHANNEL_INDEX: Record<string, number> = {
  R: 0,
  G: 1,
  B: 2,
  A: 3,
};

export function clamp01(val: number, low = 0.0, high = 1.0): number {
  return Math.min(high, Math.max(low, val));
}

export function mixScalar(a: number, b: number, t: number): number {
  const w = clamp01(t, 0.0, 1.0);
  return a * (1.0 - w) + b * w;
}

export function srgbChannelToLinear(value: number): number {
  const v = clamp01(value, 0.0, 1.0);
  if (v <= 0.04045) return v / 12.92;
  return Math.pow((v + 0.055) / 1.055, 2.4);
}

/**
 * Resolve an ADM channel selector (`'R'|'G'|'B'|'A'` or numeric `0..3`) to 0..3,
 * matching adm_blender/core/material_math.py::channel_index.
 */
export function channelIndex(channel: number | string = 0): number {
  if (typeof channel === 'string') {
    const idx = CHANNEL_INDEX[channel];
    if (idx === undefined) {
      throw new Error(`Unsupported channel selector: ${channel}`);
    }
    return idx;
  }
  const index = Math.floor(Number(channel) + 0.5);
  return Math.max(0, Math.min(3, index));
}

/**
 * Select and optionally invert one channel from a scalar or RGBA sample,
 * matching adm_blender/core/material_math.py::select_channel.
 */
export function selectChannel(
  sample: number | readonly number[],
  channel: number | string = 0,
  invert = false
): number {
  let value: number;
  if (typeof sample === 'number') {
    value = clamp01(sample);
  } else {
    const index = channelIndex(channel);
    value = clamp01(index < sample.length ? sample[index] : sample[0]);
  }
  return invert ? 1.0 - value : value;
}

/**
 * Compute effective normalized height in [0, 1], with neutral height 0.5 when missing,
 * matching adm_blender/core/material_math.py::effective_height.
 */
export function effectiveHeight(
  sample: number | readonly number[] | null | undefined,
  channel: number | string = 0,
  invert = false,
  scale = 1.0,
  bias = 0.0
): number {
  if (sample === null || sample === undefined) {
    return 0.5;
  }
  const raw = selectChannel(sample, channel, invert);
  return clamp01(raw * Number(scale) + Number(bias));
}

/**
 * Normalize non-negative layer weights with fallback to layer 0,
 * matching adm_blender/core/material_math.py::normalize_weights.
 */
export function normalizeWeights(weights: Iterable<number>): number[] {
  const clamped = Array.from(weights, (w) => Math.max(0.0, Number(w)));
  if (clamped.length === 0) {
    throw new Error('At least one layer weight is required');
  }
  const total = clamped.reduce((acc, v) => acc + v, 0);
  if (total <= 1e-12) {
    return [1.0, ...new Array(clamped.length - 1).fill(0.0)];
  }
  return clamped.map((value) => value / total);
}

/**
 * Evaluate weighted per-layer ambient occlusion in [0, 1],
 * matching adm_blender/core/material_math.py::evaluate_layer_ao.
 */
export function evaluateLayerAo(
  weights: Iterable<number>,
  aoSamples: readonly (number | readonly number[] | null | undefined)[],
  channels?: readonly (number | string)[],
  inverts?: readonly boolean[],
  strengths?: readonly number[]
): number {
  const normWeights = normalizeWeights(weights);
  const count = normWeights.length;
  const chs = channels ?? new Array(count).fill(0);
  const invs = inverts ?? new Array(count).fill(false);
  const strs = strengths ?? new Array(count).fill(1.0);
  let total = 0.0;
  for (let i = 0; i < count; i++) {
    const sample = aoSamples[i];
    const strength = clamp01(strs[i] ?? 1.0);
    const layerAo =
      sample === null || sample === undefined
        ? 1.0
        : 1.0 + (selectChannel(sample, chs[i] ?? 0, Boolean(invs[i])) - 1.0) * strength;
    total += normWeights[i] * layerAo;
  }
  return clamp01(total);
}

/**
 * Combine top-level material occlusionTexture with layered AO,
 * matching adm_blender/core/material_math.py::combine_ao.
 */
export function combineAo(
  layeredAo: number,
  topLevelSample: number | readonly number[] | null | undefined = null,
  topLevelStrength = 1.0
): number {
  const topAo =
    topLevelSample === null || topLevelSample === undefined
      ? 1.0
      : 1.0 +
        (selectChannel(topLevelSample, 0, false) - 1.0) * clamp01(topLevelStrength);
  return clamp01(topAo * clamp01(layeredAo));
}

function normalizeVec3(
  vector: readonly number[],
  fallback: [number, number, number] = [0.0, 0.0, 1.0]
): [number, number, number] {
  const x = Number(vector[0] ?? 0);
  const y = Number(vector[1] ?? 0);
  const z = Number(vector[2] ?? 0);
  const length = Math.hypot(x, y, z);
  if (length <= 1e-12) return fallback;
  return [x / length, y / length, z / length];
}

/**
 * Normalize and blend tangent-space normals with missing layers treated as [0, 0, 1],
 * matching adm_blender/core/material_math.py::blend_normals.
 */
export function blendNormals(
  weights: Iterable<number>,
  normals: readonly (readonly number[] | null | undefined)[]
): [number, number, number] {
  const normWeights = normalizeWeights(weights);
  let x = 0.0;
  let y = 0.0;
  let z = 0.0;
  for (let i = 0; i < normWeights.length; i++) {
    const w = normWeights[i];
    const normal = normals[i];
    const [nx, ny, nz] =
      normal === null || normal === undefined ? [0.0, 0.0, 1.0] : normalizeVec3(normal);
    x += w * nx;
    y += w * ny;
    z += w * nz;
  }
  return normalizeVec3([x, y, z]);
}

export interface BlendedLayerSurface {
  base_color: number[];
  metallic: number;
  roughness: number;
  emissive: number[];
}

export function triplanarCoordinates(
  position: readonly [number, number, number],
  normal: readonly [number, number, number],
  scale = 1,
  blendPower = 4,
): {
  uv: [[number, number], [number, number], [number, number]];
  weights: [number, number, number];
} {
  if ([...position, ...normal].some((value) => !Number.isFinite(value))
    || !Number.isFinite(scale) || scale < 0.001 || scale > 1000
    || !Number.isFinite(blendPower) || blendPower < 1 || blendPower > 16) {
    throw new Error('Invalid triplanar projection inputs');
  }
  const maximum = Math.max(...normal.map(Math.abs));
  const n = maximum > 0 ? normal.map((value) => value / maximum) : [0, 1, 0];
  const signs = n.map((value) => value < 0 ? -1 : 1);
  const weighted = n.map((value) => Math.abs(value) ** blendPower);
  const sum = weighted[0] + weighted[1] + weighted[2];
  const [x, y, z] = position.map((value) => value * scale);
  if (![x, y, z].every(Number.isFinite)) throw new Error('Triplanar coordinates exceed the numeric range');
  return {
    uv: [[-signs[0] * z, y], [x, -signs[1] * z], [signs[2] * x, y]],
    weights: [weighted[0] / sum, weighted[1] / sum, weighted[2] / sum],
  };
}

export interface MaterialSystemAntiTilingTap {
  uv: [number, number];
  weight: number;
  transform: [[number, number], [number, number]];
}

export interface MaterialSystemStochasticTap {
  uv: [number, number];
  weight: number;
}

function materialSystemCellHash(cellX: number, cellY: number, seed: number): number {
  let value = (
    Math.imul(cellX >>> 0, 0x9E3779B1)
    ^ Math.imul(cellY >>> 0, 0x85EBCA77)
    ^ seed
  ) >>> 0;
  value = (value ^ (value >>> 16)) >>> 0;
  value = Math.imul(value, 0x7FEB352D) >>> 0;
  value = (value ^ (value >>> 15)) >>> 0;
  value = Math.imul(value, 0x846CA68B) >>> 0;
  return (value ^ (value >>> 16)) >>> 0;
}

function materialSystemAntiTilingTransform(
  cellX: number,
  cellY: number,
  seed: number,
): [[number, number], [number, number]] {
  const hash = materialSystemCellHash(cellX, cellY, seed);
  const rotations: [[number, number], [number, number]][] = [
    [[1, 0], [0, 1]],
    [[0, -1], [1, 0]],
    [[-1, 0], [0, -1]],
    [[0, 1], [-1, 0]],
  ];
  const rotated = rotations[hash & 3];
  const negate = (value: number) => value === 0 ? 0 : -value;
  return (hash & 4) === 0
    ? rotated
    : [[negate(rotated[0][0]), rotated[0][1]], [negate(rotated[1][0]), rotated[1][1]]];
}

export function materialSystemAntiTilingTaps(
  uv: readonly [number, number],
  seed = 0,
  cellSize = 1,
): [MaterialSystemAntiTilingTap, MaterialSystemAntiTilingTap, MaterialSystemAntiTilingTap, MaterialSystemAntiTilingTap] {
  if (uv.some((value) => !Number.isFinite(value))
    || !Number.isInteger(seed) || seed < 0 || seed > 0xFFFFFFFF
    || !Number.isFinite(cellSize) || cellSize < 1e-6 || cellSize > 1e6) {
    throw new Error('Invalid material-system anti-tiling inputs');
  }
  const x = uv[0] / cellSize;
  const y = uv[1] / cellSize;
  const baseX = Math.floor(x);
  const baseY = Math.floor(y);
  if (![baseX, baseX + 1, baseY, baseY + 1].every(
    (value) => value >= -0x80000000 && value <= 0x7FFFFFFF,
  )) {
    throw new Error('Material-system anti-tiling cell coordinates exceed the signed 32-bit range');
  }

  const fx = x - baseX;
  const fy = y - baseY;
  const blendX = fx * fx * (3 - 2 * fx);
  const blendY = fy * fy * (3 - 2 * fy);
  const cells: [number, number, number][] = [
    [baseX, baseY, (1 - blendX) * (1 - blendY)],
    [baseX + 1, baseY, blendX * (1 - blendY)],
    [baseX, baseY + 1, (1 - blendX) * blendY],
    [baseX + 1, baseY + 1, blendX * blendY],
  ];

  return cells.map(([cellX, cellY, weight]) => {
    const transform = materialSystemAntiTilingTransform(cellX, cellY, seed);
    const hash = materialSystemCellHash(
      cellX ^ 0xA511E9B3,
      cellY ^ 0x63D83595,
      (seed ^ 0x9E3779B9) >>> 0,
    );
    const offsetX = (hash & 0xFFFF) / 65536;
    const offsetY = ((hash >>> 16) & 0xFFFF) / 65536;
    const localX = x - cellX;
    const localY = y - cellY;
    return {
      uv: [
        transform[0][0] * localX + transform[0][1] * localY + offsetX,
        transform[1][0] * localX + transform[1][1] * localY + offsetY,
      ],
      weight,
      transform,
    };
  }) as [MaterialSystemAntiTilingTap, MaterialSystemAntiTilingTap, MaterialSystemAntiTilingTap, MaterialSystemAntiTilingTap];
}

export function materialSystemStochasticTaps(
  uv: readonly [number, number],
  seed = 0,
  cellSize = 1,
  offsetStrength = 0.65,
  blendSharpness = 2,
): [MaterialSystemStochasticTap, MaterialSystemStochasticTap, MaterialSystemStochasticTap, MaterialSystemStochasticTap] {
  if (uv.some((value) => !Number.isFinite(value))
    || !Number.isInteger(seed) || seed < 0 || seed > 0xFFFFFFFF
    || !Number.isFinite(cellSize) || cellSize < 1e-6 || cellSize > 1e6
    || !Number.isFinite(offsetStrength) || offsetStrength < 0 || offsetStrength > 1
    || !Number.isFinite(blendSharpness) || blendSharpness < 1 || blendSharpness > 8) {
    throw new Error('Invalid material-system stochastic sampling inputs');
  }
  const qx = uv[0] / cellSize;
  const qy = uv[1] / cellSize;
  const baseX = Math.floor(qx);
  const baseY = Math.floor(qy);
  if (![baseX, baseX + 1, baseY, baseY + 1].every(
    (value) => value >= -0x80000000 && value <= 0x7FFFFFFF,
  )) {
    throw new Error('Material-system stochastic cell coordinates exceed the signed 32-bit range');
  }

  const shape = (fraction: number) => {
    const smooth = fraction * fraction * (3 - 2 * fraction);
    const rise = smooth ** blendSharpness;
    const fall = (1 - smooth) ** blendSharpness;
    return rise / (rise + fall);
  };
  const tx = shape(qx - baseX);
  const ty = shape(qy - baseY);
  const cells: [number, number, number][] = [
    [baseX, baseY, (1 - tx) * (1 - ty)],
    [baseX + 1, baseY, tx * (1 - ty)],
    [baseX, baseY + 1, (1 - tx) * ty],
    [baseX + 1, baseY + 1, tx * ty],
  ];

  return cells.map(([cellX, cellY, weight]) => {
    const hash = materialSystemCellHash(
      cellX ^ 0xA511E9B3,
      cellY ^ 0x63D83595,
      (seed ^ 0x9E3779B9) >>> 0,
    );
    const offsetX = ((hash & 0xFFFF) / 65536) * offsetStrength;
    const offsetY = (((hash >>> 16) & 0xFFFF) / 65536) * offsetStrength;
    return {
      uv: [qx - cellX + offsetX, qy - cellY + offsetY],
      weight,
    };
  }) as [MaterialSystemStochasticTap, MaterialSystemStochasticTap, MaterialSystemStochasticTap, MaterialSystemStochasticTap];
}

export function materialSystemStochasticDerivatives(
  duvdx: readonly [number, number],
  duvdy: readonly [number, number],
  cellSize: number,
): [[number, number], [number, number]] {
  if ([...duvdx, ...duvdy, cellSize].some((value) => !Number.isFinite(value))
    || cellSize < 1e-6 || cellSize > 1e6) {
    throw new Error('Invalid material-system stochastic derivatives');
  }
  return [
    [duvdx[0] / cellSize, duvdx[1] / cellSize],
    [duvdy[0] / cellSize, duvdy[1] / cellSize],
  ];
}

export function materialSystemStochasticBlend(
  baseSample: readonly number[],
  taps: readonly MaterialSystemStochasticTap[],
  tapSamples: readonly (readonly number[])[],
  variationStrength: number,
): number[] {
  if (taps.length !== 4 || tapSamples.length !== 4
    || baseSample.length === 0
    || !Number.isFinite(variationStrength) || variationStrength < 0 || variationStrength > 1
    || baseSample.some((value) => !Number.isFinite(value))
    || tapSamples.some((sample) => sample.length !== baseSample.length
      || sample.some((value) => !Number.isFinite(value)))
    || taps.some((tap) => !Number.isFinite(tap.weight) || tap.weight < 0)) {
    throw new Error('Invalid material-system stochastic blend inputs');
  }
  const weightSum = taps.reduce((sum, tap) => sum + tap.weight, 0);
  if (!Number.isFinite(weightSum) || Math.abs(weightSum - 1) > 1e-12) {
    throw new Error('Material-system stochastic tap weights must sum to one');
  }
  return baseSample.map((base, channel) => {
    const stochastic = taps.reduce(
      (sum, tap, index) => sum + tap.weight * tapSamples[index][channel],
      0,
    );
    return base * (1 - variationStrength) + stochastic * variationStrength;
  });
}

export function materialSystemStochasticBlendNormal(
  baseNormal: readonly [number, number, number],
  taps: readonly MaterialSystemStochasticTap[],
  tapNormals: readonly (readonly [number, number, number])[],
  variationStrength: number,
): [number, number, number] {
  if (taps.length !== 4 || tapNormals.length !== 4
    || !Number.isFinite(variationStrength) || variationStrength < 0 || variationStrength > 1
    || [...baseNormal, ...tapNormals.flat()].some((value) => !Number.isFinite(value))) {
    throw new Error('Invalid material-system stochastic normal blend inputs');
  }
  const tapWeightSum = taps.reduce((sum, tap) => sum + tap.weight, 0);
  if (taps.some((tap) => !Number.isFinite(tap.weight) || tap.weight < 0)
    || Math.abs(tapWeightSum - 1) > 1e-12) {
    throw new Error('Material-system stochastic tap weights must sum to one');
  }
  const normalize = (normal: readonly [number, number, number]) => {
    const length = Math.hypot(...normal);
    if (length <= 1e-12) throw new Error('Material-system stochastic normal is degenerate');
    return normal.map((value) => value / length) as [number, number, number];
  };
  const normalizedBase = normalize(baseNormal);
  const blended = tapNormals.map(normalize).reduce<[number, number, number]>((sum, normal, index) => [
    sum[0] + taps[index].weight * normal[0],
    sum[1] + taps[index].weight * normal[1],
    sum[2] + taps[index].weight * normal[2],
  ], [0, 0, 0]);
  const normalizedBlend = normalize(blended);
  return normalize(normalizedBase.map((value, index) => (
    value * (1 - variationStrength) + normalizedBlend[index] * variationStrength
  )) as [number, number, number]);
}

export function materialSystemAntiTilingBlend(
  baseSample: readonly number[],
  taps: readonly MaterialSystemAntiTilingTap[],
  tapSamples: readonly (readonly number[])[],
  strength: number,
): number[] {
  if (taps.length !== 4 || tapSamples.length !== 4
    || baseSample.length === 0
    || !Number.isFinite(strength) || strength < 0 || strength > 1
    || baseSample.some((value) => !Number.isFinite(value))
    || tapSamples.some((sample) => sample.length !== baseSample.length
      || sample.some((value) => !Number.isFinite(value)))
    || taps.some((tap) => !Number.isFinite(tap.weight) || tap.weight < 0)) {
    throw new Error('Invalid material-system anti-tiling blend inputs');
  }
  const weightSum = taps.reduce((sum, tap) => sum + tap.weight, 0);
  if (!Number.isFinite(weightSum) || Math.abs(weightSum - 1) > 1e-12) {
    throw new Error('Material-system anti-tiling tap weights must sum to one');
  }
  return baseSample.map((base, channel) => {
    const antiTiled = taps.reduce(
      (sum, tap, index) => sum + tap.weight * tapSamples[index][channel],
      0,
    );
    return base * (1 - strength) + antiTiled * strength;
  });
}

export function materialSystemAntiTilingDerivatives(
  duvdx: readonly [number, number],
  duvdy: readonly [number, number],
  transform: readonly [readonly [number, number], readonly [number, number]],
  cellSize: number,
): [[number, number], [number, number]] {
  const values = [...duvdx, ...duvdy, ...transform[0], ...transform[1], cellSize];
  if (values.some((value) => !Number.isFinite(value)) || cellSize < 1e-6 || cellSize > 1e6) {
    throw new Error('Invalid material-system anti-tiling derivatives');
  }
  const row0Length = Math.hypot(...transform[0]);
  const row1Length = Math.hypot(...transform[1]);
  const dot = transform[0][0] * transform[1][0] + transform[0][1] * transform[1][1];
  if (Math.abs(row0Length - 1) > 1e-12 || Math.abs(row1Length - 1) > 1e-12 || Math.abs(dot) > 1e-12) {
    throw new Error('Material-system anti-tiling derivative transform must be orthogonal');
  }
  const transformDerivative = (derivative: readonly [number, number]): [number, number] => [
    (transform[0][0] * derivative[0] + transform[0][1] * derivative[1]) / cellSize,
    (transform[1][0] * derivative[0] + transform[1][1] * derivative[1]) / cellSize,
  ];
  return [transformDerivative(duvdx), transformDerivative(duvdy)];
}

export function materialSystemAntiTilingNormal(
  sample: readonly [number, number, number],
  transform: readonly [readonly [number, number], readonly [number, number]],
): [number, number, number] {
  const values = [...sample, ...transform[0], ...transform[1]];
  if (values.some((value) => !Number.isFinite(value))) {
    throw new Error('Invalid material-system anti-tiling normal inputs');
  }
  const row0Length = Math.hypot(...transform[0]);
  const row1Length = Math.hypot(...transform[1]);
  const dot = transform[0][0] * transform[1][0] + transform[0][1] * transform[1][1];
  if (Math.abs(row0Length - 1) > 1e-12 || Math.abs(row1Length - 1) > 1e-12 || Math.abs(dot) > 1e-12) {
    throw new Error('Material-system anti-tiling normal transform must be orthogonal');
  }
  const x = transform[0][0] * sample[0] + transform[1][0] * sample[1];
  const y = transform[0][1] * sample[0] + transform[1][1] * sample[1];
  const length = Math.hypot(x, y, sample[2]);
  if (length <= 1e-12) throw new Error('Material-system anti-tiling normal is degenerate');
  return [x / length, y / length, sample[2] / length];
}

export function materialSystemAntiTilingBlendNormal(
  baseNormal: readonly [number, number, number],
  taps: readonly MaterialSystemAntiTilingTap[],
  tapNormals: readonly (readonly [number, number, number])[],
  strength: number,
): [number, number, number] {
  if (taps.length !== 4 || tapNormals.length !== 4
    || !Number.isFinite(strength) || strength < 0 || strength > 1
    || [...baseNormal, ...tapNormals.flat()].some((value) => !Number.isFinite(value))) {
    throw new Error('Invalid material-system anti-tiling normal blend inputs');
  }
  const tapWeightSum = taps.reduce((sum, tap) => sum + tap.weight, 0);
  if (taps.some((tap) => !Number.isFinite(tap.weight) || tap.weight < 0)
    || Math.abs(tapWeightSum - 1) > 1e-12) {
    throw new Error('Material-system anti-tiling tap weights must sum to one');
  }
  const transformed = tapNormals.map((normal, index) => (
    materialSystemAntiTilingNormal(normal, taps[index].transform)
  ));
  const blended = transformed.reduce<[number, number, number]>((sum, normal, index) => [
    sum[0] + taps[index].weight * normal[0],
    sum[1] + taps[index].weight * normal[1],
    sum[2] + taps[index].weight * normal[2],
  ], [0, 0, 0]);
  const baseLength = Math.hypot(...baseNormal);
  const blendedLength = Math.hypot(...blended);
  if (baseLength <= 1e-12 || blendedLength <= 1e-12) {
    throw new Error('Material-system anti-tiling normal blend is degenerate');
  }
  const normalizedBase = baseNormal.map((value) => value / baseLength);
  const normalizedBlend = blended.map((value) => value / blendedLength);
  const result = normalizedBase.map((value, index) => (
    value * (1 - strength) + normalizedBlend[index] * strength
  ));
  const resultLength = Math.hypot(...result);
  if (resultLength <= 1e-12) throw new Error('Material-system anti-tiling normal blend is degenerate');
  return result.map((value) => value / resultLength) as [number, number, number];
}

export function materialDistanceLodFactor(
  distanceMeters: number,
  nearDistanceMeters: number,
  farDistanceMeters: number,
  transitionWidthMeters: number,
): number {
  const values = [distanceMeters, nearDistanceMeters, farDistanceMeters, transitionWidthMeters];
  if (values.some((value) => !Number.isFinite(value))
    || distanceMeters < 0 || distanceMeters > 1e9
    || nearDistanceMeters < 0 || nearDistanceMeters > 1e6
    || farDistanceMeters < 0 || farDistanceMeters > 1e6
    || transitionWidthMeters < 0 || transitionWidthMeters > 1e5
    || farDistanceMeters <= nearDistanceMeters) {
    throw new Error('Invalid material distance LOD inputs');
  }
  if (distanceMeters >= farDistanceMeters) return 0;
  if (transitionWidthMeters === 0) return 1;
  const transitionStart = Math.max(nearDistanceMeters, farDistanceMeters - transitionWidthMeters);
  if (distanceMeters <= transitionStart) return 1;
  const t = (distanceMeters - transitionStart) / (farDistanceMeters - transitionStart);
  const smooth = t * t * (3 - 2 * t);
  return 1 - smooth;
}

/**
 * Returns linearly weighted PBR factors for layers in the same order as their weights.
 */
export function blendLayerSurface(
  weights: Iterable<number>,
  baseColors: readonly (readonly number[])[],
  metallic: readonly number[],
  roughness: readonly number[],
  emissive: readonly (readonly number[])[]
): BlendedLayerSurface {
  const rawWeights = Array.from(weights);
  if (rawWeights.length === 0) {
    throw new Error('At least one layer weight is required');
  }
  if (rawWeights.some((value) => !Number.isFinite(value) || value < 0)) {
    throw new Error('Layer weights must be finite and non-negative');
  }
  if ([baseColors, metallic, roughness, emissive].some((values) => values.length !== rawWeights.length)) {
    throw new Error('Layer surface properties must match the weight count');
  }
  const normalized = normalizeWeights(rawWeights);

  const blendScalar = (values: readonly number[], name: string): number => {
    if (values.some((value) => !Number.isFinite(value))) {
      throw new Error(`${name} values must be finite`);
    }
    return values.reduce((total, value, index) => total + normalized[index] * value, 0);
  };
  const blendVector = (
    values: readonly (readonly number[])[],
    size: number,
    name: string
  ): number[] => {
    if (values.some((value) => value.length !== size || value.some((component) => !Number.isFinite(component)))) {
      throw new Error(`${name} values must have ${size} finite components`);
    }
    return Array.from({ length: size }, (_, axis) => (
      values.reduce((total, value, index) => total + normalized[index] * value[axis], 0)
    ));
  };

  return {
    base_color: blendVector(baseColors, 4, 'Base color'),
    metallic: blendScalar(metallic, 'Metallic'),
    roughness: blendScalar(roughness, 'Roughness'),
    emissive: blendVector(emissive, 3, 'Emissive'),
  };
}

/**
 * Compute height-aware layer weights that preserve single-layer regions,
 * matching adm_blender/core/material_math.py::height_blend_weights.
 */
export function heightBlendWeights(
  weights: Iterable<number>,
  heights: readonly (number | null | undefined)[],
  transition = 0.2,
  strength = 1.0,
  present?: readonly boolean[] | null
): number[] {
  const base = normalizeWeights(weights);
  if (heights.length !== base.length) {
    throw new Error('Height count must match weight count');
  }
  const hasHeight =
    present !== null && present !== undefined
      ? present.map(Boolean)
      : heights.map((h) => h !== null && h !== undefined);
  const resolved = heights.map((h) => (h === null || h === undefined ? 0.5 : clamp01(h)));
  const str = clamp01(strength);
  if (str === 0.0 || !hasHeight.some(Boolean)) {
    return base;
  }
  const activeIndices = base
    .map((w, idx) => (w > 1e-12 ? idx : -1))
    .filter((idx) => idx >= 0);
  if (activeIndices.length <= 1) {
    return base;
  }
  const trans = Math.max(1e-3, Math.min(1.0, Number(transition)));
  const highest = Math.max(...activeIndices.map((idx) => resolved[idx]));
  const raw = base.map((w, idx) => {
    if (w <= 0.0) return 0.0;
    const exponent = Math.max(-80.0, Math.min(0.0, (resolved[idx] - highest) / trans));
    return w * Math.exp(exponent);
  });
  const aware = normalizeWeights(raw);
  const blended = base.map((b, i) => (1.0 - str) * b + str * aware[i]);
  return normalizeWeights(blended);
}

function boundedOffset(
  du: number,
  dv: number,
  maxDelta: number
): [number, number] {
  const limit = Math.max(0.0, Number(maxDelta));
  if (limit <= 0.0) return [0.0, 0.0];
  const length = Math.hypot(du, dv);
  if (length <= limit || length <= 1e-12) return [du, dv];
  const ratio = limit / length;
  return [du * ratio, dv * ratio];
}

/**
 * Single-step tangent-space parallax UV offset,
 * matching adm_blender/core/material_math.py::parallax_offset.
 */
export function parallaxOffset(
  uv: readonly [number, number] | number[],
  viewTangent: readonly [number, number, number] | number[],
  height: number,
  referenceHeight = 0.5,
  scale = 0.05,
  minimumViewZ = 0.1
): [number, number] {
  const sc = Math.max(0.0, Math.min(1.0, Number(scale)));
  const u = Number(uv[0] ?? 0);
  const v = Number(uv[1] ?? 0);
  if (sc === 0.0) return [u, v];
  const [vx, vy, vz] = normalizeVec3(viewTangent);
  if (vz <= 0.0) return [u, v];
  const safeZ = Math.max(Math.max(1e-3, Number(minimumViewZ)), vz);
  const delta = clamp01(height) - clamp01(referenceHeight);
  const factor = (delta * sc) / safeZ;
  const [du, dv] = boundedOffset(-vx * factor, -vy * factor, sc);
  return [u + du, v + dv];
}

/**
 * Reference parallax occlusion mapping (POM) UV solver with linear crossing refinement,
 * matching adm_blender/core/material_math.py::parallax_occlusion.
 */
export function parallaxOcclusion(
  uv: readonly [number, number] | number[],
  viewTangent: readonly [number, number, number] | number[],
  sampleHeight: (u: number, v: number) => number,
  scale = 0.05,
  minSteps = 8,
  maxSteps = 32,
  minimumViewZ = 0.1
): [number, number] {
  const sc = Math.max(0.0, Math.min(1.0, Number(scale)));
  const u0 = Number(uv[0] ?? 0);
  const v0 = Number(uv[1] ?? 0);
  if (sc === 0.0) return [u0, v0];
  const minS = Math.trunc(minSteps);
  const maxS = Math.trunc(maxSteps);
  if (minS < 1 || maxS < minS || maxS > 256) {
    throw new Error('POM step range must satisfy 1 <= minSteps <= maxSteps <= 256');
  }
  const [vx, vy, vz] = normalizeVec3(viewTangent);
  if (vz <= 0.0) return [u0, v0];
  const minZ = Math.max(1e-3, Number(minimumViewZ));
  const safeZ = Math.max(minZ, vz);
  const mix = 1.0 - clamp01(vz);
  const count = Math.max(minS, Math.min(maxS, Math.round(minS + (maxS - minS) * mix)));
  const stepDepth = 1.0 / count;
  const [totalU, totalV] = boundedOffset((-vx / safeZ) * sc, (-vy / safeZ) * sc, sc);
  const stepU = totalU * stepDepth;
  const stepV = totalV * stepDepth;

  let prevU = u0;
  let prevV = v0;
  let prevDepth = 0.0;
  let prevField = 1.0 - clamp01(sampleHeight(prevU, prevV));

  for (let step = 1; step <= count; step++) {
    const depth = step * stepDepth;
    const curU = u0 + stepU * step;
    const curV = v0 + stepV * step;
    const field = 1.0 - clamp01(sampleHeight(curU, curV));
    if (depth >= field) {
      const curDiff = depth - field;
      const prevDiff = prevField - prevDepth;
      const denom = curDiff + prevDiff;
      const t = denom <= 1e-12 ? 0.0 : clamp01(prevDiff / denom);
      return [
        prevU + (curU - prevU) * t,
        prevV + (curV - prevV) * t,
      ];
    }
    prevU = curU;
    prevV = curV;
    prevDepth = depth;
    prevField = field;
  }

  return [prevU, prevV];
}

/**
 * Evaluate ADM_terrain_control_map_v1 UV coordinates,
 * matching adm_blender/core/material_math.py::terrain_control_map_uv.
 */
export function terrainControlMapUv(
  mapping: AdmTerrainControlMapMapping | string = 'UV',
  uv: readonly [number, number] | number[] = [0.0, 0.0],
  worldPosition: readonly [number, number, number] | number[] = [0.0, 0.0, 0.0],
  origin: readonly [number, number] | number[] = [0.0, 0.0],
  scale: readonly [number, number] | number[] = [1.0, 1.0],
  offset: readonly [number, number] | number[] = [0.0, 0.0]
): [number, number] {
  const sx = Number(scale[0] ?? 1.0);
  const sy = Number(scale[1] ?? 1.0);
  const ox = Number(offset[0] ?? 0.0);
  const oy = Number(offset[1] ?? 0.0);
  const orgX = Number(origin[0] ?? 0.0);
  const orgY = Number(origin[1] ?? 0.0);
  if (
    !Number.isFinite(sx) ||
    !Number.isFinite(sy) ||
    sx === 0.0 ||
    sy === 0.0 ||
    Math.abs(sx) > 1e6 ||
    Math.abs(sy) > 1e6
  ) {
    throw new Error('Control Map scale must be bounded and non-zero');
  }
  if (
    !Number.isFinite(ox) ||
    !Number.isFinite(oy) ||
    !Number.isFinite(orgX) ||
    !Number.isFinite(orgY) ||
    Math.abs(ox) > 1e9 ||
    Math.abs(oy) > 1e9 ||
    Math.abs(orgX) > 1e9 ||
    Math.abs(orgY) > 1e9
  ) {
    throw new Error('Control Map offset and origin must be bounded');
  }
  if (mapping === 'UV') {
    const u0 = Number(uv[0] ?? 0.0);
    const v0 = Number(uv[1] ?? 0.0);
    return [u0 * sx + ox, v0 * sy + oy];
  }
  if (mapping === 'WORLD_PLANAR_XZ') {
    const wx = Number(worldPosition[0] ?? 0.0);
    const wz = Number(worldPosition[2] ?? 0.0);
    return [(wx - orgX) * sx + ox, (wz - orgY) * sy + oy];
  }
  throw new Error(`Unsupported terrain control-map mapping: ${mapping}`);
}

/**
 * Evaluate ADM_terrain_macro_color_v1 UV coordinates,
 * matching adm_blender/core/material_math.py::terrain_macro_color_uv.
 */
export function terrainMacroColorUv(
  projection: AdmTerrainMacroProjection | string = 'SHARED_WORLD_XZ',
  uv: readonly [number, number] | number[] = [0.0, 0.0],
  worldPosition: readonly [number, number, number] | number[] = [0.0, 0.0, 0.0],
  origin: readonly [number, number] | number[] = [0.0, 0.0],
  scale: readonly [number, number] | number[] = [1.0, 1.0],
  offset: readonly [number, number] | number[] = [0.0, 0.0]
): [number, number] {
  const mapping =
    projection === 'LOCAL_UV'
      ? 'UV'
      : projection === 'SHARED_WORLD_XZ'
        ? 'WORLD_PLANAR_XZ'
        : null;
  if (!mapping) {
    throw new Error(`Unsupported terrain macro-color projection: ${projection}`);
  }
  return terrainControlMapUv(mapping, uv, worldPosition, origin, scale, offset);
}

/**
 * Evaluate ADM_terrain_macro_normal_v1 UV coordinates,
 * matching adm_blender/core/material_math.py::terrain_macro_normal_uv.
 */
export function terrainMacroNormalUv(
  projection: AdmTerrainMacroProjection | string = 'SHARED_WORLD_XZ',
  uv: readonly [number, number] | number[] = [0.0, 0.0],
  worldPosition: readonly [number, number, number] | number[] = [0.0, 0.0, 0.0],
  origin: readonly [number, number] | number[] = [0.0, 0.0],
  scale: readonly [number, number] | number[] = [1.0, 1.0],
  offset: readonly [number, number] | number[] = [0.0, 0.0]
): [number, number] {
  return terrainMacroColorUv(projection, uv, worldPosition, origin, scale, offset);
}

/**
 * Evaluate ADM_terrain_control_map_v1 four-layer base weights before height blending,
 * matching adm_blender/core/material_math.py::terrain_control_map_weights.
 */
export function terrainControlMapWeights(
  mode: AdmTerrainControlMapMode | string = 'VERTEX_ONLY',
  vertexWeights: readonly number[] = [1.0, 0.0, 0.0, 0.0],
  textureSample: readonly number[] | null | undefined = null,
  strength = 1.0,
  channelOrder: readonly (number | string)[] = [0, 1, 2, 3],
  overrideMask: readonly (number | boolean)[] = [1.0, 1.0, 1.0, 1.0]
): [number, number, number, number] {
  const vRaw = Array.from(vertexWeights, (v) => clamp01(Number(v)));
  if (vRaw.length !== 4) {
    throw new Error('Terrain control maps require 4 vertex weights');
  }
  const base = normalizeWeights(vRaw) as [number, number, number, number];
  const str = clamp01(strength);
  if (channelOrder.length !== 4) {
    throw new Error('channelOrder must contain 4 distinct channels');
  }
  const order = channelOrder.map((ch) => channelIndex(ch));
  if (new Set(order).size !== 4) {
    throw new Error('channelOrder must contain 4 distinct channels');
  }
  if (overrideMask.length !== 4) {
    throw new Error('overrideMask must contain 4 components');
  }
  const mask = overrideMask.map((v) =>
    typeof v === 'boolean' ? (v ? 1.0 : 0.0) : clamp01(Number(v))
  );
  if (mode === 'VERTEX_ONLY' || !textureSample) {
    return base;
  }
  const sample = Array.from(textureSample, (v) => clamp01(Number(v)));
  let canonical: [number, number, number, number];
  if (mode === 'TEXTURE_RGB_IMPLICIT') {
    if (sample.length < 3) {
      throw new Error('TEXTURE_RGB_IMPLICIT requires at least 3 sampled channels');
    }
    const r = sample[0];
    const g = sample[1];
    const b = sample[2];
    canonical = [Math.max(0.0, 1.0 - r - g - b), r, g, b];
  } else {
    while (sample.length < 4) {
      sample.push(0.0);
    }
    canonical = [sample[0], sample[1], sample[2], sample[3]];
  }
  const control = normalizeWeights(order.map((idx) => canonical[idx])) as [
    number,
    number,
    number,
    number,
  ];

  if (mode === 'TEXTURE_RGBA' || mode === 'TEXTURE_RGB_IMPLICIT') {
    const res = [0, 1, 2, 3].map((i) => (1.0 - str) * base[i] + str * control[i]);
    return normalizeWeights(res) as [number, number, number, number];
  }
  if (mode === 'VERTEX_MULTIPLY') {
    const multiplied = normalizeWeights([0, 1, 2, 3].map((i) => base[i] * control[i]));
    const res = [0, 1, 2, 3].map((i) => (1.0 - str) * base[i] + str * multiplied[i]);
    return normalizeWeights(res) as [number, number, number, number];
  }
  if (mode === 'VERTEX_OVERRIDE') {
    const res = [0, 1, 2, 3].map(
      (i) => base[i] * (1.0 - str * mask[i]) + control[i] * str * mask[i]
    );
    return normalizeWeights(res) as [number, number, number, number];
  }
  if (mode === 'VERTEX_MODULATE') {
    const res = [0, 1, 2, 3].map(
      (i) => base[i] * (1.0 - str + str * 4.0 * control[i])
    );
    return normalizeWeights(res) as [number, number, number, number];
  }
  throw new Error(`Unsupported terrain control-map mode: ${mode}`);
}

/**
 * Apply macro color to one linear base color using a weighted influence.
 */
export function terrainMacroColor(
  baseRgb: readonly number[],
  macroSampleLinear: readonly number[],
  weights: Iterable<number> = [1.0, 0.0, 0.0, 0.0],
  blendMode: AdmTerrainMacroColorBlendMode | string = 'MULTIPLY',
  strength = 0.35,
  layerInfluence: readonly number[] = [1.0, 1.0, 1.0, 1.0]
): [number, number, number] {
  if (baseRgb.length < 3 || macroSampleLinear.length < 3) {
    throw new Error('baseRgb and macroSampleLinear must have at least 3 channels');
  }
  const wNorm = normalizeWeights(weights);
  if (wNorm.length !== 4 || layerInfluence.length !== 4) {
    throw new Error('Terrain macro color requires 4 layer weights and 4 layerInfluence values');
  }
  if (blendMode !== 'MULTIPLY' && blendMode !== 'TINT' && blendMode !== 'LERP') {
    throw new Error(`Unsupported terrain macro-color blendMode: ${blendMode}`);
  }
  const base: [number, number, number] = [
    clamp01(baseRgb[0]),
    clamp01(baseRgb[1]),
    clamp01(baseRgb[2]),
  ];
  const macro: [number, number, number] = [
    clamp01(macroSampleLinear[0]),
    clamp01(macroSampleLinear[1]),
    clamp01(macroSampleLinear[2]),
  ];
  const alphaMacro = macroSampleLinear.length >= 4 ? clamp01(macroSampleLinear[3]) : 1.0;
  const influence = clamp01(
    [0, 1, 2, 3].reduce((acc, i) => acc + wNorm[i] * clamp01(layerInfluence[i]), 0.0)
  );
  const amount = clamp01(
    clamp01(strength) * influence * (blendMode !== 'MULTIPLY' ? alphaMacro : 1.0)
  );
  if (amount <= 0.0) {
    return base;
  }
  if (blendMode === 'LERP') {
    return [
      clamp01((1.0 - amount) * base[0] + amount * macro[0]),
      clamp01((1.0 - amount) * base[1] + amount * macro[1]),
      clamp01((1.0 - amount) * base[2] + amount * macro[2]),
    ];
  }
  // MULTIPLY and TINT both scale base by (1 - amount + amount * macro), with TINT multiplying amount by macro alpha
  return [
    clamp01(base[0] * (1.0 - amount + amount * macro[0])),
    clamp01(base[1] * (1.0 - amount + amount * macro[1])),
    clamp01(base[2] * (1.0 - amount + amount * macro[2])),
  ];
}

/**
 * Apply macro color to each layer before combining the final terrain weights.
 */
export function terrainMacroLayerColor(
  layerColors: readonly (readonly number[])[],
  macroSampleLinear: readonly number[],
  weights: readonly number[],
  blendMode: AdmTerrainMacroColorBlendMode | string,
  strength: number,
  layerInfluence: readonly number[]
): [number, number, number] {
  if (layerColors.length !== 4 || weights.length !== 4 || layerInfluence.length !== 4) {
    throw new Error('Terrain macro color requires four layers, weights and influences');
  }
  const normalized = normalizeWeights(weights);
  const result: [number, number, number] = [0, 0, 0];
  for (let i = 0; i < 4; i++) {
    const color = terrainMacroColor(layerColors[i], macroSampleLinear, [1, 0, 0, 0], blendMode,
      strength, [layerInfluence[i], 0, 0, 0]);
    for (let channel = 0; channel < 3; channel++) {
      result[channel] += normalized[i] * color[channel];
    }
  }
  return result;
}

/**
 * Decode a linear UNORM RG/RGB sample to a unit tangent-space normal with +Z reconstructed,
 * matching adm_blender/core/material_math.py::reconstruct_bc5_normal.
 */
export function reconstructBc5Normal(
  sample: readonly number[],
  strength = 1.0
): [number, number, number] {
  if (sample.length < 2) {
    throw new Error('BC5 normal reconstruction requires at least 2 channels');
  }
  const str = clamp01(Number(strength));
  let nx = clamp01(sample[0]) * 2.0 - 1.0;
  let ny = clamp01(sample[1]) * 2.0 - 1.0;
  const radius = Math.hypot(nx, ny);
  if (radius > 1.0) {
    nx /= radius;
    ny /= radius;
  }
  nx *= str;
  ny *= str;
  const nz = Math.sqrt(Math.max(0.0, 1.0 - nx * nx - ny * ny));
  return normalizeVec3([nx, ny, nz]);
}

/**
 * Combine base and detail tangent-space unit normals with Reoriented Normal Mapping (RNM),
 * matching adm_blender/core/material_math.py::reoriented_normal.
 */
export function reorientedNormal(
  baseNormal: readonly number[],
  detailNormal: readonly number[]
): [number, number, number] {
  const b = normalizeVec3(baseNormal);
  const d = normalizeVec3(detailNormal);
  const t: [number, number, number] = [b[0], b[1], b[2] + 1.0];
  if (Math.hypot(t[0], t[1], t[2]) <= 1e-8) {
    return b;
  }
  const u: [number, number, number] = [-d[0], -d[1], d[2]];
  const dot = t[0] * u[0] + t[1] * u[1] + t[2] * u[2];
  const result = [
    t[0] * dot - u[0] * t[2],
    t[1] * dot - u[1] * t[2],
    t[2] * dot - u[2] * t[2],
  ];
  return Math.hypot(...result) <= 1e-8 ? b : normalizeVec3(result);
}

/**
 * Apply ADM_terrain_macro_normal_v1 to each layer before normal blending,
 * matching adm_blender/core/material_math.py::terrain_macro_normal.
 */
export function terrainMacroNormal(
  layerNormals: readonly (readonly number[] | null)[],
  weights: Iterable<number>,
  macroSample: readonly number[] | null,
  strength = 1.0,
  layerInfluence: readonly number[] = [1.0, 1.0, 1.0, 1.0]
): [number, number, number] {
  const wNorm = normalizeWeights(weights);
  if (layerNormals.length !== 4 || wNorm.length !== 4 || layerInfluence.length !== 4) {
    throw new Error('Terrain macro normal requires four layer normals, weights and influences');
  }
  const result: [number, number, number] = [0, 0, 0];
  for (let i = 0; i < 4; i++) {
    const base = normalizeVec3(layerNormals[i] ?? [0, 0, 1]);
    const normal = macroSample === null ? base : reorientedNormal(
      base, reconstructBc5Normal(macroSample, clamp01(strength) * clamp01(layerInfluence[i])));
    for (let axis = 0; axis < 3; axis++) result[axis] += wNorm[i] * normal[axis];
  }
  return Math.hypot(...result) <= 1e-8 ? [0, 0, 1] : normalizeVec3(result);
}

function crossVec3(
  a: readonly [number, number, number],
  b: readonly [number, number, number]
): [number, number, number] {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function dotVec3(
  a: readonly [number, number, number],
  b: readonly [number, number, number]
): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

/**
 * Build the ADM_terrain_macro_normal_v1 macro tangent frame (Tm, Bm, Ng) in world space,
 * matching adm_blender/core/material_math.py::terrain_macro_normal_frame.
 */
export function terrainMacroNormalFrame(
  geometricNormal: readonly number[],
  positionDu: readonly number[],
  positionDv: readonly number[]
): [
  [number, number, number],
  [number, number, number],
  [number, number, number],
] {
  const n = normalizeVec3(geometricNormal, [0.0, 1.0, 0.0]);
  const project = (v: readonly number[]): [number, number, number] => {
    const dot = v[0] * n[0] + v[1] * n[1] + v[2] * n[2];
    return [v[0] - n[0] * dot, v[1] - n[1] * dot, v[2] - n[2] * dot];
  };
  let u = project(positionDu);
  const fallback = Math.hypot(...u) <= 1e-12;
  if (fallback) u = project(Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 0, 1]);
  const t = normalizeVec3(u);
  const v = project(positionDv);
  const sign = !fallback && Math.hypot(...v) > 1e-12 && dotVec3(crossVec3(t, v), n) < 0 ? -1 : 1;
  const cross = crossVec3(n, t);
  const b: [number, number, number] = [sign * cross[0], sign * cross[1], sign * cross[2]];
  return [t, b, n];
}

/**
 * Transform a mesh-tangent normal into the macro tangent frame,
 * matching adm_blender/core/material_math.py::normal_to_macro_frame.
 */
export function normalToMacroFrame(
  normalMeshTangent: readonly number[],
  meshFrame: readonly [
    readonly [number, number, number],
    readonly [number, number, number],
    readonly [number, number, number],
  ],
  macroFrame: readonly [
    readonly [number, number, number],
    readonly [number, number, number],
    readonly [number, number, number],
  ]
): [number, number, number] {
  const [nx, ny, nz] = normalizeVec3(normalMeshTangent);
  const [tMesh, bMesh, nGeom] = meshFrame;
  const world = normalizeVec3([
    tMesh[0] * nx + bMesh[0] * ny + nGeom[0] * nz,
    tMesh[1] * nx + bMesh[1] * ny + nGeom[1] * nz,
    tMesh[2] * nx + bMesh[2] * ny + nGeom[2] * nz,
  ]);
  const [tMacro, bMacro, nMacro] = macroFrame;
  return normalizeVec3([dotVec3(world, tMacro), dotVec3(world, bMacro), dotVec3(world, nMacro)]);
}

/**
 * Transform a macro-tangent normal back into the mesh tangent frame,
 * matching adm_blender/core/material_math.py::normal_from_macro_frame.
 */
export function normalFromMacroFrame(
  normalMacroTangent: readonly number[],
  macroFrame: readonly [
    readonly [number, number, number],
    readonly [number, number, number],
    readonly [number, number, number],
  ],
  meshFrame: readonly [
    readonly [number, number, number],
    readonly [number, number, number],
    readonly [number, number, number],
  ]
): [number, number, number] {
  return normalToMacroFrame(normalMacroTangent, macroFrame, meshFrame);
}

/**
 * Resolve a physicalMaterial record's surface type ID, falling back to `adm.physical.unknown.v1`,
 * matching adm_blender/core/physical_surfaces.py::resolve_physical_surface_type_id.
 */
export function resolvePhysicalSurfaceTypeId(
  record: Partial<AdmPhysicalMaterial> | null | undefined,
  options?: { allowCustom?: boolean }
): string {
  const allowCustom = options?.allowCustom ?? true;
  if (!record || typeof record !== 'object') {
    return PHYSICAL_SURFACE_REGISTRY.unknownType;
  }
  const typeId = record.type;
  if (typeof typeId !== 'string' || !typeId) {
    return PHYSICAL_SURFACE_REGISTRY.unknownType;
  }
  if (PHYSICAL_SURFACE_TYPES.has(typeId)) {
    return typeId;
  }
  if (allowCustom && typeId.startsWith('org.')) {
    return typeId;
  }
  return PHYSICAL_SURFACE_REGISTRY.unknownType;
}

/**
 * Resolve a triangle's physicalMaterial record from primitive or mesh-level physicalMaterials,
 * matching adm_blender/core/physical_surfaces.py::query_physical_material.
 */
export function queryPhysicalMaterial(
  doc: AdmModelDocument,
  meshIndex: number,
  primitiveIndex: number,
  options?: { trianglePhysicalIndex?: number | null }
): AdmPhysicalMaterial | null {
  const physList = Array.isArray(doc.physicalMaterials) ? doc.physicalMaterials : [];
  const meshes = Array.isArray(doc.meshes) ? doc.meshes : [];
  if (meshIndex < 0 || meshIndex >= meshes.length) return null;
  const mesh = meshes[meshIndex];
  const primitives = Array.isArray(mesh?.primitives) ? mesh.primitives : [];
  if (primitiveIndex < 0 || primitiveIndex >= primitives.length) return null;
  const prim = primitives[primitiveIndex];

  const triPhysIdx = options?.trianglePhysicalIndex;
  let physIndex: number | undefined =
    typeof triPhysIdx === 'number' ? triPhysIdx : undefined;
  if (physIndex === undefined) {
    const pExt = prim?.extensions?.ADM_physical_surfaces_v1;
    if (pExt && typeof pExt.physicalMaterial === 'number') {
      physIndex = pExt.physicalMaterial;
    }
  }
  if (physIndex === undefined) {
    const mExt = mesh?.extensions?.ADM_physical_surfaces_v1;
    if (mExt && typeof mExt.physicalMaterial === 'number') {
      physIndex = mExt.physicalMaterial;
    }
  }
  if (typeof physIndex !== 'number' || physIndex < 0 || physIndex >= physList.length) {
    return null;
  }
  const record = physList[physIndex];
  if (!record || typeof record !== 'object') return null;
  return {
    ...record,
    type: resolvePhysicalSurfaceTypeId(record),
  };
}

/**
 * Deterministic runtime dirt amount in [0, 1] for an instance identifier or seed,
 * matching adm_blender/core/shader_math.py::instance_dirt_amount.
 * Uses pure JS SHA-256 (first 4 big-endian bytes / 0xFFFFFFFF).
 */
export function instanceDirtAmount(
  seed: number | string,
  minimum = 0.0,
  maximum = 1.0
): number {
  const low = clamp01(Math.min(Number(minimum), Number(maximum)), 0.0, 1.0);
  const high = clamp01(Math.max(Number(minimum), Number(maximum)), 0.0, 1.0);
  const str = String(seed);
  const utf8 = new TextEncoder().encode(str);
  // Minimal synchronous SHA-256 for short seed strings
  const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]);
  const H = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const bitLen = utf8.length * 8;
  const padLen = ((utf8.length + 9 + 63) & ~63);
  const msg = new Uint8Array(padLen);
  msg.set(utf8);
  msg[utf8.length] = 0x80;
  const dv = new DataView(msg.buffer);
  dv.setUint32(padLen - 4, bitLen >>> 0, false);
  const W = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  for (let off = 0; off < padLen; off += 64) {
    for (let i = 0; i < 16; i++) W[i] = dv.getUint32(off + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(W[i - 15], 7) ^ rotr(W[i - 15], 18) ^ (W[i - 15] >>> 3);
      const s1 = rotr(W[i - 2], 17) ^ rotr(W[i - 2], 19) ^ (W[i - 2] >>> 10);
      W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + K[i] + W[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    H[0] = (H[0] + a) >>> 0;
    H[1] = (H[1] + b) >>> 0;
    H[2] = (H[2] + c) >>> 0;
    H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0;
    H[5] = (H[5] + f) >>> 0;
    H[6] = (H[6] + g) >>> 0;
    H[7] = (H[7] + h) >>> 0;
  }
  const unit = (H[0] >>> 0) / 0xffffffff;
  return clamp01(low + (high - low) * unit, 0.0, 1.0);
}

/**
 * Evaluate adm.pbr.metallic_roughness@2.1.0 COLOR_1.G dirt coverage * runtime dirt amount,
 * matching adm_blender/core/shader_math.py::dirt_mask_weight.
 */
export function dirtMaskWeight(color1G: number, dirtAmount = 1.0): number {
  const coverage = clamp01(color1G, 0.0, 1.0);
  const amount = clamp01(dirtAmount, 0.0, 1.0);
  return clamp01(coverage * amount, 0.0, 1.0);
}

function decodeTangentNormal(
  rgb: readonly [number, number, number] | number[],
  strength: number
): [number, number, number] {
  const tx = clamp01(Number(rgb[0] ?? 0.5), 0.0, 1.0) * 2.0 - 1.0;
  const ty = clamp01(Number(rgb[1] ?? 0.5), 0.0, 1.0) * 2.0 - 1.0;
  const tz = clamp01(Number(rgb[2] ?? 1.0), 0.0, 1.0) * 2.0 - 1.0;
  const x = tx * strength;
  const y = ty * strength;
  const z = 1.0 + (tz - 1.0) * strength;
  const length = Math.hypot(x, y, z);
  if (length <= 1e-12) return [0.0, 0.0, 1.0];
  return [x / length, y / length, z / length];
}

/**
 * Detect sharp tangent-space normal transitions from 4-neighbor RGB samples in [0, 1],
 * matching adm_blender/core/shader_math.py::normal_map_edge_signal and ADM_shader_vertex_masks_v2_1.md.
 */
export function normalMapEdgeSignal(
  centerRgb: readonly [number, number, number] | number[],
  neighborRgbs: Iterable<readonly [number, number, number] | number[]>,
  normalScale = 1.0,
  color0G = 1.0,
  normalMultiplier = 1.0
): number {
  const strength = Math.max(0.0, Number(normalScale)) * clamp01(color0G * normalMultiplier, 0.0, 4.0);
  if (strength <= 1e-12) return 0.0;
  const center = decodeTangentNormal(centerRgb, strength);
  let maxDelta = 0.0;
  for (const sample of neighborRgbs) {
    const other = decodeTangentNormal(sample, strength);
    const delta = Math.hypot(
      center[0] - other[0],
      center[1] - other[1],
      center[2] - other[2]
    );
    if (delta > maxDelta) maxDelta = delta;
  }
  return clamp01(maxDelta * 0.5, 0.0, 1.0);
}

/**
 * Evaluate adm.pbr.metallic_roughness@2.1.0 COLOR_1.B edge-only wear weight,
 * matching adm_blender/core/shader_math.py::edge_wear_mask_weight and ADM_shader_vertex_masks_v2_1.md.
 */
export function edgeWearMaskWeight(
  color1B: number,
  convexEdgeSignal: number,
  normalEdgeSignal = 0.0,
  wearAmount = 1.0,
  wearPattern = 1.0
): number {
  const coverage = clamp01(color1B, 0.0, 1.0);
  const edgeSignal = Math.max(
    clamp01(convexEdgeSignal, 0.0, 1.0),
    clamp01(normalEdgeSignal, 0.0, 1.0)
  );
  const amount = clamp01(wearAmount, 0.0, 1.0);
  const pattern = clamp01(wearPattern, 0.0, 1.0);
  return clamp01(coverage * edgeSignal * pattern * amount, 0.0, 1.0);
}

export function tintPaletteIndex(position: number, offset: number, paletteSize: number): number {
  if (!Number.isInteger(paletteSize) || paletteSize < 1) return 0;
  const idx = Math.floor(clamp01(position, 0.0, 1.0) * paletteSize + offset);
  return Math.min(paletteSize - 1, Math.max(0, idx));
}

export function vertexTint(
  baseRgba: [number, number, number, number],
  paletteRgbaSrgb: [number, number, number, number],
  mode: 'MULTIPLY' | 'REPLACE' = 'MULTIPLY'
): [number, number, number, number] {
  const pal: [number, number, number, number] = [
    srgbChannelToLinear(paletteRgbaSrgb[0]),
    srgbChannelToLinear(paletteRgbaSrgb[1]),
    srgbChannelToLinear(paletteRgbaSrgb[2]),
    paletteRgbaSrgb[3],
  ];
  if (mode === 'REPLACE') {
    return [pal[0], pal[1], pal[2], baseRgba[3]];
  }
  return [
    baseRgba[0] * pal[0],
    baseRgba[1] * pal[1],
    baseRgba[2] * pal[2],
    baseRgba[3] * pal[3],
  ];
}

export function vertexControlWetness(
  baseRgb: [number, number, number],
  baseRoughness: number,
  f0: number,
  color0Alpha: number,
  offset: number
): {
  color: [number, number, number];
  roughness: number;
  effectiveF0: number;
  wetness: number;
} {
  const wetness = clamp01(color0Alpha + offset, 0.0, 1.0);
  const colorScale = 1.0 - 0.15 * wetness;
  const color: [number, number, number] = [
    baseRgb[0] * colorScale,
    baseRgb[1] * colorScale,
    baseRgb[2] * colorScale,
  ];
  const wetRoughness = baseRoughness + (Math.min(baseRoughness, 0.1) - baseRoughness) * wetness;
  const waterF0 = Math.pow((1.333 - 1.0) / (1.333 + 1.0), 2);
  const coatF0 = waterF0 + Math.pow(1.0 - waterF0, 2) * f0;
  const effectiveF0 = f0 + (coatF0 - f0) * wetness;
  return { color, roughness: wetRoughness, effectiveF0, wetness };
}

/**
 * Evaluates a single channel selection + inversion from an RGBA linear texture sample
 * for adm.terrain.four_layer@1.0.0 / @2.0.0 and adm.surface.two_layer@1.0.0.
 * channel: 0=R, 1=G, 2=B, 3=A (rounded via Math.floor(channel + 0.5)).
 */
export function sampleLayerPropertyChannel(
  factor: number,
  rgbaSample: [number, number, number, number] | null | undefined,
  channelParam = 0,
  invertParam = false
): number {
  if (!rgbaSample) return factor;
  const idx = Math.max(0, Math.min(3, Math.floor(Number(channelParam) + 0.5)));
  const raw = clamp01(rgbaSample[idx] ?? 0, 0.0, 1.0);
  const val = invertParam ? 1.0 - raw : raw;
  return factor * val;
}

export function schlickFresnel(cosTheta: number, ior: number): number {
  const c = clamp01(Math.abs(cosTheta));
  const f0 = Math.pow((ior - 1.0) / (ior + 1.0), 2);
  return f0 + (1.0 - f0) * Math.pow(1.0 - c, 5);
}

export function evalGlass(
  cosTheta: number,
  ior: number,
  transparency: number,
  glassTint: number[],
  reflectionTint: number[]
): { color: [number, number, number]; alpha: number } {
  const f = schlickFresnel(cosTheta, ior);
  const color: [number, number, number] = [
    (glassTint[0] ?? 0.8) * (1 - f) + (reflectionTint[0] ?? 1) * f,
    (glassTint[1] ?? 0.9) * (1 - f) + (reflectionTint[1] ?? 1) * f,
    (glassTint[2] ?? 1.0) * (1 - f) + (reflectionTint[2] ?? 1) * f,
  ];
  const alpha = 1.0 - clamp01(transparency) * (1.0 - f);
  return { color, alpha };
}

export function evalBrick(
  brickRgb: number[],
  mortarRgb: number[],
  mortarMask: number,
  brickRoughness: number,
  mortarRoughness: number,
  dirtMask?: number
): { color: [number, number, number]; roughness: number } {
  const m = clamp01(mortarMask);
  let r = (brickRgb[0] ?? 0.7) * (1 - m) + (mortarRgb[0] ?? 0.55) * m;
  let g = (brickRgb[1] ?? 0.25) * (1 - m) + (mortarRgb[1] ?? 0.53) * m;
  let b = (brickRgb[2] ?? 0.18) * (1 - m) + (mortarRgb[2] ?? 0.5) * m;
  if (dirtMask !== undefined) {
    const k = 1.0 + (0.35 - 1.0) * clamp01(dirtMask);
    r *= k;
    g *= k;
    b *= k;
  }
  const roughness = brickRoughness * (1 - m) + mortarRoughness * m;
  return { color: [r, g, b], roughness };
}

/**
 * Generates an RGBA8 running-bond mortar mask texture (1 = mortar = 255 in R/G/B)
 * matching adm_blender/core/shader_math.py::mortar_mask_pixels.
 */
export function buildMortarMaskRgba(
  width: number,
  height: number,
  rows = 6,
  columns = 3,
  mortar = 0.12,
  offset = 0.5
): Uint8Array {
  const rgba = new Uint8Array(width * height * 4);
  const half = mortar * 0.5;
  const halfU = (half * columns) / rows;
  for (let y = 0; y < height; y++) {
    const v = ((y + 0.5) / height) * rows;
    const row = Math.floor(v);
    const fv = v - row;
    const horiz = fv < half || fv > 1.0 - half;
    for (let x = 0; x < width; x++) {
      const u = ((x + 0.5) / width) * columns;
      const uu = u + (row % 2) * offset;
      const fu = uu - Math.floor(uu);
      const vert = fu < halfU || fu > 1.0 - halfU;
      const val = horiz || vert ? 255 : 0;
      const idx = (y * width + x) * 4;
      rgba[idx] = val;
      rgba[idx + 1] = val;
      rgba[idx + 2] = val;
      rgba[idx + 3] = 255;
    }
  }
  return rgba;
}

export interface ShaderParamGroup {
  identifier: string;
  label: string;
  prefix: string;
  names: string[];
}

export const SHADER_GROUP_ITEM_LABELS: Record<string, string> = {
  strength: 'Strength',
  texture: 'Albedo',
  base_color: 'Color factor',
  color: 'Color factor',
  normal: 'Normal',
  metallic_texture: 'Metallic',
  metallic: 'Metallic factor',
  roughness_texture: 'Roughness',
  roughness: 'Roughness factor',
  ao_texture: 'AO map',
  ao_strength: 'AO strength',
  height_texture: 'Height map',
  height_scale: 'Height scale',
  height_bias: 'Height bias',
  parallax_scale: 'Parallax scale',
  emissive_texture: 'Emissive map',
  emissive: 'Emissive',
  value: 'Value',
};

/**
 * Partitions known official layers and COLOR_1 effects without changing custom schemas,
 * matching adm_blender/blender/ui.py::_shader_param_groups.
 */
export function shaderParamGroups(
  shaderKind: string | undefined,
  version: string | undefined,
  names: Iterable<string>
): { groups: ShaderParamGroup[]; remaining: string[] } {
  const remaining = Array.from(names);
  const groups: ShaderParamGroup[] = [];

  const addGroup = (identifier: string, label: string, prefix: string) => {
    const order = [
      'strength',
      'texture',
      'base_color',
      'color',
      'normal',
      'metallic_texture',
      'metallic',
      'metallic_channel',
      'metallic_invert',
      'roughness_texture',
      'roughness',
      'roughness_channel',
      'roughness_invert',
      'ao_texture',
      'ao_channel',
      'ao_invert',
      'ao_strength',
      'height_texture',
      'height_channel',
      'height_invert',
      'height_scale',
      'height_bias',
      'parallax_scale',
      'emissive_texture',
      'emissive',
      'value',
    ];
    const selected: string[] = [];
    for (const suffix of order) {
      const candidate = prefix + suffix;
      if (remaining.includes(candidate)) {
        selected.push(candidate);
      }
    }
    for (const name of remaining) {
      if (name.startsWith(prefix) && !selected.includes(name)) {
        selected.push(name);
      }
    }
    if (selected.length > 0) {
      groups.push({ identifier, label, prefix, names: selected });
      for (const s of selected) {
        const idx = remaining.indexOf(s);
        if (idx !== -1) remaining.splice(idx, 1);
      }
    }
  };

  if (
    shaderKind === 'TERRAIN_4' ||
    shaderKind === 'TWO_LAYER' ||
    (shaderKind === 'LAYERED' && isV2ShaderVersion(version))
  ) {
    const layerCount = shaderKind === 'TWO_LAYER' ? 2 : 4;
    for (let i = 0; i < layerCount; i++) {
      addGroup(`layer_${i}`, `Layer ${i}`, `layer${i}_`);
    }
  }

  if (shaderKind && shaderKind !== 'CUSTOM' && isV2ShaderVersion(version)) {
    const effects =
      shaderKind === 'CORE' && version === SHADER_PROFILE_V2_1
        ? CORE_V2_1_COLOR1_CONTRACT
        : COLOR1_CONTRACTS[shaderKind];
    if (effects) {
      for (let i = 0; i < 4; i++) {
        const channel = SHADER_MASK_CHANNELS[i];
        const effect = effects[i];
        addGroup(
          `color1_${channel.toLowerCase()}`,
          `COLOR_1 ${channel} - ${effect.label}`,
          `color1_${channel.toLowerCase()}_`
        );
      }
    }
  }

  return { groups, remaining };
}

