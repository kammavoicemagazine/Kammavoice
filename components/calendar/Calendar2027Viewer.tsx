"use client";

import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy } from "pdfjs-dist";
import Image from "next/image";
import Link from "next/link";
import { CalendarDays, Check, ChevronDown, ChevronLeft, ChevronRight, Copy, Download, Expand, LoaderCircle, MessageCircle, Minimize, Share2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import CalendarInstallPrompt from "./CalendarInstallPrompt";

GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).toString();

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const PDF_URL = "/calendar/2027-calendar.pdf";
const SHARE_URL = "https://kammavoice.com/calendar/2027";
const GRID_X = 56;
const GRID_Y = 72;
const VERTEX_SHADER = `
precision mediump float;
attribute vec2 aPosition;
attribute vec2 aUv;
uniform float uProgress;
uniform float uDirection;
uniform float uStatic;
uniform float uAspect;
varying vec2 vUv;
varying float vLight;
varying float vFacing;
void main() {
  float p = clamp(uProgress, 0.0, 1.0);
  float fromTop = aUv.y;
  float curl = uStatic > 0.5 ? 0.0 : 0.52 * sin(3.14159265 * p) * sin(3.14159265 * aUv.x) * fromTop;
  float angle = uStatic > 0.5 ? 0.0 : uDirection * (3.14159265 * p + curl);
  float sideCurl = uStatic > 0.5 ? 0.0 : 0.045 * sin(3.14159265 * aUv.x) * sin(3.14159265 * p) * fromTop;
  float x = (2.0 * aUv.x - 1.0) * uAspect + sideCurl;
  float yPos = 1.0 - 2.0 * (22.0 / 122.0) - 2.0 * (100.0 / 122.0) * fromTop * cos(angle);
  float crease = uStatic > 0.5 ? 0.0 : 0.035 * sin(3.14159265 * aUv.x) * sin(3.14159265 * fromTop) * sin(3.14159265 * p);
  float zPos = uStatic > 0.5 ? 0.04 : -0.018 + fromTop * sin(angle) * 0.58 + crease;
  float perspective = 1.0 / (1.0 + max(0.0, zPos) * 0.18);
  gl_Position = vec4(x * perspective, yPos * perspective, zPos * 0.22, 1.0);
  vUv = aUv;
  vFacing = cos(angle);
  vLight = 0.78 + 0.18 * abs(cos(angle)) + 0.08 * (1.0 - abs(sin(angle))) - 0.10 * abs(crease);
}`;

const FRAGMENT_SHADER = `
precision mediump float;
uniform sampler2D uFront;
uniform sampler2D uBack;
uniform float uStatic;
varying vec2 vUv;
varying float vLight;
varying float vFacing;
void main() {
  vec4 color = uStatic > 0.5 ? texture2D(uFront, vUv) : (vFacing > 0.0 ? texture2D(uFront, vUv) : texture2D(uBack, vec2(1.0-vUv.x, vUv.y)));
  float bindingShade = smoothstep(0.0, 0.08, vUv.y);
  float edgeLight = pow(max(0.0, 1.0 - abs(vFacing)), 7.0) * 0.2;
  float softShadow = 0.08 * (1.0 - bindingShade) + 0.04 * (1.0 - abs(vFacing));
  gl_FragColor = vec4(color.rgb * max(0.48, vLight - softShadow) + edgeLight, 1.0);
}`;

type Engine = {
  gl: WebGLRenderingContext;
  program: WebGLProgram;
  positionBuffer: WebGLBuffer;
  uvBuffer: WebGLBuffer;
  indexBuffer: WebGLBuffer;
  indexCount: number;
  textures: Map<number, WebGLTexture>;
  loading: Map<number, Promise<HTMLCanvasElement>>;
  paperTexture: WebGLTexture;
  raf: number;
  disposed: boolean;
};

function shader(gl: WebGLRenderingContext, type: number, source: string) {
  const result = gl.createShader(type);
  if (!result) throw new Error("WebGL could not create a shader.");
  gl.shaderSource(result, source);
  gl.compileShader(result);
  if (!gl.getShaderParameter(result, gl.COMPILE_STATUS)) {
    const error = gl.getShaderInfoLog(result) || "Shader compilation failed.";
    gl.deleteShader(result);
    throw new Error(error);
  }
  return result;
}

function makePaperTexture(gl: WebGLRenderingContext) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 256;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Paper texture could not be created.");
  context.fillStyle = "#f5f0e5";
  context.fillRect(0, 0, 256, 256);
  let seed = 2027;
  for (let i = 0; i < 1800; i += 1) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    context.fillStyle = seed % 2 ? "rgba(105,84,52,.035)" : "rgba(255,255,255,.12)";
    context.fillRect(seed % 256, (seed >>> 8) % 256, 1, 1);
  }
  const texture = gl.createTexture();
  if (!texture) throw new Error("Paper texture could not be uploaded.");
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return texture;
}

function makeMesh(gl: WebGLRenderingContext) {
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  for (let y = 0; y <= GRID_Y; y += 1) {
    for (let x = 0; x <= GRID_X; x += 1) {
      const u = x / GRID_X;
      const v = y / GRID_Y;
      positions.push(u, v);
      uvs.push(u, v);
      if (x < GRID_X && y < GRID_Y) {
        const a = y * (GRID_X + 1) + x;
        const b = a + 1;
        const c = a + GRID_X + 1;
        const d = c + 1;
        indices.push(a, b, c, b, d, c);
      }
    }
  }
  const positionBuffer = gl.createBuffer();
  const uvBuffer = gl.createBuffer();
  const indexBuffer = gl.createBuffer();
  if (!positionBuffer || !uvBuffer || !indexBuffer) throw new Error("The calendar mesh could not be created.");
  gl.bindBuffer(gl.ARRAY_BUFFER, positionBuffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(positions), gl.STATIC_DRAW);
  gl.bindBuffer(gl.ARRAY_BUFFER, uvBuffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(uvs), gl.STATIC_DRAW);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(indices), gl.STATIC_DRAW);
  return { positionBuffer, uvBuffer, indexBuffer, indexCount: indices.length };
}

export default function Calendar2027Viewer() {
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<Engine | null>(null);
  const pdfRef = useRef<PDFDocumentProxy | null>(null);
  const cacheRef = useRef<Map<number, HTMLCanvasElement>>(new Map());
  const pagePromisesRef = useRef<Map<number, Promise<HTMLCanvasElement>>>(new Map());
  const monthRef = useRef(0);
  const directionRef = useRef(1);
  const progressRef = useRef(0);
  const pointerRef = useRef<{ id: number; y: number; active: boolean } | null>(null);
  const animationRef = useRef<{ target: number; commit: boolean; last: number } | null>(null);
  const [month, setMonth] = useState(0);
  const [pageReady, setPageReady] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [webgl, setWebgl] = useState(true);
  const [fallbackImage, setFallbackImage] = useState("");
  const [fullscreen, setFullscreen] = useState(false);
  const [shareNotice, setShareNotice] = useState("");

  const renderPage = useCallback(async (number: number) => {
    const cached = cacheRef.current.get(number);
    if (cached) return cached;
    const pending = pagePromisesRef.current.get(number);
    if (pending) return pending;
    const promise = (async () => {
      const pdf = pdfRef.current;
      if (!pdf) throw new Error("The calendar PDF is still loading.");
      const page = await pdf.getPage(number + 1);
      const natural = page.getViewport({ scale: 1 });
      const scale = Math.min(1.55, 1350 / natural.width, 1100 / natural.height);
      const viewport = page.getViewport({ scale });
      const output = document.createElement("canvas");
      output.width = Math.ceil(viewport.width);
      output.height = Math.ceil(viewport.height);
      const context = output.getContext("2d", { alpha: false });
      if (!context) throw new Error("A calendar page could not be rendered.");
      await page.render({ canvas: output, canvasContext: context, viewport, background: "#fff" }).promise;
      page.cleanup();
      cacheRef.current.set(number, output);
      pagePromisesRef.current.delete(number);
      const keep = new Set([monthRef.current - 1, monthRef.current, monthRef.current + 1]);
      for (const [key, oldCanvas] of cacheRef.current) {
        if (!keep.has(key)) {
          oldCanvas.width = 0;
          oldCanvas.height = 0;
          cacheRef.current.delete(key);
          const oldTexture = engineRef.current?.textures.get(key);
          if (oldTexture) {
            engineRef.current?.gl.deleteTexture(oldTexture);
            engineRef.current?.textures.delete(key);
          }
        }
      }
      return output;
    })();
    const trackedPromise = promise.catch((reason: unknown) => {
      pagePromisesRef.current.delete(number);
      throw reason;
    });
    pagePromisesRef.current.set(number, trackedPromise);
    return trackedPromise;
  }, []);

  const ensureTexture = useCallback(async (number: number) => {
    const engine = engineRef.current;
    if (!engine || number < 0 || number > 11) return null;
    const existing = engine.textures.get(number);
    if (existing) return existing;
    const source = await renderPage(number);
    if (engine.disposed) return null;
    const texture = engine.gl.createTexture();
    if (!texture) throw new Error("A page texture could not be created.");
    engine.gl.bindTexture(engine.gl.TEXTURE_2D, texture);
    engine.gl.pixelStorei(engine.gl.UNPACK_FLIP_Y_WEBGL, 0);
    engine.gl.texImage2D(engine.gl.TEXTURE_2D, 0, engine.gl.RGBA, engine.gl.RGBA, engine.gl.UNSIGNED_BYTE, source);
    engine.gl.texParameteri(engine.gl.TEXTURE_2D, engine.gl.TEXTURE_MIN_FILTER, engine.gl.LINEAR);
    engine.gl.texParameteri(engine.gl.TEXTURE_2D, engine.gl.TEXTURE_MAG_FILTER, engine.gl.LINEAR);
    engine.gl.texParameteri(engine.gl.TEXTURE_2D, engine.gl.TEXTURE_WRAP_S, engine.gl.CLAMP_TO_EDGE);
    engine.gl.texParameteri(engine.gl.TEXTURE_2D, engine.gl.TEXTURE_WRAP_T, engine.gl.CLAMP_TO_EDGE);
    engine.textures.set(number, texture);
    return texture;
  }, [renderPage]);

  useEffect(() => {
    let cancelled = false;
    const task = getDocument({ url: PDF_URL, useSystemFonts: true });
    task.promise.then((pdf) => {
      if (cancelled) return;
      if (pdf.numPages !== 12) throw new Error(`The supplied calendar has ${pdf.numPages} pages. Twelve pages are required.`);
      pdfRef.current = pdf;
      setLoading(false);
    }).catch((reason: unknown) => {
      if (!cancelled) {
        setError(reason instanceof Error ? reason.message : "The calendar PDF could not be opened.");
        setLoading(false);
      }
    });
    return () => { cancelled = true; void task.destroy(); };
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onLost = (event: Event) => {
      event.preventDefault();
      setError("The 3D renderer paused. Rebuilding the page view…");
      setWebgl(false);
    };
    const onRestored = () => {
      setError("");
      setWebgl(true);
    };
    canvas.addEventListener("webglcontextlost", onLost);
    canvas.addEventListener("webglcontextrestored", onRestored);
    return () => {
      canvas.removeEventListener("webglcontextlost", onLost);
      canvas.removeEventListener("webglcontextrestored", onRestored);
    };
  }, []);

  useEffect(() => {
    if (!webgl) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const gl = canvas.getContext("webgl", { alpha: true, antialias: true, depth: true, preserveDrawingBuffer: false });
    if (!gl) { setError("WebGL could not create a context in this browser."); setWebgl(false); return; }
    try {
      const program = gl.createProgram();
      if (!program) throw new Error("WebGL could not create the calendar program.");
      const vertex = shader(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
      const fragment = shader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
      gl.attachShader(program, vertex);
      gl.attachShader(program, fragment);
      gl.linkProgram(program);
      gl.deleteShader(vertex);
      gl.deleteShader(fragment);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) || "WebGL could not link the calendar renderer.");
      const mesh = makeMesh(gl);
      const engine: Engine = { gl, program, ...mesh, textures: new Map(), loading: pagePromisesRef.current, paperTexture: makePaperTexture(gl), raf: 0, disposed: false };
      engineRef.current = engine;
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LEQUAL);

      const draw = () => {
        if (engine.disposed) return;
        const width = Math.max(1, canvas.clientWidth);
        const height = Math.max(1, canvas.clientHeight);
        const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
        const targetWidth = Math.round(width * dpr);
        const targetHeight = Math.round(height * dpr);
        if (canvas.width !== targetWidth || canvas.height !== targetHeight) { canvas.width = targetWidth; canvas.height = targetHeight; }
        gl.viewport(0, 0, canvas.width, canvas.height);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        gl.useProgram(program);
        const position = gl.getAttribLocation(program, "aPosition");
        const uv = gl.getAttribLocation(program, "aUv");
        gl.bindBuffer(gl.ARRAY_BUFFER, engine.positionBuffer);
        gl.enableVertexAttribArray(position);
        gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
        gl.bindBuffer(gl.ARRAY_BUFFER, engine.uvBuffer);
        gl.enableVertexAttribArray(uv);
        gl.vertexAttribPointer(uv, 2, gl.FLOAT, false, 0, 0);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, engine.indexBuffer);
        const progress = progressRef.current;
        const direction = directionRef.current;
        const baseIndex = Math.max(0, Math.min(11, monthRef.current + direction));
        const base = engine.textures.get(baseIndex) || engine.textures.get(monthRef.current);
        const current = engine.textures.get(monthRef.current);
        const pos = gl.getUniformLocation(program, "uProgress");
        const dir = gl.getUniformLocation(program, "uDirection");
        const isStatic = gl.getUniformLocation(program, "uStatic");
        const aspect = gl.getUniformLocation(program, "uAspect");
        const front = gl.getUniformLocation(program, "uFront");
        const back = gl.getUniformLocation(program, "uBack");
        gl.uniform1f(pos, 0);
        gl.uniform1f(dir, 1);
        gl.uniform1f(isStatic, 1);
        gl.uniform1f(aspect, (height / width) * (1006.32 / 1303.92) * (100.0 / 122.0));
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, base || engine.paperTexture);
        gl.uniform1i(front, 0);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, engine.paperTexture);
        gl.uniform1i(back, 1);
        gl.drawElements(gl.TRIANGLES, engine.indexCount, gl.UNSIGNED_SHORT, 0);
        if (current) {
          gl.uniform1f(pos, progress);
          gl.uniform1f(dir, direction);
          gl.uniform1f(isStatic, 0);
          gl.activeTexture(gl.TEXTURE0);
          gl.bindTexture(gl.TEXTURE_2D, current);
          gl.drawElements(gl.TRIANGLES, engine.indexCount, gl.UNSIGNED_SHORT, 0);
        }
        const animation = animationRef.current;
        if (animation) {
          const elapsed = Math.min(50, performance.now() - animation.last);
          animation.last = performance.now();
          const difference = animation.target - progressRef.current;
          if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
            progressRef.current = animation.target;
          } else {
            const speed = 0.0038;
            progressRef.current += Math.sign(difference) * Math.min(Math.abs(difference), elapsed * speed * Math.max(0.35, Math.abs(difference)));
          }
          if (Math.abs(animation.target - progressRef.current) < 0.008) {
            progressRef.current = animation.target;
            animationRef.current = null;
            if (animation.commit && animation.target === 1) {
              const nextMonth = Math.max(0, Math.min(11, monthRef.current + directionRef.current));
              monthRef.current = nextMonth;
              setMonth(nextMonth);
              progressRef.current = 0;
              directionRef.current = 1;
            } else if (animation.target === 0) directionRef.current = 1;
          }
          engine.raf = requestAnimationFrame(draw);
        }
      };
      const requestDraw = () => { cancelAnimationFrame(engine.raf); engine.raf = requestAnimationFrame(draw); };
      (canvas as HTMLCanvasElement & { __requestDraw?: () => void }).__requestDraw = requestDraw;
      const resize = new ResizeObserver(requestDraw);
      resize.observe(canvas);
      const onLost = (event: Event) => { event.preventDefault(); setWebgl(false); setError("The 3D renderer paused. The calendar remains available in its page view."); };
      canvas.addEventListener("webglcontextlost", onLost);
      return () => {
        resize.disconnect();
        canvas.removeEventListener("webglcontextlost", onLost);
        engine.disposed = true;
        cancelAnimationFrame(engine.raf);
        for (const texture of engine.textures.values()) gl.deleteTexture(texture);
        gl.deleteTexture(engine.paperTexture);
        gl.deleteBuffer(engine.positionBuffer);
        gl.deleteBuffer(engine.uvBuffer);
        gl.deleteBuffer(engine.indexBuffer);
        gl.deleteProgram(program);
      if (engineRef.current === engine) engineRef.current = null;
      };
    } catch (reason) {
      setWebgl(false);
      setError(reason instanceof Error ? reason.message : "The 3D renderer is unavailable.");
    }
  }, [webgl]);

  useEffect(() => {
    if (loading || !pdfRef.current) return;
    monthRef.current = month;
    let cancelled = false;
    const needed = [month - 1, month, month + 1].filter((item) => item >= 0 && item < 12);
    setPageReady(false);
    Promise.all(needed.map(async (number) => {
      const page = await renderPage(number);
      if (number === month && !cancelled) setFallbackImage(page.toDataURL("image/jpeg", 0.88));
      if (webgl) await ensureTexture(number);
    })).then(() => {
      if (!cancelled) { setPageReady(true); (canvasRef.current as (HTMLCanvasElement & { __requestDraw?: () => void }) | null)?.__requestDraw?.(); }
    }).catch((reason: unknown) => {
      if (!cancelled) setError(reason instanceof Error ? reason.message : "A calendar page could not be rendered.");
    });
    return () => { cancelled = true; };
  }, [month, webgl, loading, ensureTexture, renderPage]);

  const beginTurn = useCallback((direction: number) => {
    if ((direction < 0 && monthRef.current === 0) || (direction > 0 && monthRef.current === 11) || !pageReady) return;
    if (!webgl) {
      const nextMonth = monthRef.current + direction;
      monthRef.current = nextMonth;
      setMonth(nextMonth);
      return;
    }
    directionRef.current = direction;
    progressRef.current = 0;
    animationRef.current = { target: 1, commit: true, last: performance.now() };
    void ensureTexture(Math.max(0, Math.min(11, monthRef.current + direction))).then(() => {
      (canvasRef.current as (HTMLCanvasElement & { __requestDraw?: () => void }) | null)?.__requestDraw?.();
    });
    (canvasRef.current as (HTMLCanvasElement & { __requestDraw?: () => void }) | null)?.__requestDraw?.();
  }, [ensureTexture, pageReady, webgl]);

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!pageReady || pointerRef.current) return;
    pointerRef.current = { id: event.pointerId, y: event.clientY, active: false };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const pointer = pointerRef.current;
    if (!pointer || pointer.id !== event.pointerId) return;
    const delta = event.clientY - pointer.y;
    if (!pointer.active && Math.abs(delta) < 8) return;
    if (!pointer.active) {
      const direction = delta < 0 ? 1 : -1;
      if ((direction < 0 && monthRef.current === 0) || (direction > 0 && monthRef.current === 11)) { pointerRef.current = null; return; }
      directionRef.current = direction;
      pointer.active = true;
      animationRef.current = null;
      void ensureTexture(Math.max(0, Math.min(11, monthRef.current + direction)));
    }
    progressRef.current = Math.max(0, Math.min(0.94, Math.abs(delta) / Math.max(1, event.currentTarget.clientHeight)));
    (canvasRef.current as (HTMLCanvasElement & { __requestDraw?: () => void }) | null)?.__requestDraw?.();
  };
  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const pointer = pointerRef.current;
    if (!pointer || pointer.id !== event.pointerId) return;
    pointerRef.current = null;
    if (!pointer.active) return;
    const commit = progressRef.current >= 0.28;
    if (!webgl) {
      if (commit) {
        const nextMonth = Math.max(0, Math.min(11, monthRef.current + directionRef.current));
        monthRef.current = nextMonth;
        setMonth(nextMonth);
      }
      progressRef.current = 0;
      return;
    }
    animationRef.current = { target: commit ? 1 : 0, commit, last: performance.now() };
    (canvasRef.current as (HTMLCanvasElement & { __requestDraw?: () => void }) | null)?.__requestDraw?.();
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.target instanceof HTMLElement && /INPUT|TEXTAREA|SELECT/.test(event.target.tagName)) return;
      if (event.key === "ArrowRight" || event.key === "ArrowUp") { event.preventDefault(); beginTurn(1); }
      if (event.key === "ArrowLeft" || event.key === "ArrowDown") { event.preventDefault(); beginTurn(-1); }
    };
    const onFullScreen = () => setFullscreen(Boolean(document.fullscreenElement));
    window.addEventListener("keydown", onKey);
    document.addEventListener("fullscreenchange", onFullScreen);
    return () => { window.removeEventListener("keydown", onKey); document.removeEventListener("fullscreenchange", onFullScreen); };
  }, [beginTurn]);

  const selectMonth = (value: string) => {
    const selected = Number(value);
    if (!Number.isInteger(selected) || selected < 0 || selected > 11) return;
    monthRef.current = selected;
    directionRef.current = 1;
    progressRef.current = 0;
    animationRef.current = null;
    setMonth(selected);
  };
  const toggleFullscreen = async () => {
    if (!document.fullscreenElement) await stageRef.current?.requestFullscreen?.();
    else await document.exitFullscreen?.();
  };
  const copyCalendarLink = async () => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(SHARE_URL);
      } else {
        const temporary = document.createElement("textarea");
        temporary.value = SHARE_URL;
        temporary.setAttribute("readonly", "");
        temporary.style.position = "fixed";
        temporary.style.opacity = "0";
        document.body.append(temporary);
        temporary.select();
        const copied = document.execCommand("copy");
        temporary.remove();
        if (!copied) throw new Error("Clipboard copy was denied.");
      }
      setShareNotice("Calendar link copied.");
      window.setTimeout(() => setShareNotice(""), 2200);
    } catch {
      setShareNotice("Copy is unavailable in this browser.");
      window.setTimeout(() => setShareNotice(""), 2600);
    }
  };
  const shareCalendar = async () => {
    if (!navigator.share) {
      await copyCalendarLink();
      return;
    }
    try {
      await navigator.share({
        title: "Kamma Voice 2027 Digital Calendar",
        text: "Explore the official Kamma Voice 2027 digital calendar. Turn through all 12 months and enjoy the calendar online for free.",
        url: SHARE_URL,
      });
    } catch (reason) {
      if (reason instanceof Error && reason.name !== "AbortError") setShareNotice("Could not open sharing on this device.");
    }
  };

  return (
    <main ref={stageRef} className="min-h-[100svh] bg-[#eee8dc] px-4 pb-8 pt-5 text-[#292720] sm:px-8">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3">
        <Link href="/" className="inline-flex min-h-11 items-center gap-2 text-xs font-bold uppercase tracking-[.18em] text-[#4e493d] hover:text-[#a46a35]"><span className="grid h-9 w-9 place-items-center rounded-full bg-[#1f2825] font-serif text-white">KV</span><span className="hidden sm:inline">Kamma Voice</span></Link>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <button type="button" onClick={() => void shareCalendar()} className="inline-flex min-h-11 items-center gap-2 rounded-full border border-[#b9af9e] bg-white/60 px-3.5 text-xs font-semibold tracking-wide text-[#494438] hover:bg-white"><Share2 size={15} /> Share calendar</button>
          <button type="button" onClick={() => void copyCalendarLink()} className="inline-flex min-h-11 items-center gap-2 rounded-full border border-[#b9af9e] bg-white/60 px-3.5 text-xs font-semibold tracking-wide text-[#494438] hover:bg-white">{shareNotice === "Calendar link copied." ? <Check size={15} /> : <Copy size={15} />}<span className="hidden sm:inline">Copy link</span><span className="sm:hidden">Copy</span></button>
          <a href={`https://wa.me/?text=${encodeURIComponent(`Kamma Voice 2027 Digital Calendar — explore all 12 months for free: ${SHARE_URL}`)}`} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center gap-2 rounded-full border border-[#b9af9e] bg-white/60 px-3.5 text-xs font-semibold tracking-wide text-[#494438] hover:bg-white"><MessageCircle size={15} /><span className="hidden sm:inline">WhatsApp</span></a>
          <a href={PDF_URL} download="Kamma-Voice-2027-Calendar.pdf" className="inline-flex min-h-11 items-center gap-2 rounded-full border border-[#292720] bg-[#292720] px-4 text-xs font-semibold tracking-wide text-white hover:bg-[#514638]"><Download size={15} /> Download PDF</a>
        </div>
      </div>

      <header className="mx-auto mt-7 text-center">
        <p className="text-[10px] font-semibold uppercase tracking-[.32em] text-[#9a7445]">Kamma Voice · 2027 desk edition</p>
        <h1 className="mt-2 font-serif text-3xl font-medium tracking-tight sm:text-4xl">The year, in good company.</h1>
        <p className="mx-auto mt-2 max-w-xl text-sm leading-relaxed text-[#655f52]">The official Kamma Voice calendar. Explore every month and download the original pages for free.</p>
      </header>

      <section aria-label="Interactive 2027 calendar" className="mx-auto mt-7 flex max-w-5xl flex-col items-center">
        <div className="relative rounded-[2rem] bg-[#e9e2d5] px-4 pb-7 pt-12 sm:px-12 sm:pb-10 sm:pt-14">
          <div className="absolute bottom-2 left-[10%] right-[10%] h-10 rounded-[50%] bg-[#514334]/25 blur-xl" />
          <div className="relative mx-auto touch-none rounded-[5px]" style={{ width: "min(88vw, 560px, max(270px, calc(79svh - 300px)))" }} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}>
            {[0, 1, 2].map((layer) => <div key={layer} aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 z-0 aspect-[1006/1304] rounded-[3px] border border-[#d8cdbb] bg-[#f7f3eb] shadow-[0_5px_8px_rgba(65,48,30,.12)]" style={{ transform: `translateY(${(layer + 1) * 2}px)` }} />)}
            <div className="relative z-10 aspect-[1006/1304] rounded-[3px] bg-[#fffdf8] shadow-[0_18px_32px_rgba(65,48,30,.16)] ring-1 ring-black/10">
              <canvas ref={canvasRef} aria-label={webgl ? `${MONTHS[month]} 2027 calendar page. Drag upward to advance or downward to go back.` : undefined} aria-hidden={!webgl} className={`absolute left-0 top-[-22%] block h-[122%] w-full touch-none ${webgl ? "cursor-grab active:cursor-grabbing" : "invisible"}`} />
              {!webgl && fallbackImage ? <Image src={fallbackImage} fill unoptimized alt={`${MONTHS[month]} 2027 calendar page`} className="touch-none object-contain" /> : null}
              {webgl && <div aria-hidden="true" className="pointer-events-none absolute inset-0 shadow-[inset_0_0_2px_rgba(56,45,31,.32)]" />}
              {loading || !pageReady ? <div className="absolute inset-0 grid place-items-center bg-[#f5f0e5]/90"><LoaderCircle className="animate-spin text-[#98764d]" size={28} /></div> : null}
            </div>
            <div aria-hidden="true" className="pointer-events-none absolute -top-[9px] left-0 right-0 z-20 h-[15px] rounded-[4px] border border-[#81735e]/70 bg-[linear-gradient(180deg,#f4ead8_0%,#c3b397_24%,#81735d_48%,#b5a487_68%,#eee1cc_100%)] shadow-[0_2px_4px_rgba(42,31,19,.28)]" />
            <svg className="pointer-events-none absolute -top-[42px] left-0 z-30 h-[52px] w-full overflow-visible" viewBox="0 0 630 52" fill="none" preserveAspectRatio="none" aria-hidden="true">
              <defs>
                <linearGradient id="calendar-ring-metal" x1="0" y1="0" x2="0" y2="1"><stop stopColor="#756b5a"/><stop offset=".18" stopColor="#f7f2e8"/><stop offset=".48" stopColor="#a79b86"/><stop offset=".7" stopColor="#fffaf0"/><stop offset="1" stopColor="#817461"/></linearGradient>
                <linearGradient id="calendar-hole-edge" x1="0" y1="0" x2="0" y2="1"><stop stopColor="#8d7e66"/><stop offset=".45" stopColor="#f7f2e9"/><stop offset="1" stopColor="#b9aa91"/></linearGradient>
              </defs>
              {Array.from({ length: 8 }, (_, index) => {
                const x = 42 + index * 78;
                const loop = `M ${x - 9} 44 C ${x - 20} 16 ${x - 11} 3 ${x} 3 C ${x + 11} 3 ${x + 20} 16 ${x + 9} 44`;
                return <g key={index}>
                  <ellipse cx={x - 9} cy="44" rx="5" ry="2.2" fill="#534938" opacity=".52" />
                  <ellipse cx={x + 9} cy="44" rx="5" ry="2.2" fill="#534938" opacity=".52" />
                  <ellipse cx={x - 9} cy="43" rx="4.1" ry="1.45" fill="#f4eee2" stroke="url(#calendar-hole-edge)" strokeWidth=".8" />
                  <ellipse cx={x + 9} cy="43" rx="4.1" ry="1.45" fill="#f4eee2" stroke="url(#calendar-hole-edge)" strokeWidth=".8" />
                  <path d={loop} stroke="#514737" strokeWidth="9" strokeLinecap="round" opacity=".3" transform="translate(1 1.5)" />
                  <path d={loop} stroke="url(#calendar-ring-metal)" strokeWidth="7" strokeLinecap="round" />
                  <path d={`M ${x - 11} 31 C ${x - 16} 12 ${x - 9} 5 ${x - 2} 4`} stroke="#fffaf0" strokeWidth="1.5" strokeLinecap="round" opacity=".82" />
                </g>;
              })}
            </svg>
          </div>
        </div>

        <p aria-live="polite" className="mt-5 font-serif text-lg font-semibold text-[#39352c]">{MONTHS[month]} 2027</p>
        <div className="mt-5 flex flex-wrap items-center justify-center gap-2 sm:gap-3">
          <button onClick={() => beginTurn(-1)} disabled={month === 0 || !pageReady} aria-label="Previous month" className="grid h-11 w-11 place-items-center rounded-full border border-[#c8bdab] bg-white/65 text-[#4a453a] hover:bg-white disabled:opacity-40"><ChevronLeft size={19} /></button>
          <label className="relative">
            <CalendarDays className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[#9a7445]" size={15} />
            <select aria-label="Select month" value={month} onChange={(event) => selectMonth(event.target.value)} className="h-11 appearance-none rounded-full border border-[#c8bdab] bg-white/70 py-0 pl-9 pr-9 text-sm font-semibold text-[#373329] outline-none focus-visible:ring-2 focus-visible:ring-[#9a7445]">
              {MONTHS.map((name, index) => <option key={name} value={index}>{name} 2027</option>)}
            </select>
            <ChevronDown className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[#716958]" size={14} />
          </label>
          <span aria-live="polite" className="min-w-[74px] text-center font-serif text-sm text-[#756c5c]">{String(month + 1).padStart(2, "0")} / 12</span>
          <button onClick={() => beginTurn(1)} disabled={month === 11 || !pageReady} aria-label="Next month" className="grid h-11 w-11 place-items-center rounded-full border border-[#443b2e] bg-[#292720] text-white hover:bg-[#514638] disabled:opacity-40"><ChevronRight size={19} /></button>
          <button onClick={() => void toggleFullscreen()} aria-label={fullscreen ? "Exit fullscreen" : "Enter fullscreen"} className="grid h-11 w-11 place-items-center rounded-full border border-[#c8bdab] bg-white/65 text-[#4a453a] hover:bg-white">{fullscreen ? <Minimize size={16} /> : <Expand size={16} />}</button>
        </div>
        <p className="mt-3 text-center text-xs text-[#756c5c]">Drag up to turn forward · drag down to turn back · use the arrow keys</p>
        <p role="status" aria-live="polite" className="mt-1 min-h-5 text-center text-xs text-[#5e6b52]">{shareNotice}</p>
        <CalendarInstallPrompt />
        {error ? <p role="status" className="mt-2 max-w-xl text-center text-xs text-[#7b542c]">{error}</p> : null}
        {!webgl && <p className="mt-1 text-center text-xs text-[#756c5c]">Showing a static page because WebGL is unavailable.</p>}
      </section>
    </main>
  );
}
