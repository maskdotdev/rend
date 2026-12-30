// WebGL 2 presenter for the draw packets described in docs/preview-protocol.md.
// prepare() does every fetch, decode, compile and upload. draw() only uploads packets and draws.

const STAGE_WIDTH = 960;
const STAGE_HEIGHT = 540;
const TICK_WORD = 1;
const COUNT_WORD = 32;
const STAGE_WORD = 36; // Width, then height. Read only for shaders with uStage.
const PACKET_START = 40;
const PACKET_WORDS = 12;
const PACKET_BYTES = PACKET_WORDS * 4;
const MAX_PACKETS = 1024;

const LAKE_MAX_SIDE = 4096;
const LOAD_TIMEOUT_MS = 10000;
const MAX_BYTES = { vert: 256 << 10, frag: 256 << 10, lake: 32 << 20, atlas: 4 << 20 };

const SHADER_PREFIX = "#version 300 es\nprecision highp float;\nprecision highp int;\n";
const PREFIX_LINES = 3;
const ATTRIBUTES = ["aRect", "aSource", "aStyle"]; // Index is the bound location.

// What a game must supply. Shaders without the optional uStage draw the 960 x 540 stage.
const FULL = {
  assets: ["vert", "frag", "lake", "atlas"],
  atlas: { width: 1024, height: 512 },
  uniforms: ["uLake", "uAtlas", "uTime", "uMaterial"],
  optional: ["uStage"],
  expected: "sampler2D uLake, sampler2D uAtlas, float uTime, vec4 uMaterial, optional vec2 uStage",
};
// Every WebGL 2 device takes a texture with sides of 2048.
const LARGE = { ...FULL, atlas: { ...FULL.atlas, most: 2048 } };
const SPRITES = {
  assets: ["vert", "frag", "atlas"],
  atlas: { width: 512, height: 256 },
  uniforms: ["uStage", "uAtlas"],
  optional: [],
  expected: "vec2 uStage, sampler2D uAtlas",
};

const LAKE_UNIT = 0;
const ATLAS_UNIT = 1;
const UPLOAD_UNIT = 2; // Staging never disturbs the textures bound for drawing.

// The stage inside a framebuffer, in pixels from the top left. An odd spare pixel goes right or below.
export function stageViewport(bufferWidth, bufferHeight, stageWidth = STAGE_WIDTH, stageHeight = STAGE_HEIGHT) {
  const width = Math.max(1, Math.min(bufferWidth, Math.floor(bufferHeight * stageWidth / stageHeight)));
  const height = Math.max(1, Math.min(bufferHeight, Math.floor(bufferWidth * stageHeight / stageWidth)));
  return { left: (bufferWidth - width) >> 1, top: (bufferHeight - height) >> 1, width, height };
}

// `installed` is for a page that brought its files along. It loads them only from its own blobs.
// `sprites` is for a game of solids and plain sprites. Its manifest needs no lake or material.
// `largeAtlas` is for a full game that only the browser plays. Its atlas may have sides up to 2048.
export function createRenderer(canvas, { installed = false, sprites = false, largeAtlas = false, session = false } = {}) {
  const profile = sprites ? SPRITES : largeAtlas ? LARGE : FULL;
  const gl = canvas.getContext("webgl2", {
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
    preserveDrawingBuffer: false,
  });
  if (!gl) throw new Error("WebGL 2 is not available");

  let ready = false; // Fixed state and the packet buffer exist in the current context.
  let generation = 0; // Increments whenever the context, and every object in it, is lost.
  let packets = null;
  let parallelCompile = null;
  let current = null; // Committed { vert, frag, program, atlas }, plus lake in the full profile.
  let bufferW = -1, bufferH = -1, stageW = -1, stageH = -1;
  let prepareOrder = 0;
  let committedOrder = 0;
  let destroyed = false;
  const downloads = new Set();

  function onContextLost(event) {
    event.preventDefault(); // Lets the browser restore it. The next prepare() rebuilds everything.
    generation++;
    ready = false;
    packets = null;
    current = null;
  }
  canvas.addEventListener("webglcontextlost", onContextLost);

  function assertUsable(expectedGeneration) {
    if (destroyed) throw new Error("renderer was destroyed");
    if (gl.isContextLost()) throw new Error("WebGL context is lost");
    if (expectedGeneration !== generation) throw new Error("WebGL context was lost while staging");
  }

  function setup() {
    parallelCompile = gl.getExtension("KHR_parallel_shader_compile");
    packets = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, packets);
    gl.bufferData(gl.ARRAY_BUFFER, MAX_PACKETS * PACKET_BYTES, gl.STREAM_DRAW);
    for (let location = 0; location < ATTRIBUTES.length; location++) {
      gl.enableVertexAttribArray(location);
      gl.vertexAttribIPointer(location, 4, gl.UNSIGNED_INT, PACKET_BYTES, location * 16);
      gl.vertexAttribDivisor(location, 1);
    }
    gl.disable(gl.DITHER);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.clearColor(0, 0, 0, 1);
    // These apply to the <img> fallback. An ImageBitmap fixes them when it is decoded.
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    ready = true;
  }

  // Revisions share unchanged pieces, so each GL object is counted and freed with its last user.
  function retain(piece) {
    piece.refs++;
    return piece;
  }

  function release(pieces, epoch = generation) {
    // Context loss already freed these handles, including pending links.
    if (epoch !== generation) return;
    for (const piece of Object.values(pieces)) if (--piece.refs === 0) piece.free();
  }

  function compileShader(type, url, source) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, SHADER_PREFIX + source);
    gl.compileShader(shader);
    return { object: shader, url, refs: 1, free: () => gl.deleteShader(shader) };
  }

  function linkProgram(vert, frag) {
    const program = gl.createProgram();
    gl.attachShader(program, vert.object);
    gl.attachShader(program, frag.object);
    ATTRIBUTES.forEach((name, location) => gl.bindAttribLocation(program, location, name));
    gl.linkProgram(program);
    return { object: program, uniforms: null, refs: 1, free: () => gl.deleteProgram(program) };
  }

  async function compilationFinished(program, epoch) {
    if (!parallelCompile) return;
    while (!gl.getProgramParameter(program, parallelCompile.COMPLETION_STATUS_KHR)) {
      await new Promise((resolve) => setTimeout(resolve, 4));
      assertUsable(epoch);
    }
  }

  function validateProgram(vert, frag, piece) {
    const program = piece.object;
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const errors = [];
      for (const [name, shader] of [["stage.vert", vert.object], ["stage.frag", frag.object]]) {
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
          errors.push(`${name} failed to compile: ${shaderLog(gl.getShaderInfoLog(shader))}`);
        }
      }
      if (errors.length === 0) errors.push(`shaders failed to link: ${shaderLog(gl.getProgramInfoLog(program))}`);
      throw new Error(errors.join("\n"));
    }

    const attributes = activeInputs(gl.getProgramParameter(program, gl.ACTIVE_ATTRIBUTES),
      (index) => gl.getActiveAttrib(program, index));
    requireInputs("attribute", attributes, ATTRIBUTES, () => gl.UNSIGNED_INT_VEC4, "uvec4");
    ATTRIBUTES.forEach((name, location) => {
      const actual = gl.getAttribLocation(program, name);
      if (actual !== location) throw new Error(`attribute ${name} is at location ${actual}, expected ${location}`);
    });

    const uniforms = activeInputs(gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS),
      (index) => gl.getActiveUniform(program, index));
    const types = {
      uLake: gl.SAMPLER_2D, uAtlas: gl.SAMPLER_2D, uTime: gl.FLOAT, uMaterial: gl.FLOAT_VEC4, uStage: gl.FLOAT_VEC2,
    };
    const names = [...profile.uniforms, ...profile.optional.filter((name) => uniforms.has(name))];
    requireInputs("uniform", uniforms, names, (name) => types[name], profile.expected);
    piece.uniforms = {};
    for (const name of names) {
      const location = gl.getUniformLocation(program, name);
      if (location === null) throw new Error(`uniform ${name} has no location`);
      piece.uniforms[name] = location;
    }
  }

  function uploadTexture(name, url, { image, width, height }, filter = gl.NEAREST) {
    while (gl.getError() !== gl.NO_ERROR); // Only this upload's errors matter below.
    const texture = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + UPLOAD_UNIT);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, width, height);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, image);
    const error = gl.getError();
    if (error !== gl.NO_ERROR) {
      gl.deleteTexture(texture);
      throw new Error(`${name} texture upload failed (GL error 0x${error.toString(16)})`);
    }
    return { object: texture, url, refs: 1, free: () => gl.deleteTexture(texture) };
  }

  // An embedded game may share the page's already decoded background. The
  // manifest and its same-origin art URL remain authoritative. Installed
  // games always load their verified blobs, and sprites need no background.
  async function prepare(manifest, { lakeImage = null } = {}) {
    const epoch = generation;
    assertUsable(epoch);
    const { urls, material } = readManifest(manifest, installed, profile);
    if (lakeImage && (installed || sprites)) throw new Error("this player cannot use a page background");
    if (!ready) setup();

    const order = ++prepareOrder;
    const pieces = {};
    if (current) {
      for (const name of profile.assets) {
        if (current[name].url === urls[name]) pieces[name] = retain(current[name]);
      }
      if (pieces.vert && pieces.frag) pieces.program = retain(current.program);
    }

    const changed = profile.assets.filter((name) => !pieces[name] && !(lakeImage && name === "lake"));
    const maxSide = Math.min(LAKE_MAX_SIDE, gl.getParameter(gl.MAX_TEXTURE_SIZE));
    const controller = new AbortController();
    downloads.add(controller);
    let sources = {};
    try {
      // Submit as soon as both stages exist. A slow atlas or background can
      // overlap the link. Keep the active revision until every asset succeeds.
      sources = await loadAssets(changed, urls, profile.atlas, maxSide, controller, (name, source) => {
        assertUsable(epoch);
        pieces[name] = compileShader(name === "vert" ? gl.VERTEX_SHADER : gl.FRAGMENT_SHADER, urls[name], source);
        if (pieces.vert && pieces.frag) {
          pieces.program = linkProgram(pieces.vert, pieces.frag);
          gl.flush();
        }
      });
      assertUsable(epoch);
      if (!pieces.program.uniforms) {
        await compilationFinished(pieces.program.object, epoch);
        assertUsable(epoch);
        validateProgram(pieces.vert, pieces.frag, pieces.program);
      }
      if (lakeImage && !pieces.lake) {
        // Check immediately before upload. An image can change its source
        // while the other assets load or the shader program compiles.
        if (!(lakeImage instanceof HTMLImageElement) || !lakeImage.complete || lakeImage.currentSrc !== urls.lake ||
            lakeImage.src !== urls.lake || lakeImage.srcset) {
          throw new Error("page background must be the decoded lake image");
        }
        const { naturalWidth: width, naturalHeight: height } = lakeImage;
        if (width < 1 || height < 1 || width > maxSide || height > maxSide) {
          throw new Error(`lake is ${width}x${height}, each side must be 1 to ${maxSide}`);
        }
        sources.lake = { image: lakeImage, width, height };
      }
      if (sources.lake) {
        const filter = pieces.program.uniforms.uStage === undefined ? gl.NEAREST : gl.LINEAR;
        pieces.lake = uploadTexture("lake", urls.lake, sources.lake, filter);
      }
      if (sources.atlas) pieces.atlas = uploadTexture("atlas", urls.atlas, sources.atlas);
      assertUsable(epoch);
    } catch (error) {
      release(pieces, epoch);
      throw error;
    } finally {
      downloads.delete(controller);
      closeImages(Object.values(sources));
    }

    let open = true;
    return {
      dynamicStage: pieces.program.uniforms.uStage !== undefined, // The host checks that the game agrees.
      commit() {
        if (!open) throw new Error("renderer revision was already committed or aborted");
        open = false;
        try {
          assertUsable(epoch);
          if (order < committedOrder) throw new Error("a newer renderer revision is already active");
        } catch (error) {
          release(pieces, epoch);
          throw error;
        }
        committedOrder = order;
        activate(pieces, material);
      },
      abort() {
        if (!open) return;
        open = false;
        release(pieces, epoch);
      },
    };
  }

  function activate(pieces, material) {
    const { object: program, uniforms } = pieces.program;
    gl.useProgram(program);
    stageW = -1; // A new program (including a restored context) needs its own stage uniform.
    if (!sprites) {
      gl.uniform1i(uniforms.uLake, LAKE_UNIT);
      gl.uniform4fv(uniforms.uMaterial, material);
      gl.activeTexture(gl.TEXTURE0 + LAKE_UNIT);
      gl.bindTexture(gl.TEXTURE_2D, pieces.lake.object);
    }
    gl.uniform1i(uniforms.uAtlas, ATLAS_UNIT);
    gl.activeTexture(gl.TEXTURE0 + ATLAS_UNIT);
    gl.bindTexture(gl.TEXTURE_2D, pieces.atlas.object);
    const retired = current;
    current = pieces;
    if (retired) release(retired);
  }

  // Everything else a draw needs stays bound from setup() and activate().
  function draw(output) {
    if (gl.isContextLost()) throw new Error("WebGL context is lost");
    if (current === null) throw new Error("no renderer revision is active");
    const count = output[COUNT_WORD];
    if (!(count >= 1 && count <= MAX_PACKETS && PACKET_START + count * PACKET_WORDS <= output.length)) {
      throw new RangeError("invalid draw packet count");
    }
    // The browser may cap this below the canvas size. Only a resize needs a new viewport.
    const bufferWidth = gl.drawingBufferWidth, bufferHeight = gl.drawingBufferHeight;
    const { uTime, uStage } = current.program.uniforms;
    const stageWidth = session || uStage ? output[STAGE_WORD] : STAGE_WIDTH;
    const stageHeight = session || uStage ? output[STAGE_WORD + 1] : STAGE_HEIGHT;
    const stageChanged = stageWidth !== stageW || stageHeight !== stageH;
    if (stageChanged || bufferWidth !== bufferW || bufferHeight !== bufferH) {
      const { left, top, width, height } = stageViewport(bufferWidth, bufferHeight, stageWidth, stageHeight);
      gl.viewport(left, bufferHeight - top - height, width, height); // GL counts from the bottom.
      if (uStage && stageChanged) gl.uniform2f(uStage, stageWidth, stageHeight);
      bufferW = bufferWidth;
      bufferH = bufferHeight;
      stageW = stageWidth;
      stageH = stageHeight;
    }

    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, output, PACKET_START, count * PACKET_WORDS);
    if (uTime) gl.uniform1f(uTime, output[TICK_WORD] / 60);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
  }

  // Leaves the context alive, so a new renderer can be created on the same canvas.
  function destroy() {
    if (destroyed) return;
    destroyed = true;
    canvas.removeEventListener("webglcontextlost", onContextLost);
    for (const controller of downloads) controller.abort(new Error("renderer was destroyed"));
    if (current) release(current);
    current = null;
    gl.deleteBuffer(packets);
    packets = null;
  }

  return { prepare, draw, destroy };
}

function readManifest(manifest, installed, profile) {
  const urls = {};
  for (const name of profile.assets) {
    if (typeof manifest[name] !== "string") throw new Error(`manifest has no ${name} URL`);
    const url = new URL(manifest[name], location.href);
    if (installed) {
      // File pages have an opaque origin. Their own object URLs may serialize it as "null".
      const localFile = location.protocol === "file:" && url.href.startsWith("blob:null/");
      if (!localFile && !url.href.startsWith(`blob:${location.origin}/`)) {
        throw new Error(`${name} must be a same-origin blob URL`);
      }
    } else if (url.origin !== location.origin || !url.pathname.startsWith("/art/")) {
      throw new Error(`${name} must be a same-origin /art/ URL`);
    }
    urls[name] = url.href;
  }
  if (profile === SPRITES) return { urls };
  const { material } = manifest;
  if (!Array.isArray(material) || material.length !== 4 ||
      !material.every((value) => typeof value === "number" && Number.isFinite(Math.fround(value)))) {
    throw new Error("material must be four finite numbers");
  }
  return { urls, material: new Float32Array(material) };
}

async function loadAssets(names, urls, atlas, maxSide, controller, shader) {
  const timer = setTimeout(() => controller.abort(new Error("asset download timed out")), LOAD_TIMEOUT_MS);
  const jobs = names.map(async (name) => {
    const value = await loadAsset(name, urls[name], atlas, maxSide, controller.signal);
    if (name === "vert" || name === "frag") shader(name, value);
    return value;
  });
  try {
    const values = await Promise.all(jobs);
    return Object.fromEntries(names.map((name, index) => [name, values[index]]));
  } catch (error) {
    controller.abort(error);
    const results = await Promise.allSettled(jobs);
    closeImages(results.map((result) => result.value));
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

// The profile's own size, or with `most` anything larger up to a square of that side.
function fitsAtlas(width, height, { width: least, height: low, most }) {
  if (width === least && height === low) return true;
  return most !== undefined && width >= least && height >= low && width <= most && height <= most;
}

async function loadAsset(name, url, atlas, maxSide, signal) {
  const bytes = await download(name, url, MAX_BYTES[name], signal);
  if (name === "vert" || name === "frag") {
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      throw new Error(`stage.${name} is not valid UTF-8`);
    }
  }
  // A cartridge may keep its original WebP painting. Read the VP8 keyframe
  // dimensions before decoding it, with the same bounds as a PNG background.
  const webp = name === "lake" && bytes.length >= 30 && bytes[0] === 82;
  const { width, height } = webp ? readWebpSize(bytes) : readPngSize(name, bytes);
  if (name === "atlas" && !fitsAtlas(width, height, atlas)) {
    throw new Error(`atlas is ${width}x${height}, expected ${atlas.width}x${atlas.height}`);
  }
  if (width < 1 || height < 1 || width > maxSide || height > maxSide) {
    throw new Error(`${name} is ${width}x${height}, each side must be 1 to ${maxSide}`);
  }
  const image = await decodeTexture(name, bytes, webp);
  const source = { image, width, height };
  const decodedWidth = image.naturalWidth ?? image.width;
  const decodedHeight = image.naturalHeight ?? image.height;
  if (decodedWidth !== width || decodedHeight !== height) {
    closeImages([source]);
    throw new Error(`${name} decoded to ${decodedWidth}x${decodedHeight}, expected ${width}x${height}`);
  }
  return source;
}

async function download(name, url, limit, signal) {
  // The server says how long a copy may be reused. The preview's hashed URLs never change, so those
  // also cover a context restore without it. A site keeps its URLs across releases, and an old
  // shader must not draw a new game. An installed page keeps the active blobs instead.
  const response = await fetch(url, { redirect: "error", signal });
  if (!response.ok) {
    response.body?.cancel().catch(() => {});
    throw new Error(`${name} download failed with HTTP ${response.status}`);
  }
  const reader = response.body.getReader();
  const chunks = [];
  let size = Number(response.headers.get("content-length")) > limit ? Infinity : 0;
  while (size <= limit) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.byteLength;
  }
  if (size > limit) {
    reader.cancel().catch(() => {});
    throw new Error(`${name} is larger than ${limit} bytes`);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

// Reads IHDR and walks the chunks to IEND, because browsers may decode a truncated file without error.
function readPngSize(name, bytes) {
  const IHDR = 0x49484452;
  const IEND = 0x49454e44;
  const view = new DataView(bytes.buffer);
  if (bytes.length < 45 || view.getUint32(0) !== 0x89504e47 || view.getUint32(4) !== 0x0d0a1a0a ||
      view.getUint32(8) !== 13 || view.getUint32(12) !== IHDR) {
    throw new Error(`${name} is not a PNG`);
  }
  let chunk = 33;
  while (chunk + 12 <= bytes.length) {
    if (view.getUint32(chunk + 4) === IEND) return { width: view.getUint32(16), height: view.getUint32(20) };
    chunk += 12 + view.getUint32(chunk);
  }
  throw new Error(`${name} PNG is truncated`);
}

function readWebpSize(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0) !== 0x52494646 || view.getUint32(4, true) + 8 !== bytes.length ||
      view.getUint32(8) !== 0x57454250 || view.getUint32(12) !== 0x56503820 ||
      view.getUint32(16, true) + 20 > bytes.length || (view.getUint32(22) & 0xffffff) !== 0x9d012a) {
    throw new Error("lake is not a complete VP8 WebP");
  }
  return { width: view.getUint16(26, true) & 16383, height: view.getUint16(28, true) & 16383 };
}

async function decodeTexture(name, bytes, webp) {
  const blob = new Blob([bytes], { type: webp ? "image/webp" : "image/png" });
  try {
    return await createImageBitmap(blob, { premultiplyAlpha: "none", colorSpaceConversion: "none" });
  } catch {
    // Missing API or options. WebGL applies the same rules to <img> through its UNPACK settings.
  }
  const url = URL.createObjectURL(blob);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    return image;
  } catch {
    throw new Error(`${name} ${webp ? "WebP" : "PNG"} could not be decoded`);
  } finally {
    URL.revokeObjectURL(url);
  }
}

function closeImages(sources) {
  for (const source of sources) source?.image?.close?.();
}

function activeInputs(count, get) {
  const inputs = new Map();
  for (let index = 0; index < count; index++) {
    const info = get(index);
    if (info && !info.name.startsWith("gl_")) inputs.set(info.name, info);
  }
  return inputs;
}

function requireInputs(label, inputs, names, typeOf, expected) {
  for (const name of names) {
    const info = inputs.get(name);
    if (!info) throw new Error(`${label} ${name} is missing or unused`);
    if (info.type !== typeOf(name) || info.size !== 1) {
      throw new Error(`${label} ${name} has the wrong type, expected ${expected}`);
    }
  }
  for (const name of inputs.keys()) {
    if (!names.includes(name)) throw new Error(`unexpected ${label} ${name}, the host cannot supply it`);
  }
}

// Reports lines as they appear in the source file, without the prepended prefix.
function shaderLog(log) {
  const text = (log ?? "").replace(/\0/g, "").trim();
  if (!text) return "no details from the driver";
  return text.replace(/\b0:(\d+)/g, (_, line) => `line ${Math.max(1, line - PREFIX_LINES)}`);
}
