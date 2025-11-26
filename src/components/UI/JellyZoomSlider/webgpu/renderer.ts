import tgpu from 'typegpu';
import * as d from 'typegpu/data';
import * as std from 'typegpu/std';
import * as sdf from '@typegpu/sdf';
import { fullScreenTriangle } from 'typegpu/common';
import { randf } from '@typegpu/noise';
import { Slider } from './slider';
import { CameraController } from './camera';
import { TAAResolver } from './taa';
import {
  DirectionalLight,
  HitInfo,
  LineInfo,
  ObjectType,
  Ray,
  rayMarchLayout,
  sampleLayout,
  SdfBbox,
} from './dataTypes';
import {
  beerLambert,
  createBackgroundTexture,
  createTextures,
  fresnelSchlick,
  intersectBox,
} from './utils';
import {
  AMBIENT_COLOR,
  AMBIENT_INTENSITY,
  AO_BIAS,
  AO_INTENSITY,
  AO_RADIUS,
  AO_STEPS,
  GROUND_ALBEDO,
  JELLY_IOR,
  JELLY_SCATTER_STRENGTH,
  LINE_HALF_THICK,
  LINE_RADIUS,
  MAX_DIST,
  MAX_STEPS,
  MOUSE_SMOOTHING,
  SPECULAR_INTENSITY,
  SPECULAR_POWER,
  SURF_DIST,
} from './constants';
import type { TgpuRoot, TgpuUniform, TgpuRenderPipeline } from 'typegpu';

const NUM_POINTS = 17;

export interface JellyRendererOptions {
  canvas: HTMLCanvasElement;
  jellyColor?: [number, number, number];
  onValueChange?: (value: number) => void;
}

export class JellyRenderer {
  private root!: TgpuRoot;
  private context!: GPUCanvasContext;
  private slider!: Slider;
  private camera!: CameraController;
  private taaResolver!: TAAResolver;
  private animationId = 0;
  private lastTimeStamp = 0;
  private frameCount = 0;
  private isDestroyed = false;

  private canvas: HTMLCanvasElement;
  private jellyColor: [number, number, number];
  private onValueChange?: (value: number) => void;

  private mouseX = 1.0;
  private targetMouseX = 1.0;
  private isMouseDown = false;

  private qualityScale = 0.5;
  private width = 0;
  private height = 0;

  // GPU resources - using any for complex TypeGPU types
  private textures!: ReturnType<typeof createTextures>;
  private backgroundTexture!: ReturnType<typeof createBackgroundTexture>;
  private lightUniform!: TgpuUniform<typeof DirectionalLight>;
  private jellyColorUniform!: TgpuUniform<d.Vec4f>;
  private randomUniform!: TgpuUniform<d.Vec2f>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private filteringSampler!: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private rayMarchPipeline!: TgpuRenderPipeline<any>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private renderPipeline!: TgpuRenderPipeline<any>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private bindGroups!: { rayMarch: any; render: any[] };

  constructor(options: JellyRendererOptions) {
    this.canvas = options.canvas;
    this.jellyColor = options.jellyColor || [1.0, 0.45, 0.075];
    this.onValueChange = options.onValueChange;

    this.setupEventListeners();
  }

  async init(): Promise<void> {
    console.log('[JellyRenderer] Starting init...');
    const presentationFormat = navigator.gpu.getPreferredCanvasFormat();
    console.log('[JellyRenderer] Presentation format:', presentationFormat);

    console.log('[JellyRenderer] Initializing TypeGPU...');
    this.root = await tgpu.init();
    console.log('[JellyRenderer] TypeGPU initialized');

    this.context = this.canvas.getContext('webgpu') as GPUCanvasContext;
    console.log('[JellyRenderer] Got WebGPU context');

    this.context.configure({
      device: this.root.device,
      format: presentationFormat,
      alphaMode: 'premultiplied',
    });
    console.log('[JellyRenderer] Context configured');

    this.width = this.canvas.width * this.qualityScale;
    this.height = this.canvas.height * this.qualityScale;
    console.log('[JellyRenderer] Dimensions:', this.width, 'x', this.height);

    // Create slider
    console.log('[JellyRenderer] Creating slider...');
    this.slider = new Slider(
      this.root,
      d.vec2f(-1, 0),
      d.vec2f(0.9, 0),
      NUM_POINTS,
      -0.03,
    );
    console.log('[JellyRenderer] Slider created');

    // Create camera - zoomed in to focus on jelly only
    console.log('[JellyRenderer] Creating camera...');
    this.camera = new CameraController(
      this.root,
      d.vec3f(0.0, 1.2, 0.85),  // Closer and lower for jelly focus
      d.vec3f(0, 0.1, 0),        // Look slightly up at jelly
      d.vec3f(0, 1, 0),
      Math.PI / 5,               // Narrower FOV for tighter framing
      this.width,
      this.height,
    );
    console.log('[JellyRenderer] Camera created');

    // Create uniforms
    console.log('[JellyRenderer] Creating uniforms...');
    this.lightUniform = this.root.createUniform(DirectionalLight, {
      direction: std.normalize(d.vec3f(0.19, -0.24, 0.75)),
      color: d.vec3f(1, 1, 1),
    });

    this.jellyColorUniform = this.root.createUniform(
      d.vec4f,
      d.vec4f(...this.jellyColor, 1.0),
    );

    this.randomUniform = this.root.createUniform(d.vec2f);
    console.log('[JellyRenderer] Uniforms created');

    this.filteringSampler = this.root['~unstable'].createSampler({
      magFilter: 'linear',
      minFilter: 'linear',
    });
    console.log('[JellyRenderer] Sampler created');

    // Create textures
    console.log('[JellyRenderer] Creating textures...');
    this.textures = createTextures(this.root, this.width, this.height);
    this.backgroundTexture = createBackgroundTexture(this.root, this.width, this.height);
    console.log('[JellyRenderer] Textures created');

    // Create TAA resolver
    console.log('[JellyRenderer] Creating TAA resolver...');
    this.taaResolver = new TAAResolver(this.root, this.width, this.height);
    console.log('[JellyRenderer] TAA resolver created');

    // Create render pipelines
    console.log('[JellyRenderer] Creating pipelines...');
    this.createPipelines(presentationFormat);
    console.log('[JellyRenderer] Pipelines created');

    // Create bind groups
    console.log('[JellyRenderer] Creating bind groups...');
    this.bindGroups = this.createBindGroups();
    console.log('[JellyRenderer] Init complete!');
  }

  private createPipelines(presentationFormat: GPUTextureFormat): void {
    const bezierTexture = this.slider.bezierTexture.createView();
    const bezierBbox = this.slider.bbox;
    const cameraUniform = this.camera.cameraUniform;
    const lightUniform = this.lightUniform;
    const jellyColorUniform = this.jellyColorUniform;
    const randomUniform = this.randomUniform;
    const filteringSampler = this.filteringSampler;
    const slider = this.slider;

    // Helper functions for GPU
    const getRay = (ndc: d.v2f) => {
      'use gpu';
      const clipPos = d.vec4f(ndc.x, ndc.y, -1.0, 1.0);
      const invView = cameraUniform.$.viewInv;
      const invProj = cameraUniform.$.projInv;
      const viewPos = invProj.mul(clipPos);
      const viewPosNormalized = d.vec4f(viewPos.xyz.div(viewPos.w), 1.0);
      const worldPos = invView.mul(viewPosNormalized);
      const rayOrigin = invView.columns[3].xyz;
      const rayDir = std.normalize(worldPos.xyz.sub(rayOrigin));
      return Ray({ origin: rayOrigin, direction: rayDir });
    };

    const getSliderBbox = () => {
      'use gpu';
      return SdfBbox({
        left: d.f32(bezierBbox[3]),
        right: d.f32(bezierBbox[1]),
        bottom: d.f32(bezierBbox[2]),
        top: d.f32(bezierBbox[0]),
      });
    };

    const sdInflatedPolyline2D = (p: d.v2f) => {
      'use gpu';
      const bbox = getSliderBbox();
      const uv = d.vec2f(
        (p.x - bbox.left) / (bbox.right - bbox.left),
        (bbox.top - p.y) / (bbox.top - bbox.bottom),
      );
      const clampedUV = std.saturate(uv);
      const sampledColor = std.textureSampleLevel(
        bezierTexture.$,
        filteringSampler.$,
        clampedUV,
        0,
      );
      return LineInfo({
        t: sampledColor.y,
        distance: sampledColor.x,
        normal: sampledColor.zw,
      });
    };

    const cap3D = (position: d.v3f) => {
      'use gpu';
      const endCap = slider.endCapUniform.$;
      const secondLastPoint = d.vec2f(endCap.x, endCap.y);
      const lastPoint = d.vec2f(endCap.z, endCap.w);
      const angle = std.atan2(
        lastPoint.y - secondLastPoint.y,
        lastPoint.x - secondLastPoint.x,
      );
      const rot = d.mat2x2f(
        std.cos(angle), -std.sin(angle),
        std.sin(angle), std.cos(angle),
      );
      let pieP = position.sub(d.vec3f(secondLastPoint, 0));
      pieP = d.vec3f(rot.mul(pieP.xy), pieP.z);
      const hmm = sdf.sdPie(pieP.zx, d.vec2f(1, 0), LINE_HALF_THICK);
      return sdf.opExtrudeY(pieP, hmm, 0.001) - LINE_RADIUS;
    };

    const sliderSdf3D = (position: d.v3f) => {
      'use gpu';
      const poly2D = sdInflatedPolyline2D(position.xy);
      let finalDist = d.f32(0.0);
      if (poly2D.t > 0.94) {
        finalDist = cap3D(position);
      } else {
        finalDist = sdf.opExtrudeZ(position, poly2D.distance, LINE_HALF_THICK) - LINE_RADIUS;
      }
      return LineInfo({ t: poly2D.t, distance: finalDist, normal: poly2D.normal });
    };

    const GroundParams = { groundThickness: 0.03, groundRoundness: 0.02 };

    const rectangleCutoutDist = (position: d.v2f) => {
      'use gpu';
      return sdf.sdRoundedBox2d(
        position,
        d.vec2f(1 + GroundParams.groundRoundness, 0.2 + GroundParams.groundRoundness),
        0.2 + GroundParams.groundRoundness,
      );
    };

    const getMainSceneDist = (position: d.v3f) => {
      'use gpu';
      return sdf.opUnion(
        sdf.sdPlane(position, d.vec3f(0, 1, 0), 0.06),
        sdf.opExtrudeY(position, -rectangleCutoutDist(position.xz), GroundParams.groundThickness - GroundParams.groundRoundness) - GroundParams.groundRoundness,
      );
    };

    const sliderApproxDist = (position: d.v3f) => {
      'use gpu';
      const bbox = getSliderBbox();
      const p = position.xy;
      if (p.x < bbox.left || p.x > bbox.right || p.y < bbox.bottom || p.y > bbox.top) {
        return 1e9;
      }
      const poly2D = sdInflatedPolyline2D(p);
      return sdf.opExtrudeZ(position, poly2D.distance, LINE_HALF_THICK) - LINE_RADIUS;
    };

    const getSceneDist = (position: d.v3f) => {
      'use gpu';
      const mainScene = getMainSceneDist(position);
      const poly3D = sliderSdf3D(position);
      const hitInfo = HitInfo();
      if (poly3D.distance < mainScene) {
        hitInfo.distance = poly3D.distance;
        hitInfo.objectType = ObjectType.SLIDER;
        hitInfo.t = poly3D.t;
      } else {
        hitInfo.distance = mainScene;
        hitInfo.objectType = ObjectType.BACKGROUND;
      }
      return hitInfo;
    };

    const getSceneDistForAO = (position: d.v3f) => {
      'use gpu';
      return std.min(getMainSceneDist(position), sliderApproxDist(position));
    };

    const sdfSlot = tgpu.slot<(pos: d.v3f) => number>();

    const getNormalFromSdf = tgpu.fn([d.vec3f, d.f32], d.vec3f)((position, epsilon) => {
      'use gpu';
      const k = d.vec3f(1, -1, 0);
      const offset1 = k.xyy.mul(epsilon);
      const offset2 = k.yyx.mul(epsilon);
      const offset3 = k.yxy.mul(epsilon);
      const offset4 = k.xxx.mul(epsilon);
      const sample1 = offset1.mul(sdfSlot.$(position.add(offset1)));
      const sample2 = offset2.mul(sdfSlot.$(position.add(offset2)));
      const sample3 = offset3.mul(sdfSlot.$(position.add(offset3)));
      const sample4 = offset4.mul(sdfSlot.$(position.add(offset4)));
      return std.normalize(sample1.add(sample2).add(sample3).add(sample4));
    });

    const getNormalCapSdf = getNormalFromSdf.with(sdfSlot, cap3D);
    const getNormalMainSdf = getNormalFromSdf.with(sdfSlot, getMainSceneDist);
    const getNormalCap = (pos: d.v3f) => { 'use gpu'; return getNormalCapSdf(pos, 0.01); };
    const getNormalMain = (position: d.v3f) => {
      'use gpu';
      if (std.abs(position.z) > 0.22 || std.abs(position.x) > 1.02) return d.vec3f(0, 1, 0);
      return getNormalMainSdf(position, 0.0001);
    };

    const getSliderNormal = (position: d.v3f, hitInfo: d.Infer<typeof HitInfo>) => {
      'use gpu';
      const poly2D = sdInflatedPolyline2D(position.xy);
      const gradient2D = poly2D.normal;
      const threshold = LINE_HALF_THICK * 0.85;
      const absZ = std.abs(position.z);
      const zDistance = std.max(0, (absZ - threshold) * LINE_HALF_THICK / (LINE_HALF_THICK - threshold));
      const edgeDistance = LINE_RADIUS - poly2D.distance;
      const edgeContrib = 0.9;
      const zContrib = 1.0 - edgeContrib;
      const zDirection = std.sign(position.z);
      const zAxisVector = d.vec3f(0, 0, zDirection);
      const edgeBlendDistance = edgeContrib * LINE_RADIUS + zContrib * LINE_HALF_THICK;
      const blendFactor = std.smoothstep(edgeBlendDistance, 0.0, zDistance * zContrib + edgeDistance * edgeContrib);
      const normal2D = d.vec3f(gradient2D.xy, 0);
      const blendedNormal = std.mix(zAxisVector, normal2D, blendFactor * 0.5 + 0.5);
      let normal = std.normalize(blendedNormal);
      if (hitInfo.t > 0.94) {
        const ratio = (hitInfo.t - 0.94) / 0.02;
        normal = std.normalize(std.mix(normal, getNormalCap(position), ratio));
      }
      return normal;
    };

    const getNormal = (position: d.v3f, hitInfo: d.Infer<typeof HitInfo>) => {
      'use gpu';
      if (hitInfo.objectType === ObjectType.SLIDER && hitInfo.t < 0.96) return getSliderNormal(position, hitInfo);
      return std.select(getNormalCap(position), getNormalMain(position), hitInfo.objectType === ObjectType.BACKGROUND);
    };

    const sqLength = (a: d.v3f) => { 'use gpu'; return std.dot(a, a); };

    const getFakeShadow = (position: d.v3f, lightDir: d.v3f): d.v3f => {
      'use gpu';
      const jColor = jellyColorUniform.$;
      const endCapX = slider.endCapUniform.$.x;
      if (position.y < -GroundParams.groundThickness) {
        const fadeSharpness = 30;
        const inset = 0.02;
        const cutout = rectangleCutoutDist(position.xz) + inset;
        const edgeDarkening = std.saturate(1 - cutout * fadeSharpness);
        const lightGradient = std.saturate(-position.z * 4 * lightDir.z + 1);
        return d.vec3f(1).mul(edgeDarkening).mul(lightGradient * 0.5);
      } else {
        const finalUV = d.vec2f(
          (position.x - position.z * lightDir.x * std.sign(lightDir.z)) * 0.5 + 0.5,
          1 - (-position.z / lightDir.z * 0.5) - 0.2,
        );
        const data = std.textureSampleLevel(bezierTexture.$, filteringSampler.$, finalUV, 0);
        const jellySaturation = std.mix(0, data.y, std.saturate(position.x * 1.5 + 1.1));
        const shadowColor = std.mix(d.vec3f(0, 0, 0), jColor.xyz, jellySaturation);
        const contrast = 20 * std.saturate(finalUV.y) * (0.8 + endCapX * 0.2);
        const shadowOffset = -0.3;
        const featherSharpness = 10;
        const uvEdgeFeather = std.saturate(finalUV.x * featherSharpness) *
          std.saturate((1 - finalUV.x) * featherSharpness) *
          std.saturate((1 - finalUV.y) * featherSharpness) *
          std.saturate(finalUV.y);
        const influence = std.saturate((1 - lightDir.y) * 2) * uvEdgeFeather;
        return std.mix(d.vec3f(1), std.mix(shadowColor, d.vec3f(1), std.saturate(data.x * contrast + shadowOffset)), influence);
      }
    };

    const calculateAO = (position: d.v3f, normal: d.v3f) => {
      'use gpu';
      let totalOcclusion = d.f32(0.0);
      let sampleWeight = d.f32(1.0);
      const stepDistance = AO_RADIUS / AO_STEPS;
      for (let i = 1; i <= AO_STEPS; i++) {
        const sampleHeight = stepDistance * d.f32(i);
        const samplePosition = position.add(normal.mul(sampleHeight));
        const distanceToSurface = getSceneDistForAO(samplePosition) - AO_BIAS;
        totalOcclusion += std.max(0.0, sampleHeight - distanceToSurface) * sampleWeight;
        sampleWeight *= 0.5;
        if (totalOcclusion > AO_RADIUS / AO_INTENSITY) break;
      }
      return std.saturate(1.0 - (AO_INTENSITY * totalOcclusion) / AO_RADIUS);
    };

    const calculateLighting = (hitPosition: d.v3f, normal: d.v3f, rayOrigin: d.v3f) => {
      'use gpu';
      const lDir = std.neg(lightUniform.$.direction);
      const fakeShadow = getFakeShadow(hitPosition, lDir);
      const diffuse = std.max(std.dot(normal, lDir), 0.0);
      const viewDir = std.normalize(rayOrigin.sub(hitPosition));
      const reflectDir = std.reflect(std.neg(lDir), normal);
      const specularFactor = std.max(std.dot(viewDir, reflectDir), 0) ** SPECULAR_POWER;
      const lColor = lightUniform.$.color;
      const specular = lColor.mul(specularFactor * SPECULAR_INTENSITY);
      const baseColor = d.vec3f(0.9);
      const directionalLight = baseColor.mul(lColor).mul(diffuse).mul(fakeShadow);
      const ambientLight = baseColor.mul(AMBIENT_COLOR).mul(AMBIENT_INTENSITY);
      return std.saturate(directionalLight.add(ambientLight).add(specular.mul(fakeShadow)));
    };

    const applyAO = (litColor: d.v3f, hitPosition: d.v3f, normal: d.v3f) => {
      'use gpu';
      return d.vec4f(litColor.mul(calculateAO(hitPosition, normal)), 1.0);
    };

    const rayMarchNoJelly = (rayOrigin: d.v3f, rayDirection: d.v3f) => {
      'use gpu';
      let distanceFromOrigin = d.f32();
      let hit = d.f32();
      for (let i = 0; i < 6; i++) {
        hit = getMainSceneDist(rayOrigin.add(rayDirection.mul(distanceFromOrigin)));
        distanceFromOrigin += hit;
        if (distanceFromOrigin > MAX_DIST || hit < SURF_DIST * 10) break;
      }
      if (distanceFromOrigin < MAX_DIST) {
        const hitPosition = rayOrigin.add(rayDirection.mul(distanceFromOrigin));
        const posOffset = hitPosition.add(d.vec3f(0, 1, 0).mul(0.87 * (1 + randf.sample() / 2)));
        const newNormal = getNormalMain(posOffset);
        const litColor = calculateLighting(posOffset, newNormal, rayOrigin);
        return applyAO(GROUND_ALBEDO.mul(litColor), posOffset, newNormal).xyz;
      }
      return d.vec3f();
    };

    const renderBackground = (rayOrigin: d.v3f, rayDirection: d.v3f, backgroundHitDist: number, offset: number) => {
      'use gpu';
      const hitPosition = rayOrigin.add(rayDirection.mul(backgroundHitDist));
      let highlights = d.f32();
      const highlightWidth = d.f32(1);
      const highlightHeight = 0.2;
      let offsetX = d.f32();
      let offsetZ = d.f32(0.05);
      const lDir = lightUniform.$.direction;
      offsetX -= lDir.x * 0.2;
      offsetZ += lDir.z * 0.2;
      const endCapX = slider.endCapUniform.$.x;
      const sliderStretch = (endCapX + 1) * 0.5;
      if (std.abs(hitPosition.x + offsetX) < highlightWidth && std.abs(hitPosition.z + offsetZ) < highlightHeight) {
        const uvX_orig = (hitPosition.x + offsetX + highlightWidth * 2) / highlightWidth * 0.5;
        const uvZ_orig = (hitPosition.z + offsetZ + highlightHeight * 2) / highlightHeight * 0.5;
        const centeredUV = d.vec2f(uvX_orig - 0.5, uvZ_orig - 0.5);
        const finalUV = d.vec2f(centeredUV.x, 1 - ((std.abs(centeredUV.y - 0.5) * 2) ** 2) * 0.3);
        const density = std.max(0, (std.textureSampleLevel(bezierTexture.$, filteringSampler.$, finalUV, 0).x - 0.25) * 8);
        const fadeX = std.smoothstep(0, -0.2, hitPosition.x - endCapX);
        const fadeZ = 1 - (std.abs(centeredUV.y - 0.5) * 2) ** 3;
        const fadeStretch = std.saturate(1 - sliderStretch);
        highlights = density ** 3 * std.saturate(fadeX) * std.saturate(fadeZ) * fadeStretch * 3 * (1 + lDir.z) / 1.5;
      }
      const originYBound = std.saturate(rayOrigin.y + 0.01);
      const posOffset = hitPosition.add(d.vec3f(0, 1, 0).mul(offset * (originYBound / (1.0 + originYBound)) * (1 + randf.sample() / 2)));
      const newNormal = getNormalMain(posOffset);
      const jColor = jellyColorUniform.$;
      const sqDist = sqLength(hitPosition.sub(d.vec3f(endCapX, 0, 0)));
      const bounceLight = jColor.xyz.mul(1 / (sqDist * 15 + 1) * 0.4);
      const sideBounceLight = jColor.xyz.mul(1 / (sqDist * 40 + 1) * 0.3).mul(std.abs(newNormal.z));
      const litColor = calculateLighting(posOffset, newNormal, rayOrigin);
      const backgroundColor = applyAO(GROUND_ALBEDO.mul(litColor), posOffset, newNormal).add(d.vec4f(bounceLight, 0)).add(d.vec4f(sideBounceLight, 0));
      return d.vec4f(backgroundColor.xyz.mul(1.0 + highlights), 1.0);
    };

    const rayMarch = (rayOrigin: d.v3f, rayDirection: d.v3f) => {
      'use gpu';
      let totalSteps = d.u32();
      let backgroundDist = d.f32();
      for (let i = 0; i < MAX_STEPS; i++) {
        const hit = getMainSceneDist(rayOrigin.add(rayDirection.mul(backgroundDist)));
        backgroundDist += hit;
        if (hit < SURF_DIST) break;
      }
      const background = renderBackground(rayOrigin, rayDirection, backgroundDist, d.f32());
      const bbox = getSliderBbox();
      const zDepth = d.f32(0.25);
      const intersection = intersectBox(rayOrigin, rayDirection, d.vec3f(bbox.left, bbox.bottom, -zDepth), d.vec3f(bbox.right, bbox.top, zDepth));
      if (!intersection.hit) return background;
      let distanceFromOrigin = std.max(d.f32(0.0), intersection.tMin);
      for (let i = 0; i < MAX_STEPS; i++) {
        if (totalSteps >= MAX_STEPS) break;
        const currentPosition = rayOrigin.add(rayDirection.mul(distanceFromOrigin));
        const hitInfo = getSceneDist(currentPosition);
        distanceFromOrigin += hitInfo.distance;
        totalSteps++;
        if (hitInfo.distance < SURF_DIST) {
          const hitPosition = rayOrigin.add(rayDirection.mul(distanceFromOrigin));
          if (!(hitInfo.objectType === ObjectType.SLIDER)) break;
          const N = getNormal(hitPosition, hitInfo);
          const I = rayDirection;
          const cosi = std.min(1.0, std.max(0.0, std.dot(std.neg(I), N)));
          const F = fresnelSchlick(cosi, d.f32(1.0), d.f32(JELLY_IOR));
          const reflection = std.saturate(d.vec3f(hitPosition.y + 0.2));
          const eta = 1.0 / JELLY_IOR;
          const k = 1.0 - eta * eta * (1.0 - cosi * cosi);
          let refractedColor = d.vec3f();
          if (k > 0.0) {
            const refrDir = std.normalize(std.add(I.mul(eta), N.mul(eta * cosi - std.sqrt(k))));
            const exitPos = hitPosition.add(refrDir.mul(SURF_DIST * 4.0));
            const env = rayMarchNoJelly(exitPos, refrDir);
            const progress = hitInfo.t;
            const jColor = jellyColorUniform.$;
            const scatterTint = jColor.xyz.mul(1.5);
            const density = d.f32(20.0);
            const absorb = d.vec3f(1.0).sub(jColor.xyz).mul(density);
            const T = beerLambert(absorb.mul(progress ** 2), 0.08);
            const lDir = std.neg(lightUniform.$.direction);
            const forward = std.max(0.0, std.dot(lDir, refrDir));
            const scatter = scatterTint.mul(JELLY_SCATTER_STRENGTH * forward * progress ** 3);
            refractedColor = env.mul(T).add(scatter);
          }
          const jelly = std.add(reflection.mul(F), refractedColor.mul(1 - F));
          return d.vec4f(jelly, 1.0);
        }
        if (distanceFromOrigin > backgroundDist) break;
      }
      return background;
    };

    const raymarchFn = tgpu['~unstable'].fragmentFn({
      in: { uv: d.vec2f },
      out: d.vec4f,
    })(({ uv }) => {
      randf.seed2(randomUniform.$.mul(uv));
      const ndc = d.vec2f(uv.x * 2 - 1, -(uv.y * 2 - 1));
      const ray = getRay(ndc);
      const color = rayMarch(ray.origin, ray.direction);
      return d.vec4f(std.tanh(color.xyz.mul(1.3)), 1);
    });

    const fragmentMain = tgpu['~unstable'].fragmentFn({
      in: { uv: d.vec2f },
      out: d.vec4f,
    })((input) => {
      return std.textureSample(sampleLayout.$.currentTexture, filteringSampler.$, input.uv);
    });

    this.rayMarchPipeline = this.root['~unstable']
      .withVertex(fullScreenTriangle, {})
      .withFragment(raymarchFn, { format: 'rgba8unorm' })
      .createPipeline();

    this.renderPipeline = this.root['~unstable']
      .withVertex(fullScreenTriangle, {})
      .withFragment(fragmentMain, { format: presentationFormat })
      .createPipeline();
  }

  private createBindGroups() {
    return {
      rayMarch: this.root.createBindGroup(rayMarchLayout, {
        backgroundTexture: this.backgroundTexture.sampled,
      }),
      render: [0, 1].map((frame) =>
        this.root.createBindGroup(sampleLayout, {
          currentTexture: this.taaResolver.getResolvedTexture(frame),
        })
      ),
    };
  }

  private setupEventListeners(): void {
    this.canvas.addEventListener('mouseup', () => { this.isMouseDown = false; });
    this.canvas.addEventListener('mouseleave', () => { this.isMouseDown = false; });
    this.canvas.addEventListener('mousedown', (e) => this.handlePointerDown(e.clientX));
    this.canvas.addEventListener('mousemove', (e) => {
      if (this.isMouseDown) this.handlePointerMove(e.clientX);
    });
    this.canvas.addEventListener('touchstart', (e) => {
      e.preventDefault();
      this.handlePointerDown(e.touches[0].clientX);
    });
    this.canvas.addEventListener('touchmove', (e) => {
      e.preventDefault();
      if (this.isMouseDown) this.handlePointerMove(e.touches[0].clientX);
    });
    this.canvas.addEventListener('touchend', (e) => {
      e.preventDefault();
      this.isMouseDown = false;
    });
  }

  private handlePointerDown(clientX: number): void {
    this.isMouseDown = true;
    this.updateTargetMouseX(clientX);
  }

  private handlePointerMove(clientX: number): void {
    this.updateTargetMouseX(clientX);
  }

  private updateTargetMouseX(clientX: number): void {
    const rect = this.canvas.getBoundingClientRect();
    const normalizedX = (clientX - rect.left) / rect.width;
    const clampedX = Math.max(0.45, Math.min(0.9, normalizedX));
    this.targetMouseX = ((clampedX - 0.4) / (0.9 - 0.4)) * (1.0 - (-0.7)) + (-0.5);
  }

  setValue(value: number): void {
    // value is 0-1, convert to slider position
    this.targetMouseX = -1 + value * 1.9;
    this.mouseX = this.targetMouseX;
  }

  getValue(): number {
    return (this.mouseX + 1) / 1.9;
  }

  setJellyColor(color: [number, number, number]): void {
    this.jellyColor = color;
    if (this.jellyColorUniform) {
      this.jellyColorUniform.write(d.vec4f(...color, 1.0));
    }
  }

  start(): void {
    this.lastTimeStamp = performance.now();
    this.render(this.lastTimeStamp);
  }

  private render = (timestamp: number): void => {
    if (this.isDestroyed) return;

    this.frameCount++;
    this.camera.jitter();

    const deltaTime = Math.min((timestamp - this.lastTimeStamp) * 0.001, 0.1);
    this.lastTimeStamp = timestamp;

    this.randomUniform.write(d.vec2f((Math.random() - 0.5) * 2, (Math.random() - 0.5) * 2));

    // Update mouse position with smoothing
    if (this.isMouseDown) {
      this.mouseX += (this.targetMouseX - this.mouseX) * MOUSE_SMOOTHING;
    }

    // Update slider
    this.slider.setDragX(this.mouseX);
    this.slider.update(deltaTime);

    // Report value change
    if (this.onValueChange) {
      this.onValueChange(this.getValue());
    }

    const currentFrame = this.frameCount % 2;

    // Ray march pass
    this.rayMarchPipeline
      .withColorAttachment({
        view: this.root.unwrap(this.textures[currentFrame].sampled),
        loadOp: 'clear',
        storeOp: 'store',
      })
      .draw(3);

    // TAA resolve
    this.taaResolver.resolve(
      this.textures[currentFrame].sampled,
      this.frameCount,
      currentFrame,
    );

    // Final render
    this.renderPipeline
      .withColorAttachment({
        view: this.context.getCurrentTexture().createView(),
        loadOp: 'clear',
        storeOp: 'store',
      })
      .with(this.bindGroups.render[currentFrame])
      .draw(3);

    this.animationId = requestAnimationFrame(this.render);
  };

  resize(): void {
    this.width = this.canvas.width * this.qualityScale;
    this.height = this.canvas.height * this.qualityScale;
    this.camera.updateProjection(Math.PI / 4, this.width, this.height);
    this.textures = createTextures(this.root, this.width, this.height);
    this.backgroundTexture = createBackgroundTexture(this.root, this.width, this.height);
    this.taaResolver.resize(this.width, this.height);
    this.frameCount = 0;
    this.bindGroups = this.createBindGroups();
  }

  destroy(): void {
    this.isDestroyed = true;
    if (this.animationId) {
      cancelAnimationFrame(this.animationId);
    }
    this.root?.destroy();
  }
}
