// Sunskip as a perspective diorama: the optional 3D proof in docs/roadmap.md, section 6.
// It takes the place of platform/web/renderer.mjs and draws the same live packets. The backdrop
// becomes a textured mesh, sprites stand inside it, and the HUD stays flat on the near plane.
//
// The mesh is stored nearest part first, so only the depth buffer can put it in order. To see that,
// switch the test off from the page. draw() never touches depth state, so it stays off:
//
//   document.querySelector("canvas").getContext("webgl2").disable(WebGL2RenderingContext.DEPTH_TEST)
//
// From the next frame the night sky and sea paint over the whole box and only packets remain.
// enable() brings it back.

import dioramaFrag from "./diorama.frag" with { type: "text" };
import meshVert from "./mesh.vert" with { type: "text" };
import packetVert from "./packet.vert" with { type: "text" };

const TICK_WORD = 1, COUNT_WORD = 32, PACKET_START = 40, PACKET_WORDS = 12, MAX_PACKETS = 1024;
const STAGE_WIDTH = 960, STAGE_HEIGHT = 540;
const ATLAS_WIDTH = 512, ATLAS_HEIGHT = 256;

// One world unit is one atlas pixel. The sandpiper runs at z = 0 with its feet at y = 0, and +z is
// nearer. Each layer is enlarged with distance as seen from (0, EYE_Y, EYE_Z), so the layers line up
// like the painting they came from. The camera hangs higher and sways, which pulls them apart.
const FEET = 147; // the stage row of the ground line
const EYE_Y = 40, EYE_Z = 620;
const RAKE = 276; // the sand climbs toward the water like a raked theatre stage
const FRONT_Z = 56, BIRDS_Z = -128, HEADLAND_Z = -136, SKY_Z = -150;
const SKY_TOP = 41; // the backdrop row where the box's roof meets the sky
const WATERLINE = -27;

const DISTANCE = 620, TARGET_Y = 30, PITCH = 0.165, NEAR = 60, FAR = 5000;
const ZOOM = 0.86; // stage pixels per world unit at z = 0
const DROP = -0.18; // moves the box down the screen and leaves the scores a strip of night

const ART = 0, PAINT = 1, GOLD = 2, SEA = 3, LIGHT = 4, CAST = 5, HUD = 6;
const VERTEX_FLOATS = 10; // position, texel, colour, kind, sway
const SCENE_FLOATS = 24; // the Scene block below

/// Where a stage pixel goes at depth `z`.
function place(x, row, z) {
  const k = 1 - z / EYE_Z;
  return [(x - 160) * k, EYE_Y + (FEET - row - EYE_Y) * k, z];
}

const glsl = (value) => value.toFixed(4);
const HEADER = `#version 300 es
precision highp float;
precision highp int;
layout(std140) uniform Scene {
  mat4 uView;
  vec4 uFit;    // stage to framebuffer: scale, then offset
  vec4 uCamera; // position, then a phase that wraps at a full turn
};
vec4 onStage(vec4 p) { return vec4(p.xy * uFit.xy + p.w * uFit.zw, p.zw); }
const int ART = ${ART}, PAINT = ${PAINT}, GOLD = ${GOLD}, SEA = ${SEA}, LIGHT = ${LIGHT}, CAST = ${CAST}, HUD = ${HUD};
const float FEET = ${glsl(FEET)}, EYE_Y = ${glsl(EYE_Y)}, EYE_Z = ${glsl(EYE_Z)};
const float RAKE = ${glsl(RAKE)}, BIRDS_Z = ${glsl(BIRDS_Z)};
const vec3 SUN = vec3(${place(266, 91, SKY_Z + 10).map(glsl)});
#line 1
`;

/// Every triangle of the box and its surroundings, nearest first.
function buildDiorama() {
  const WHITE = 0xffffff;
  const vertices = [];
  // Corners run top left, top right, bottom left, bottom right, and so do lists of the rest.
  function quad(corners, kind, colors, texels, sway) {
    for (const i of [0, 1, 2, 2, 1, 3]) {
      const color = Array.isArray(colors) ? colors[i] : colors;
      vertices.push(...corners[i], ...(texels?.[i] ?? [0, 0]),
        (color >> 16) / 255, (color >> 8 & 255) / 255, (color & 255) / 255, kind, sway?.[i] ?? 0);
    }
  }
  // An upright piece of the backdrop. `source` maps a stage column to an atlas column.
  function card(left, right, top, bottom, z, colors, source = (x) => x) {
    const corners = [[left, top], [right, top], [left, bottom], [right, bottom]];
    quad(corners.map(([x, row]) => place(x, row, z)), ART, colors, corners.map(([x, row]) => [source(x), row]));
  }
  // Four mitred sides between two rectangles, each [left, right, top, bottom, z] in world units.
  function ring(a, b, kind, color) {
    const [from, to] = [a, b].map(([l, r, t, u, z]) => [[l, t, z], [r, t, z], [r, u, z], [l, u, z]]);
    for (let i = 0; i < 4; i++) quad([from[i], from[(i + 1) % 4], to[i], to[(i + 1) % 4]], kind, color);
  }

  // Two paper swells hold the box up. Each has a gilded crest.
  for (const [z, height, shift, top] of [[FRONT_Z + 34, 5, 0, 0x1c5f86], [FRONT_Z + 16, 6, 2.4, 0x2b8fa3]]) {
    const crest = (x) => WATERLINE - 3 + height * (1 - (x / 200) ** 2) + 2.2 * Math.sin(x * 0.085 + shift);
    for (let x = -200; x < 200; x += 5) {
      const a = crest(x), b = crest(x + 5), foot = WATERLINE - 14;
      quad([[x, a + 1, z], [x + 5, b + 1, z], [x, a, z], [x + 5, b, z]], LIGHT, 0xf2c27a, null, [1, 1, 1, 1]);
      quad([[x, a, z], [x + 5, b, z], [x, foot, z], [x + 5, foot, z]], LIGHT, [top, top, 0x0c1838, 0x0c1838], null, [1, 1, 0, 0]);
    }
  }

  // The frame, from its outer edge in to the opening. Its walls, outside and in, run back to the sky.
  const [left, high] = place(8, 24, FRONT_Z), [right, low] = place(312, 171, FRONT_Z);
  const [backLeft, backHigh] = place(0, SKY_TOP, SKY_Z), [backRight, backLow] = place(320, 150, SKY_Z);
  const back = [backLeft, backRight, backHigh, backLow, SKY_Z];
  const rims = [[12, -4], [10, 3], [8.5, 0], [3, 0], [1.8, 2], [0, -5]]
    .map(([grow, z]) => [left - grow, right + grow, high + grow, low - grow, FRONT_Z + z]);
  [[GOLD, 0xd9983f], [GOLD, 0xc07f35], [PAINT, 0xf0686a], [GOLD, 0xd9983f], [GOLD, 0xc07f35]]
    .forEach((finish, i) => ring(rims[i], rims[i + 1], ...finish));
  ring(rims[0], back, PAINT, 0x3a2160);
  ring(rims[5], back, PAINT, 0x6a3580);

  // The beach is one raked plane. It darkens toward the walls and under the frame.
  function ground(side, row) {
    const k = RAKE / (RAKE - (FEET - row));
    return [side * 160 * k, EYE_Y + (FEET - row - EYE_Y) * k, EYE_Z * (1 - k)];
  }
  const shade = ([side, row]) => Math.abs(side) === 1 ? 0xb58fa8 : row === 171 ? 0xd8b4b4 : WHITE;
  const rows = [171, 164, 150, 138, 128, 119];
  for (let i = 1; i < rows.length; i++) {
    for (const [a, b] of [[-1, -0.8], [-0.8, 0.8], [0.8, 1]]) {
      const spots = [[a, rows[i]], [b, rows[i]], [a, rows[i - 1]], [b, rows[i - 1]]];
      const corners = spots.map((spot) => ground(...spot));
      quad(corners, ART, spots.map(shade), corners.map(([x], j) => [160 + x * 0.9, spots[j][1]]));
    }
  }

  // The painted sea, cut into paper waves. Each one runs on behind the next.
  for (const [row, z, shift] of [[117.5, -78, 0], [114, -91, 2], [110.5, -104, 4], [107, -118, 1]]) {
    const crest = (x) => row + 0.9 * Math.sin(x * 0.11 + shift) + 0.5 * Math.sin(x * 0.23 + shift);
    for (let x = 0; x < 320; x += 5) {
      const texels = [[x, crest(x)], [x + 5, crest(x + 5)], [x, row + 13], [x + 5, row + 13]];
      const corners = texels.map(([u, v]) => place(u, v, z)), edge = corners.slice(0, 2);
      quad([...edge.map(([u, v]) => [u, v + 0.8, z]), ...edge], LIGHT, 0x9fe0dc, null, [0.7, 0.7, 0.7, 0.7]);
      quad(corners, ART, [WHITE, WHITE, 0x6f78a8, 0x6f78a8], texels, [0.7, 0.7, 0, 0]);
    }
  }

  // The lighthouse, cottage and headland, cut out along their painted outlines.
  for (const [x0, x1, top, bottom] of [
    [32, 34, 65, 66], [31, 35, 66, 67], [30, 36, 67, 68], [31, 35, 68, 70], [30, 36, 70, 77], [29, 37, 77, 85],
    [28, 38, 85, 92], [15, 21, 84, 85], [14, 22, 85, 86], [13, 24, 86, 87], [14, 23, 87, 90],
  ]) card(x0, x1, top, bottom, HEADLAND_Z + 1, WHITE);
  const ridge = [[0, 90.5], [12, 87.5], [24, 90.5], [44, 92.5], [58, 98.5], [76, 102.5], [96, 106.5]];
  for (let i = 1; i < ridge.length; i++) {
    const outline = [ridge[i - 1], ridge[i], [ridge[i - 1][0], 111], [ridge[i][0], 111]];
    quad(outline.map(([x, row]) => place(x, row, HEADLAND_Z)), ART, WHITE, outline);
  }

  // Behind the headland the sky mirrors its other side, or the painted lighthouse would show twice.
  const dusk = [0xc4b4e4, 0xc4b4e4, WHITE, WHITE];
  card(100, 320, SKY_TOP, 111, SKY_Z, dusk);
  card(0, 100, SKY_TOP, 111, SKY_Z, dusk, (x) => 200 - x);

  // Outside: a few stars, the night, and the sea it lies on.
  const side = 6000, end = -4000, star = end + 50;
  for (let i = 1; i <= 140; i++) {
    const x = (i * 0.618 % 1 - 0.5) * 5200, y = 130 + (i * 0.7549 % 1) ** 1.5 * 2600, r = 4 + i * 0.4142 % 1 * 7;
    quad([[x, y + r, star], [x + r, y, star], [x - r, y, star], [x, y - r, star]], LIGHT, i % 4 ? 0xb9a8ec : 0xfff1d6);
  }
  for (const [top, bottom, above, below] of [[700, WATERLINE, 0x120f33, 0x3b2560], [5000, 700, 0x070818, 0x120f33]]) {
    quad([[-side, top, end], [side, top, end], [-side, bottom, end], [side, bottom, end]], LIGHT, [above, above, below, below]);
  }
  quad([[-side, WATERLINE, end], [side, WATERLINE, end], [-side, WATERLINE, 580], [side, WATERLINE, 580]], SEA, 0x33235c);
  return new Float32Array(vertices);
}

export function createRenderer(canvas, { installed = false, sprites = false } = {}) {
  if (!sprites) throw new Error("the perspective renderer draws only Sunskip's sprites");
  const gl = canvas.getContext("webgl2", { alpha: false, antialias: true, depth: true, stencil: false });
  if (!gl) throw new Error("WebGL 2 is not available");

  const scene = new Float32Array(SCENE_FLOATS);
  let current = null; // the committed GL objects
  let generation = 0; // counts lost contexts
  let destroyed = false;
  let bufferWidth = -1, bufferHeight = -1;

  function onContextLost(event) {
    event.preventDefault(); // Lets the browser restore it. The next prepare() rebuilds everything.
    generation++;
    current = null;
  }
  canvas.addEventListener("webglcontextlost", onContextLost);

  function assertUsable(expected) {
    if (destroyed) throw new Error("renderer was destroyed");
    if (gl.isContextLost()) throw new Error("WebGL context is lost");
    if (expected !== generation) throw new Error("WebGL context was lost while preparing");
  }

  function release(objects) {
    for (const [kind, object] of objects.owned) gl[`delete${kind}`](object);
  }

  function link(objects, name, vertex, attributes) {
    const program = gl.createProgram();
    objects.owned.push(["Program", program]);
    const sources = [[`${name}.vert`, gl.VERTEX_SHADER, vertex], ["diorama.frag", gl.FRAGMENT_SHADER, dioramaFrag]];
    const shaders = sources.map(([file, type, source]) => {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, HEADER + source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
      gl.deleteShader(shader); // stays alive until the program goes
      return [file, shader];
    });
    attributes.forEach((attribute, location) => gl.bindAttribLocation(program, location, attribute));
    gl.linkProgram(program);
    return { program, name, shaders };
  }

  function linked({ program, name, shaders }) {
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const broken = shaders.find(([, shader]) => !gl.getShaderParameter(shader, gl.COMPILE_STATUS));
      throw new Error(broken ? `${broken[0]} failed to compile: ${gl.getShaderInfoLog(broken[1])}`
        : `${name}.vert and diorama.frag failed to link: ${gl.getProgramInfoLog(program)}`);
    }
    gl.uniformBlockBinding(program, gl.getUniformBlockIndex(program, "Scene"), 0); // uAtlas starts at unit 0
    return program;
  }

  /// Fills `objects`. Whatever it made before an error is in `objects.owned`.
  function build(objects, image) {
    function make(kind) {
      const object = gl[`create${kind}`]();
      objects.owned.push([kind, object]);
      return object;
    }
    const mesh = buildDiorama();
    objects.vertexCount = mesh.length / VERTEX_FLOATS;
    gl.bindVertexArray(objects.mesh = make("VertexArray"));
    gl.bindBuffer(gl.ARRAY_BUFFER, make("Buffer"));
    gl.bufferData(gl.ARRAY_BUFFER, mesh, gl.STATIC_DRAW);
    for (const [location, size, offset] of [[0, 3, 0], [1, 2, 3], [2, 3, 5], [3, 2, 8]]) {
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, size, gl.FLOAT, false, VERTEX_FLOATS * 4, offset * 4);
    }

    gl.bindVertexArray(objects.packets = make("VertexArray"));
    gl.bindBuffer(gl.ARRAY_BUFFER, objects.packetBuffer = make("Buffer"));
    gl.bufferData(gl.ARRAY_BUFFER, MAX_PACKETS * PACKET_WORDS * 4, gl.STREAM_DRAW);
    for (let location = 0; location < 3; location++) {
      gl.enableVertexAttribArray(location);
      gl.vertexAttribIPointer(location, 4, gl.UNSIGNED_INT, PACKET_WORDS * 4, location * 16);
      gl.vertexAttribDivisor(location, 1);
    }

    gl.bindBuffer(gl.UNIFORM_BUFFER, objects.scene = make("Buffer"));
    gl.bufferData(gl.UNIFORM_BUFFER, scene.byteLength, gl.DYNAMIC_DRAW);

    gl.bindTexture(gl.TEXTURE_2D, objects.atlas = make("Texture"));
    for (const name of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, name, gl.LINEAR);
    for (const name of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, name, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, image);
  }

  /// Loads `manifest.atlas` and builds the rest here. The manifest's 2D shaders are not used.
  async function prepare(manifest) {
    const epoch = generation;
    assertUsable(epoch);
    const objects = { owned: [] };
    let image;
    try {
      // Let the driver link both programs while the browser decodes the atlas.
      const mesh = link(objects, "mesh", meshVert, ["aPosition", "aTexel", "aColor", "aTraits"]);
      const sprites = link(objects, "packet", packetVert, ["aRect", "aSource", "aStyle"]);
      image = await loadAtlas(manifest.atlas, installed);
      assertUsable(epoch);
      objects.meshProgram = linked(mesh);
      objects.packetProgram = linked(sprites);
      build(objects, image);
    } catch (error) {
      release(objects);
      throw gl.isContextLost() ? new Error("WebGL context is lost") : error;
    } finally {
      image?.close();
    }
    return {
      commit() {
        try {
          assertUsable(epoch);
        } catch (error) {
          release(objects);
          throw error;
        }
        if (current) release(current);
        current = objects;
        gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, objects.scene);
        gl.bindBuffer(gl.ARRAY_BUFFER, objects.packetBuffer);
        gl.bindTexture(gl.TEXTURE_2D, objects.atlas);
        gl.enable(gl.DEPTH_TEST);
        gl.depthFunc(gl.LEQUAL);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        bufferWidth = -1; // a restored context has forgotten its viewport
      },
    };
  }

  // The scene fills the canvas. The 960 x 540 stage sits in the middle, on whole pixels.
  function fit() {
    bufferWidth = gl.drawingBufferWidth;
    bufferHeight = gl.drawingBufferHeight;
    const width = Math.max(1, Math.min(bufferWidth, Math.floor(bufferHeight * STAGE_WIDTH / STAGE_HEIGHT)));
    const height = Math.max(1, Math.min(bufferHeight, Math.floor(bufferWidth * STAGE_HEIGHT / STAGE_WIDTH)));
    const left = (bufferWidth - width) >> 1, top = (bufferHeight - height) >> 1;
    scene[16] = width / bufferWidth;
    scene[17] = height / bufferHeight;
    scene[18] = (2 * left + width) / bufferWidth - 1;
    scene[19] = 1 - (2 * top + height) / bufferHeight;
    gl.viewport(0, 0, bufferWidth, bufferHeight);
  }

  // Writes the camera for this tick: a slow sway around the middle of the box.
  function aim(tick) {
    const phase = tick * 0.01 % (2 * Math.PI);
    const yaw = 0.075 * Math.sin(phase), pitch = PITCH + 0.01 * Math.sin(2 * phase + 1);
    const sinYaw = Math.sin(yaw), cosYaw = Math.cos(yaw), sinPitch = Math.sin(pitch), cosPitch = Math.cos(pitch);
    const backX = sinYaw * cosPitch, backZ = cosYaw * cosPitch; // toward the camera, with sinPitch as y
    const scaleX = ZOOM * DISTANCE / 160, scaleY = ZOOM * DISTANCE / 90;
    const depth = DISTANCE + sinPitch * TARGET_Y, squash = (FAR + NEAR) / (FAR - NEAR);
    // Columns of projection times view. Clip w is the distance in front of the camera.
    scene[0] = cosYaw * scaleX;
    scene[1] = -sinYaw * sinPitch * scaleY - DROP * backX;
    scene[2] = -squash * backX;
    scene[3] = -backX;
    scene[5] = cosPitch * scaleY - DROP * sinPitch;
    scene[6] = -squash * sinPitch;
    scene[7] = -sinPitch;
    scene[8] = -sinYaw * scaleX;
    scene[9] = -cosYaw * sinPitch * scaleY - DROP * backZ;
    scene[10] = -squash * backZ;
    scene[11] = -backZ;
    scene[13] = -cosPitch * TARGET_Y * scaleY + DROP * depth;
    scene[14] = squash * depth - 2 * FAR * NEAR / (FAR - NEAR);
    scene[15] = depth;
    scene[20] = backX * DISTANCE;
    scene[21] = TARGET_Y + sinPitch * DISTANCE;
    scene[22] = backZ * DISTANCE;
    scene[23] = phase;
  }

  function draw(output) {
    if (gl.isContextLost()) throw new Error("WebGL context is lost");
    if (current === null) throw new Error("no renderer revision is active");
    const count = output[COUNT_WORD];
    if (!(count >= 1 && count <= MAX_PACKETS && PACKET_START + count * PACKET_WORDS <= output.length)) {
      throw new RangeError("invalid draw packet count");
    }
    if (gl.drawingBufferWidth !== bufferWidth || gl.drawingBufferHeight !== bufferHeight) fit();
    aim(output[TICK_WORD]);
    gl.bufferSubData(gl.UNIFORM_BUFFER, 0, scene);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, output, PACKET_START, count * PACKET_WORDS);
    // Opaque triangles write depth. The translucent sprites test against them in Blood's draw order.
    gl.disable(gl.BLEND);
    gl.depthMask(true);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.useProgram(current.meshProgram);
    gl.bindVertexArray(current.mesh);
    gl.drawArrays(gl.TRIANGLES, 0, current.vertexCount);
    gl.enable(gl.BLEND);
    gl.depthMask(false);
    gl.useProgram(current.packetProgram);
    gl.bindVertexArray(current.packets);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
  }

  /// Leaves the context alive, so a new renderer can be created on the same canvas.
  function destroy() {
    if (destroyed) return;
    destroyed = true;
    canvas.removeEventListener("webglcontextlost", onContextLost);
    if (current) release(current);
    current = null;
  }

  return { prepare, draw, destroy };
}

async function loadAtlas(address, installed) {
  if (typeof address !== "string") throw new Error("manifest has no atlas URL");
  const url = new URL(address, location.href);
  if (installed && url.protocol !== "blob:") throw new Error("atlas must be a blob URL");
  if (!installed && url.origin !== location.origin) throw new Error("atlas must be a same-origin URL");
  const response = await fetch(url, { redirect: "error" });
  if (!response.ok) throw new Error(`atlas download failed with HTTP ${response.status}`);
  const options = { premultiplyAlpha: "premultiply", colorSpaceConversion: "none" };
  const image = await createImageBitmap(await response.blob(), options)
    .catch((error) => { throw new Error(`atlas could not be decoded: ${error.message}`); });
  const { width, height } = image;
  if (width === ATLAS_WIDTH && height === ATLAS_HEIGHT) return image;
  image.close(); // which also forgets its size
  throw new Error(`atlas is ${width}x${height}, expected ${ATLAS_WIDTH}x${ATLAS_HEIGHT}`);
}
