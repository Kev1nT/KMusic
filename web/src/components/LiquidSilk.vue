<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'

const props = defineProps<{
  palette: { base: string; a: string; b: string; c: string }
  phase?: number
}>()

const canvas = ref<HTMLCanvasElement | null>(null)

let gl: WebGLRenderingContext | null = null
let raf = 0
let t0 = 0
let ro: ResizeObserver | null = null
let applyPalette: ((p: { base: string; a: string; b: string; c: string }) => void) | null = null

const VERT = `
attribute vec2 a;
void main() { gl_Position = vec4(a, 0.0, 1.0); }
`

const FRAG = `
precision highp float;
uniform vec2 uRes;
uniform float uTime;
uniform float uPhase;
uniform vec3 uBase;
uniform vec3 uA;
uniform vec3 uB;
uniform vec3 uC;

void main() {
  vec2 uv = gl_FragCoord.xy / uRes;
  float tt = uTime * 0.55 + uPhase * 1.7;
  float wave = sin(tt);
  float pulse = abs(wave);
  float dir = wave >= 0.0 ? 1.0 : -1.0;

  // 只在卡片中部扭动：越靠中心旋转角越大，边缘不受影响
  vec2 c = (uv - 0.5) * vec2(uRes.x / uRes.y, 1.0);
  float mask = exp(-dot(c, c) * 5.0);
  float ang = dir * pulse * 2.2 * mask;
  float ca = cos(ang), sa = sin(ang);
  vec2 q = vec2(ca * c.x - sa * c.y, sa * c.x + ca * c.y);

  // 单一同色系渐变（不跨色相）
  float f = clamp(0.5 + (q.x * 0.7 + q.y * 0.85) * 0.9, 0.0, 1.0);
  vec3 col = mix(uBase, uA, smoothstep(0.08, 0.45, f));
  col = mix(col, uB, smoothstep(0.45, 0.78, f));
  col = mix(col, uC, smoothstep(0.80, 1.0, f));

  // 扭动到峰值后对比回落（淡化），下一拍 sin 变号 → 反方向扭动
  float fade = 0.1 + 0.9 * smoothstep(0.0, 1.0, pulse);
  col = mix(uA, col, fade);

  gl_FragColor = vec4(col, 1.0);
}
`

function hex2rgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '')
  const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16)
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]
}

function compile(glx: WebGLRenderingContext, type: number, src: string) {
  const s = glx.createShader(type)!
  glx.shaderSource(s, src)
  glx.compileShader(s)
  if (!glx.getShaderParameter(s, glx.COMPILE_STATUS)) {
    console.warn('LiquidSilk shader compile failed', glx.getShaderInfoLog(s))
  }
  return s
}

function init() {
  const el = canvas.value
  if (!el) return
  gl = el.getContext('webgl', { alpha: true, antialias: true, premultipliedAlpha: false })
  if (!gl) return

  const prog = gl.createProgram()!
  gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, VERT))
  gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, FRAG))
  gl.linkProgram(prog)
  gl.useProgram(prog)

  const buf = gl.createBuffer()
  gl.bindBuffer(gl.ARRAY_BUFFER, buf)
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
  const loc = gl.getAttribLocation(prog, 'a')
  gl.enableVertexAttribArray(loc)
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0)

  const set3 = (name: string, hex: string) => {
    const l = gl!.getUniformLocation(prog, name)
    if (l) gl!.uniform3f(l, ...hex2rgb(hex))
  }
  set3('uBase', props.palette.base)
  set3('uA', props.palette.a)
  set3('uB', props.palette.b)
  set3('uC', props.palette.c)
  gl.uniform1f(gl.getUniformLocation(prog, 'uPhase'), props.phase ?? 0)
  applyPalette = (p) => {
    if (!gl) return
    set3('uBase', p.base)
    set3('uA', p.a)
    set3('uB', p.b)
    set3('uC', p.c)
  }

  const resize = () => {
    if (!el || !gl) return
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const w = Math.max(1, Math.round(el.clientWidth * dpr))
    const h = Math.max(1, Math.round(el.clientHeight * dpr))
    if (el.width !== w || el.height !== h) {
      el.width = w
      el.height = h
    }
    gl.viewport(0, 0, w, h)
  }
  resize()
  ro = new ResizeObserver(resize)
  ro.observe(el)

  const uRes = gl.getUniformLocation(prog, 'uRes')
  const uTime = gl.getUniformLocation(prog, 'uTime')
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches

  const draw = (ts: number) => {
    if (!gl) return
    if (!t0) t0 = ts
    gl.uniform2f(uRes, el.width, el.height)
    gl.uniform1f(uTime, reduced ? 1.0 : (ts - t0) / 1000)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    if (!reduced) raf = requestAnimationFrame(draw)
  }
  raf = requestAnimationFrame(draw)
}

watch(() => props.palette, (p) => applyPalette?.(p), { deep: true })

onMounted(init)
onBeforeUnmount(() => {
  cancelAnimationFrame(raf)
  ro?.disconnect()
  gl?.getExtension('WEBGL_lose_context')?.loseContext()
  gl = null
})
</script>

<template>
  <canvas ref="canvas" class="k-liquid-canvas" aria-hidden="true" />
</template>

<style scoped>
.k-liquid-canvas {
  display: block;
  width: 100%;
  height: 100%;
}
</style>
