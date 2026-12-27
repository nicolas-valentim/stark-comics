import type { Placement, Size } from './layout';

/**
 * Virada de página em WebGL.
 *
 * A folha é uma malha que se curva de verdade: cada coluna tem seu próprio ângulo, com a
 * borda livre adiantada em relação à lombada, e a posição sai da soma desses ângulos.
 * No plano (progresso 0 ou 1) o resultado coincide com as imagens do DOM.
 *
 * As bibliotecas de page flip conhecidas dobram um retângulo plano, sem curvatura;
 * por isso o efeito é próprio, sem dependências.
 */

const COLS = 48;
const ROWS = 14;
/** Quanto a borda livre se adianta em relação à lombada: define a curvatura. */
const LEAD = 0.34;

const VERT = `
attribute vec3 a_pos;
attribute vec2 a_uv;
attribute float a_angle;
uniform vec2 u_origin, u_stage;
uniform float u_eye;
varying vec2 v_uv;
varying float v_angle, v_x;
void main() {
  vec2 p = u_origin + a_pos.xy - u_stage * 0.5;
  float w = (u_eye - a_pos.z) / u_eye;
  v_uv = a_uv;
  v_angle = a_angle;
  v_x = a_pos.x;
  gl_Position = vec4(p.x * 2.0 / u_stage.x, -p.y * 2.0 / u_stage.y, -a_pos.z / u_eye * 0.9 * w, w);
}`;

const FRAG = `
// Com precisão média, as páginas grandes tremem em GPUs de celular.
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
varying vec2 v_uv;
varying float v_angle, v_x;
uniform sampler2D u_front, u_back;
uniform float u_isSheet, u_ghost, u_gutter, u_leaf, u_alpha;
uniform vec4 u_edges; // silhueta da folha: esquerda e direita no alto, esquerda e direita embaixo
uniform vec2 u_shadow; // alcance, intensidade
uniform vec4 u_frontAt, u_backAt; // onde a página cai dentro da folha: x, y, largura, altura
uniform vec2 u_size; // folha
uniform float u_density;
const vec3 L = vec3(-0.30, 0.0, 0.954);
vec4 page(sampler2D t, vec4 at, vec2 uv) {
  if (at.z < 0.5) return vec4(0.0);
  vec2 p = (uv * u_size - at.xy) / at.zw;
  vec2 e = clamp((0.5 - abs(p - 0.5)) * at.zw * u_density + 0.5, 0.0, 1.0);
  return texture2D(t, clamp(p, 0.0, 1.0)) * e.x * e.y;
}
void main() {
  vec4 c;
  float light = 1.0;
  float gutterX = abs(v_x);
  if (u_isSheet > 0.5) {
    gutterX = v_uv.x * u_leaf;
    vec3 n = vec3(-sin(v_angle), 0.0, cos(v_angle));
    if (n.z >= 0.0) {
      c = page(u_front, u_frontAt, v_uv);
    } else {
      n = -n;
      if (u_ghost > 0.5) {
        c = page(u_front, u_frontAt, v_uv);
        c.rgb = mix(vec3(0.93, 0.92, 0.90) * c.a, c.rgb, 0.13);
      } else {
        c = page(u_back, u_backAt, vec2(1.0 - v_uv.x, v_uv.y));
      }
    }
    if (c.a < 0.02) discard;
    float d = dot(n, L) / L.z;
    light = clamp(0.30 + 0.70 * d, 0.34, 1.0);
    float sheen = pow(max(dot(n, normalize(L + vec3(0.0, 0.0, 1.0))), 0.0), 40.0);
    c.rgb += (1.0 - abs(cos(v_angle))) * sheen * 0.22 * c.a;
  } else {
    c = page(u_front, u_frontAt, v_uv);
    vec2 e = mix(u_edges.xy, u_edges.zw, v_uv.y);
    float d = max(max(e.x - v_x, v_x - e.y), 0.0);
    light = 1.0 - u_shadow.y * exp(-d / u_shadow.x);
  }
  light *= 1.0 - u_gutter * exp(-gutterX / (u_leaf * 0.035));
  gl_FragColor = vec4(c.rgb * light, c.a) * u_alpha;
}`;

export const GUTTER = 0.3;
const soft = (t: number) => {
  const k = Math.min(1, Math.max(0, t));
  return k * k * (3 - 2 * k);
};

export interface FlipScene {
  stage: Size;
  /** Página(s) antes e depois da virada, na ordem do livro. */
  before: Placement;
  after: Placement;
  double: boolean;
  /** Posição de cada lado no palco (considera a rolagem atual). */
  beforeAt: { x: number; y: number };
  afterAt: { x: number; y: number };
  image(page: number): HTMLImageElement | undefined;
}

type LeafName = 'A.left' | 'A.right' | 'B.left' | 'B.right';

export class FlipEngine {
  readonly canvas: HTMLCanvasElement;
  private gl: WebGLRenderingContext | null = null;
  private program!: WebGLProgram;
  private uniforms: Record<string, WebGLUniformLocation | null> = {};
  private sheet = new Float32Array((COLS + 1) * (ROWS + 1) * 6);
  private sheetBuf!: WebGLBuffer;
  private indexBuf!: WebGLBuffer;
  private quadBuf!: WebGLBuffer;
  private pages = new Map<number, Size & { tex: WebGLTexture }>();
  private leaves = new Map<LeafName, { page: number; rect: [number, number, number, number] }>();
  private maxTexture = 2048;
  private quality = 1;
  private density = 1;
  private fadeRight = false;
  private fadeLeft = false;
  /** A placa de vídeo perdeu as páginas (app em segundo plano): é preciso enviá-las de novo. */
  onRestored?: () => void;
  private scene?: FlipScene;
  private W = 0;
  private H = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this.gl = null;
    });
    canvas.addEventListener('webglcontextrestored', () => {
      this.init();
      this.onRestored?.();
    });
    this.init();
  }

  get ok() {
    return !!this.gl;
  }

  private init() {
    const gl = this.canvas.getContext('webgl', { alpha: true, antialias: (devicePixelRatio || 1) < 2, premultipliedAlpha: true, powerPreference: 'high-performance' });
    if (!gl) return;
    const program = gl.createProgram()!;
    for (const [type, src] of [
      [gl.VERTEX_SHADER, VERT],
      [gl.FRAGMENT_SHADER, FRAG],
    ] as const) {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      gl.attachShader(program, s);
    }
    ['a_pos', 'a_uv', 'a_angle'].forEach((n, i) => gl.bindAttribLocation(program, i, n));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return;
    gl.useProgram(program);
    this.program = program;
    for (const n of ['u_origin', 'u_stage', 'u_eye', 'u_front', 'u_back', 'u_isSheet', 'u_ghost', 'u_gutter', 'u_leaf', 'u_alpha', 'u_shadow', 'u_edges', 'u_frontAt', 'u_backAt', 'u_size', 'u_density'])
      this.uniforms[n] = gl.getUniformLocation(program, n);

    const idx = new Uint16Array(COLS * ROWS * 6);
    let k = 0;
    for (let r = 0; r < ROWS; r++)
      for (let c = 0; c < COLS; c++) {
        const a = r * (COLS + 1) + c;
        const b = a + COLS + 1;
        idx.set([a, b, a + 1, a + 1, b, b + 1], k);
        k += 6;
      }
    this.indexBuf = gl.createBuffer()!;
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.indexBuf);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
    this.sheetBuf = gl.createBuffer()!;
    this.quadBuf = gl.createBuffer()!;
    this.pages.clear();
    this.maxTexture = Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE), 3072);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthFunc(gl.LEQUAL);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    this.gl = gl;
  }

  /* ---------- Páginas na placa de vídeo ---------- */

  /** Tamanho da textura para uma página desenhada com esta largura na tela. */
  target(part: Size): Size {
    const dpr = Math.min(devicePixelRatio || 1, 2);
    const k = Math.min(dpr, this.maxTexture / part.w, this.maxTexture / part.h);
    return { w: Math.max(1, Math.round(part.w * k)), h: Math.max(1, Math.round(part.h * k)) };
  }

  has(page: number, size: Size) {
    const t = this.pages.get(page);
    return !!t && t.w === size.w && t.h === size.h;
  }

  /** Envia a página antes de ela ser necessária: a virada começa sem trabalho pendente. */
  upload(page: number, image: TexImageSource, size: Size) {
    const gl = this.gl;
    if (!gl || gl.isContextLost()) return;
    const tex = this.pages.get(page)?.tex ?? gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    for (const [key, v] of [
      [gl.TEXTURE_MIN_FILTER, gl.LINEAR],
      [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
      [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
      [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
    ])
      gl.texParameteri(gl.TEXTURE_2D, key, v);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
    this.pages.set(page, { tex, ...size });
  }

  /** Libera as páginas que ficaram longe. */
  keep(pages: Set<number>) {
    for (const [p, t] of this.pages)
      if (!pages.has(p)) {
        this.gl?.deleteTexture(t.tex);
        this.pages.delete(p);
      }
  }

  /** Prepara a virada. Devolve false se faltar alguma imagem ou o WebGL. */
  begin(scene: FlipScene): boolean {
    const gl = this.gl;
    if (!gl || gl.isContextLost()) return false;
    const { before: A, after: B } = scene;
    const parts = [...A.parts, ...B.parts];
    if (parts.some((p) => !this.pages.has(p.page) && !scene.image(p.page))) return false;
    // Só acontece se a pessoa virar mais rápido do que as páginas chegam.
    for (const p of parts) if (!this.pages.has(p.page)) this.upload(p.page, scene.image(p.page)!, { w: 0, h: 0 });

    this.scene = scene;
    const reach = (p: Placement) => (scene.double ? Math.max(p.spine, p.w - p.spine) : p.w);
    this.W = Math.max(reach(A), reach(B));
    this.H = Math.max(A.h, B.h);

    this.density = Math.min(devicePixelRatio || 1, 2) * this.quality;
    const cw = Math.round(scene.stage.w * this.density);
    const ch = Math.round(scene.stage.h * this.density);
    if (this.canvas.width !== cw || this.canvas.height !== ch) {
      this.canvas.width = cw;
      this.canvas.height = ch;
    }
    gl.viewport(0, 0, cw, ch);
    this.leaves.clear();
    this.leaf('A.right', A, 'right');
    this.leaf('B.right', B, 'right');
    if (scene.double) {
      this.leaf('A.left', A, 'left');
      this.leaf('B.left', B, 'left');
    }
    // Páginas de tamanhos diferentes: o que sobra em volta da outra surge aos poucos, em vez de pular.
    const box = (name: LeafName, p: Placement, at: { x: number; y: number }, left: boolean) => {
      const l = this.leaves.get(name)?.rect;
      const x = at.x + p.spine - (left ? this.W : 0);
      return l && [x + l[0], at.y + l[1], x + l[0] + l[2], at.y + l[1] + l[3]];
    };
    const inside = (a?: number[], b?: number[]) => !a || (!!b && a[0] >= b[0] - 1.5 && a[1] >= b[1] - 1.5 && a[2] <= b[2] + 1.5 && a[3] <= b[3] + 1.5);
    this.fadeRight = !inside(box('B.right', B, scene.afterAt, false), box('A.right', A, scene.beforeAt, false));
    this.fadeLeft = scene.double && !inside(box('A.left', A, scene.beforeAt, true), box('B.left', B, scene.afterAt, true));
    return true;
  }

  /** Cada lado da folha mostra um trecho de uma página só: basta saber onde ela cai. */
  private leaf(name: LeafName, p: Placement, side: 'left' | 'right') {
    for (const part of p.parts) {
      const x = part.x - p.spine + (side === 'left' ? this.W : 0);
      if (x < this.W - 0.5 && x + part.w > 0.5) this.leaves.set(name, { page: part.page, rect: [x, 0, part.w, part.h] });
    }
  }

  /** Aparelho lento: as próximas viradas usam menos pontos, sem perder fluidez. */
  report(frameMs: number) {
    if (frameMs > 24) this.quality = Math.max(0.6, this.quality - 0.15);
    else if (frameMs < 17.5) this.quality = Math.min(1, this.quality + 0.05);
  }

  private static angle(u: number, p: number) {
    const s = Math.min(1, Math.max(0, p * (1 + LEAD) - LEAD * (1 - u)));
    return Math.PI * s * s * (3 - 2 * s);
  }

  /** Posição horizontal da borda livre, de +1 (página fechada à direita) a -1. */
  static edge(p: number) {
    let x = 0;
    for (let i = 0; i < COLS; i++) x += Math.cos(FlipEngine.angle((i + 0.5) / COLS, p));
    return x / COLS;
  }

  /** Progresso que coloca a borda livre na posição pedida: a folha segue o dedo. */
  static progressForEdge(x: number) {
    let a = 0;
    let b = 1;
    for (let i = 0; i < 18; i++) {
      const m = (a + b) / 2;
      if (FlipEngine.edge(m) > x) a = m;
      else b = m;
    }
    return (a + b) / 2;
  }

  /** @param skew  -1 a 1: qual canto (superior ou inferior) puxa a folha. */
  draw(p: number, skew: number) {
    const gl = this.gl;
    const s = this.scene;
    if (!gl || !s) return;
    const { W, H } = this;
    const twist = 0.1 * skew * Math.sin(Math.PI * p);
    const step = W / COLS;
    const edges = [0, 0, 0, 0];
    let top = 0;
    let o = 0;
    for (let r = 0; r <= ROWS; r++) {
      const v = r / ROWS;
      const q = Math.min(1, Math.max(0, p + twist * (v - 0.5) * 2));
      let x = 0;
      let z = 0.4;
      let minX = 0;
      let maxX = 0;
      for (let c = 0; c <= COLS; c++) {
        const u = c / COLS;
        if (c) {
          const mid = FlipEngine.angle((c - 0.5) / COLS, q);
          x += Math.cos(mid) * step;
          z += Math.sin(mid) * step;
        }
        this.sheet[o++] = x;
        this.sheet[o++] = v * H;
        this.sheet[o++] = z;
        this.sheet[o++] = u;
        this.sheet[o++] = v;
        this.sheet[o++] = FlipEngine.angle(u, q);
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (z > top) top = z;
      }
      if (r === 0) edges.splice(0, 2, minX, maxX);
      if (r === ROWS) edges.splice(2, 2, minX, maxX);
    }

    const U = this.uniforms;
    const at = (pl: Placement, pos: { x: number; y: number }) => [pos.x + pl.spine, pos.y];
    const [ax, ay] = at(s.before, s.beforeAt);
    const [bx, by] = at(s.after, s.afterAt);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.uniform2f(U.u_stage, s.stage.w, s.stage.h);
    gl.uniform1f(U.u_eye, 2.3 * Math.max(W * 2, Math.min(H, s.stage.h)));
    gl.uniform1f(U.u_gutter, s.double ? GUTTER : 0);
    gl.uniform1f(U.u_leaf, W);
    gl.uniform1f(U.u_alpha, 1);
    gl.uniform1i(U.u_front, 0);
    gl.uniform1i(U.u_back, 1);
    gl.uniform2f(U.u_size, W, H);
    gl.uniform1f(U.u_density, this.density);

    // Páginas paradas, com a sombra projetada pela folha.
    gl.disable(gl.DEPTH_TEST);
    gl.uniform1f(U.u_isSheet, 0);
    gl.uniform4f(U.u_edges, edges[0], edges[1], edges[2], edges[3]);
    gl.uniform2f(U.u_shadow, W * 0.025 + top * 0.24, 0.4 * Math.sin(Math.PI * Math.min(1, Math.max(0, p))));
    // Cada página parada fica no seu próprio lugar; só a folha viaja de um para o outro.
    if (s.double) {
      gl.uniform2f(U.u_origin, ax, ay);
      gl.uniform1f(U.u_alpha, this.fadeLeft ? soft((1 - p) / 0.3) : 1);
      this.quad('A.left', -W, 0);
    }
    gl.uniform2f(U.u_origin, bx, by);
    gl.uniform1f(U.u_alpha, this.fadeRight ? soft(p / 0.3) : 1);
    this.quad('B.right', 0, W);
    gl.uniform1f(U.u_alpha, 1);
    const go = s.double ? p : 0; // com uma página só, a folha sai de cena sem ir para o lugar da outra
    gl.uniform2f(U.u_origin, ax + (bx - ax) * go, ay + (by - ay) * go);

    // Folha.
    gl.enable(gl.DEPTH_TEST);
    gl.uniform1f(U.u_isSheet, 1);
    gl.uniform1f(U.u_ghost, s.double ? 0 : 1);
    if (!s.double) gl.uniform1f(U.u_alpha, 1 - Math.min(1, Math.max(0, (p - 0.72) / 0.26)));
    this.bind(1, U.u_backAt, s.double ? 'B.left' : 'A.right');
    this.bind(0, U.u_frontAt, 'A.right');
    gl.bindBuffer(gl.ARRAY_BUFFER, this.sheetBuf);
    gl.bufferData(gl.ARRAY_BUFFER, this.sheet, gl.DYNAMIC_DRAW);
    this.attributes();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.indexBuf);
    gl.drawElements(gl.TRIANGLES, COLS * ROWS * 6, gl.UNSIGNED_SHORT, 0);
  }

  private bind(unit: 0 | 1, at: WebGLUniformLocation | null, name: LeafName) {
    const gl = this.gl!;
    const leaf = this.leaves.get(name);
    const t = leaf && this.pages.get(leaf.page);
    gl.activeTexture(unit ? gl.TEXTURE1 : gl.TEXTURE0);
    if (t) gl.bindTexture(gl.TEXTURE_2D, t.tex);
    gl.uniform4fv(at, t ? leaf.rect : [0, 0, 0, 0]);
  }

  private attributes() {
    const gl = this.gl!;
    [
      [0, 3, 0],
      [1, 2, 12],
      [2, 1, 20],
    ].forEach(([i, n, off]) => {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, n, gl.FLOAT, false, 24, off);
    });
  }

  private quad(tex: LeafName, x0: number, x1: number) {
    const gl = this.gl!;
    const H = this.H;
    if (!this.leaves.has(tex)) return;
    this.bind(0, this.uniforms.u_frontAt, tex);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuf);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([x0, 0, 0, 0, 0, 0, x0, H, 0, 0, 1, 0, x1, 0, 0, 1, 0, 0, x1, H, 0, 1, 1, 0]),
      gl.STREAM_DRAW,
    );
    this.attributes();
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  dispose() {
    const gl = this.gl;
    if (!gl) return;
    this.pages.forEach((t) => gl.deleteTexture(t.tex));
    this.pages.clear();
    gl.deleteProgram(this.program);
    this.scene = undefined;
  }
}

/** Mesma sombra da lombada usada no shader, em CSS, para o DOM e o WebGL coincidirem. */
export function gutterCss(direction: 'to left' | 'to right') {
  const stops = [0, 0.02, 0.045, 0.08, 0.13, 0.2].map(
    (x, i, a) => `rgba(0,0,0,${i === a.length - 1 ? 0 : (GUTTER * Math.exp(-x / 0.035)).toFixed(3)}) ${x * 100}%`,
  );
  return `linear-gradient(${direction}, ${stops.join(',')})`;
}
