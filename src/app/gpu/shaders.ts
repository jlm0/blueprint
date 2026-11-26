export const QUAD_KIND_SNAPSHOT = 0;
export const QUAD_KIND_PLACEHOLDER = 1;
export const QUAD_KIND_RING = 2;
export const QUAD_KIND_COMPARE = 3;
export const QUAD_KIND_BEZEL = 4;

export const COMPARE_MODE_WIPE = 0;
export const COMPARE_MODE_CROSSFADE = 1;

const VIEW_STRUCT_WGSL = `
struct View {
  size: vec2f,
  origin: vec2f,
  zoom: f32,
  dpr: f32,
  atlasSize: f32,
  pad0: f32,
  placeholder: vec4f,
  bgColor: vec4f,
  gridMinorColor: vec4f,
  gridMajorColor: vec4f,
  gridParams: vec4f,
}
`;

/** Returns the WGSL shader for the fullscreen canvas background and world grid pass. */
export function buildGridShaderSource(): string {
  return `
${VIEW_STRUCT_WGSL}

@group(0) @binding(0) var<uniform> view: View;

@vertex
fn gridVs(@builtin(vertex_index) vertex: u32) -> @builtin(position) vec4f {
  let corner = vec2f(f32(vertex & 1u), f32(vertex >> 1u));
  return vec4f(corner.x * 2.0 - 1.0, 1.0 - corner.y * 2.0, 0.0, 1.0);
}

@fragment
fn gridFs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let cssPos = floor(pos.xy / view.dpr);
  let p = cssPos - view.gridParams.zw;
  let minor = max(1.0, view.gridParams.x);
  let major = max(minor, view.gridParams.y);
  let minorRem = p - floor(p / minor) * minor;
  let majorRem = p - floor(p / major) * major;

  var rgb = view.bgColor.rgb;
  if (majorRem.y < 1.0) {
    rgb = mix(rgb, view.gridMajorColor.rgb, view.gridMajorColor.a);
  }
  if (majorRem.x < 1.0) {
    rgb = mix(rgb, view.gridMajorColor.rgb, view.gridMajorColor.a);
  }
  if (minorRem.y < 1.0) {
    rgb = mix(rgb, view.gridMinorColor.rgb, view.gridMinorColor.a);
  }
  if (minorRem.x < 1.0) {
    rgb = mix(rgb, view.gridMinorColor.rgb, view.gridMinorColor.a);
  }
  return vec4f(rgb, 1.0);
}
`;
}

/** Returns the WGSL shader for instanced screen compositing, 4x4 box filtering, rounded SDF clips, rings, bezels, and split-wipe comparisons. */
export function buildCompositeShaderSource(): string {
  return `
${VIEW_STRUCT_WGSL}

@group(0) @binding(0) var<uniform> view: View;
@group(0) @binding(1) var atlas: texture_2d_array<f32>;
@group(0) @binding(2) var atlasSampler: sampler;

struct Instance {
  @location(0) rect: vec4f,
  @location(1) uv: vec4f,
  @location(2) info: vec4f,
  @location(3) uvB: vec4f,
  @location(4) params: vec4f,
}

struct Varyings {
  @builtin(position) position: vec4f,
  @location(0) texelA: vec2f,
  @location(1) @interpolate(flat) boundsA: vec4f,
  @location(2) texelB: vec2f,
  @location(3) @interpolate(flat) boundsB: vec4f,
  @location(4) @interpolate(flat) info: vec4f,
  @location(5) @interpolate(flat) color: vec4f,
  @location(6) localUv: vec2f,
  @location(7) @interpolate(flat) size: vec2f,
  @location(8) @interpolate(flat) params: vec4f,
}

@vertex
fn vs(@builtin(vertex_index) vertex: u32, instance: Instance) -> Varyings {
  let corner = vec2f(f32(vertex & 1u), f32(vertex >> 1u));
  let isRing = instance.info.y > 1.5 && instance.info.y < 2.5;
  let grow = select(0.0, instance.info.z / view.zoom, isRing);
  let start = instance.rect.xy - grow;
  let end = instance.rect.xy + instance.rect.zw + grow;
  let scale = view.zoom * view.dpr;
  let topLeft = round((start - view.origin) * scale) / view.dpr;
  let bottomRight = round((end - view.origin) * scale) / view.dpr;
  let point = mix(topLeft, bottomRight, corner);

  let worldPos = mix(instance.rect.xy, instance.rect.xy + instance.rect.zw, corner);

  var out: Varyings;
  out.position = vec4f(point.x / view.size.x * 2.0 - 1.0, 1.0 - point.y / view.size.y * 2.0, 0.0, 1.0);
  if (isRing) {
    out.texelA = mix(vec2f(-grow), instance.rect.zw + grow, corner);
    out.boundsA = vec4f(0.0, 0.0, instance.rect.zw);
    out.texelB = vec2f(0.0);
    out.boundsB = vec4f(0.0);
    out.color = instance.uv;
    out.localUv = corner;
    out.size = instance.rect.zw;
  } else if (instance.info.y > 3.5) {
    out.texelA = vec2f(0.0);
    out.boundsA = instance.uvB;
    out.texelB = vec2f(0.0);
    out.boundsB = vec4f(0.0);
    out.color = instance.uv;
    out.localUv = corner;
    out.size = instance.rect.zw;
  } else {
    out.texelA = mix(instance.uv.xy, instance.uv.zw, corner);
    out.boundsA = vec4f(instance.uv.xy + 0.5, instance.uv.zw - 0.5);
    out.texelB = mix(instance.uvB.xy, instance.uvB.zw, corner);
    out.boundsB = vec4f(instance.uvB.xy + 0.5, instance.uvB.zw - 0.5);
    out.color = view.placeholder;
    if (instance.info.y > 2.5) {
      let clipOrigin = vec2f(instance.rect.x, instance.rect.y - instance.info.z);
      let clipSize = vec2f(instance.rect.z, instance.rect.w + instance.info.z);
      out.localUv = (worldPos - clipOrigin) / max(clipSize, vec2f(1.0));
      out.size = clipSize;
    } else {
      let hasClip = instance.uvB.z > 0.0 && instance.uvB.w > 0.0;
      let clipOrigin = select(instance.rect.xy, instance.uvB.xy, hasClip);
      let clipSize = select(instance.rect.zw, instance.uvB.zw, hasClip);
      out.localUv = (worldPos - clipOrigin) / max(clipSize, vec2f(1.0));
      out.size = clipSize;
    }
  }
  out.info = instance.info;
  out.params = instance.params;
  return out;
}

fn sampleClampedAtlas(texel: vec2f, bounds: vec4f, layer: i32, dx: vec2f, dy: vec2f) -> vec4f {
  let footprint = vec2f(length(vec2f(dx.x, dy.x)), length(vec2f(dx.y, dy.y)));
  let taps = vec2u(clamp(ceil(footprint), vec2f(1.0), vec2f(4.0)));
  var color = vec4f(0.0);
  for (var j = 0u; j < taps.y; j = j + 1u) {
    for (var i = 0u; i < taps.x; i = i + 1u) {
      let offset = (vec2f(f32(i), f32(j)) + 0.5) / vec2f(taps) - 0.5;
      let samplePos = clamp(texel + offset * footprint, bounds.xy, bounds.zw);
      color = color + textureSampleLevel(atlas, atlasSampler, samplePos / view.atlasSize, layer, 0.0);
    }
  }
  return color / f32(taps.x * taps.y);
}

fn roundedSdf(localUv: vec2f, size: vec2f, radius: f32) -> f32 {
  let halfSize = size * 0.5;
  let clampedRadius = min(max(radius, 0.0), min(halfSize.x, halfSize.y));
  let p = abs(localUv * size - halfSize) - (halfSize - clampedRadius);
  return length(max(p, vec2f(0.0))) + min(max(p.x, p.y), 0.0) - clampedRadius;
}

fn roundedMask(localUv: vec2f, size: vec2f, radius: f32) -> f32 {
  if (radius <= 0.0) {
    return 1.0;
  }
  return clamp(0.5 - roundedSdf(localUv, size, radius) * view.zoom, 0.0, 1.0);
}

@fragment
fn fs(in: Varyings) -> @location(0) vec4f {
  let dxA = dpdx(in.texelA);
  let dyA = dpdy(in.texelA);
  let dxB = dpdx(in.texelB);
  let dyB = dpdy(in.texelB);

  let kind = in.info.y;
  if (kind > 1.5 && kind < 2.5) {
    let outside = max(in.boundsA.xy - in.texelA, in.texelA - in.boundsA.zw);
    return select(vec4f(0.0), in.color, max(outside.x, outside.y) > 0.0);
  }
  if (kind > 3.5) {
    let dist = roundedSdf(in.localUv, in.size, in.params.z);
    let alpha = clamp(0.5 - dist * view.zoom, 0.0, 1.0);
    if (alpha <= 0.001) {
      discard;
    }
    let borderWidth = in.params.w;
    var rgb = in.color.rgb;
    if (borderWidth > 0.0 && in.boundsA.a > 0.0) {
      let borderCov = clamp((dist + borderWidth) * view.zoom + 0.5, 0.0, 1.0) * in.boundsA.a;
      rgb = mix(rgb, in.boundsA.rgb, borderCov);
    }
    let outA = in.color.a * alpha;
    return vec4f(rgb * outA, outA);
  }

  let mask = roundedMask(in.localUv, in.size, in.params.z);
  if (mask <= 0.001) {
    discard;
  }

  if (kind > 0.5 && kind < 1.5) {
    return in.color * mask;
  }

  let layerA = i32(in.info.x);
  let colorA = sampleClampedAtlas(in.texelA, in.boundsA, layerA, dxA, dyA);

  if (kind > 2.5) {
    let layerB = i32(in.info.w);
    let colorB = sampleClampedAtlas(in.texelB, in.boundsB, layerB, dxB, dyB);
    let ratio = clamp(in.params.x, 0.0, 1.0);
    if (in.params.y < 0.5) {
      let wipePx = ratio * in.size.x;
      let distToLine = abs(in.localUv.x * in.size.x - wipePx) * view.zoom;
      if (distToLine <= max(1.0, in.params.w * 0.5)) {
        return vec4f(0.145, 0.388, 0.922, 1.0) * mask;
      }
      let chosen = select(colorA, colorB, in.localUv.x <= ratio);
      return chosen * mask;
    }
    return mix(colorB, colorA, ratio) * mask;
  }

  return colorA * mask;
}
`;
}
