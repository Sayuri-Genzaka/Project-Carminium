(function () {
  'use strict';

  // 移植自 AMLL（Apple Music-like Lyrics）的 MeshGradientRenderer：
  //   https://github.com/amll-dev/applemusic-like-lyrics
  //   Copyright (C) SteveXMH 及 AMLL 贡献者
  //   以 GNU Affero General Public License v3.0（AGPL-3.0-only）许可发布
  //
  // 封面缩成 32×32 做对比度 / 饱和度增强再模糊，作为纹理喂给双三次 Hermite 网格，
  // 控制点预设把纹理 UV 拉成流动的形变，再叠时间旋转、低频推拉和暗角，
  // 就是 Apple Music 那套动态渐变背景。算法、控制点预设与着色器保持原样，
  // 只把 gl-matrix 换成本文件里的最小矩阵实现。

  var COVER_SIZE = 32;

  // ── gl-matrix 最小实现（只保留网格渲染用到的部分，语义与 gl-matrix 一致）──
  function mat4Transpose(out, a) {
    if (out === a) {
      var a01 = a[1], a02 = a[2], a03 = a[3];
      var a12 = a[6], a13 = a[7], a23 = a[11];
      out[1] = a[4]; out[2] = a[8]; out[3] = a[12];
      out[4] = a01; out[6] = a[9]; out[7] = a[13];
      out[8] = a02; out[9] = a12; out[11] = a[14];
      out[12] = a03; out[13] = a13; out[14] = a23;
      return out;
    }
    out[0] = a[0]; out[1] = a[4]; out[2] = a[8]; out[3] = a[12];
    out[4] = a[1]; out[5] = a[5]; out[6] = a[9]; out[7] = a[13];
    out[8] = a[2]; out[9] = a[6]; out[10] = a[10]; out[11] = a[14];
    out[12] = a[3]; out[13] = a[7]; out[14] = a[11]; out[15] = a[15];
    return out;
  }

  function mat4Multiply(out, a, b) {
    var a00 = a[0], a01 = a[1], a02 = a[2], a03 = a[3];
    var a10 = a[4], a11 = a[5], a12 = a[6], a13 = a[7];
    var a20 = a[8], a21 = a[9], a22 = a[10], a23 = a[11];
    var a30 = a[12], a31 = a[13], a32 = a[14], a33 = a[15];

    var b0 = b[0], b1 = b[1], b2 = b[2], b3 = b[3];
    out[0] = b0 * a00 + b1 * a10 + b2 * a20 + b3 * a30;
    out[1] = b0 * a01 + b1 * a11 + b2 * a21 + b3 * a31;
    out[2] = b0 * a02 + b1 * a12 + b2 * a22 + b3 * a32;
    out[3] = b0 * a03 + b1 * a13 + b2 * a23 + b3 * a33;

    b0 = b[4]; b1 = b[5]; b2 = b[6]; b3 = b[7];
    out[4] = b0 * a00 + b1 * a10 + b2 * a20 + b3 * a30;
    out[5] = b0 * a01 + b1 * a11 + b2 * a21 + b3 * a31;
    out[6] = b0 * a02 + b1 * a12 + b2 * a22 + b3 * a32;
    out[7] = b0 * a03 + b1 * a13 + b2 * a23 + b3 * a33;

    b0 = b[8]; b1 = b[9]; b2 = b[10]; b3 = b[11];
    out[8] = b0 * a00 + b1 * a10 + b2 * a20 + b3 * a30;
    out[9] = b0 * a01 + b1 * a11 + b2 * a21 + b3 * a31;
    out[10] = b0 * a02 + b1 * a12 + b2 * a22 + b3 * a32;
    out[11] = b0 * a03 + b1 * a13 + b2 * a23 + b3 * a33;

    b0 = b[12]; b1 = b[13]; b2 = b[14]; b3 = b[15];
    out[12] = b0 * a00 + b1 * a10 + b2 * a20 + b3 * a30;
    out[13] = b0 * a01 + b1 * a11 + b2 * a21 + b3 * a31;
    out[14] = b0 * a02 + b1 * a12 + b2 * a22 + b3 * a32;
    out[15] = b0 * a03 + b1 * a13 + b2 * a23 + b3 * a33;
    return out;
  }

  function vec4TransformMat4(out, a, m) {
    var x = a[0], y = a[1], z = a[2], w = a[3];
    out[0] = m[0] * x + m[4] * y + m[8] * z + m[12] * w;
    out[1] = m[1] * x + m[5] * y + m[9] * z + m[13] * w;
    out[2] = m[2] * x + m[6] * y + m[10] * z + m[14] * w;
    out[3] = m[3] * x + m[7] * y + m[11] * z + m[15] * w;
    return out;
  }

  function clamp01(x) {
    return Math.min(1, Math.max(0, x));
  }

  function easeInOutSine(x) {
    return -(Math.cos(Math.PI * x) - 1) / 2;
  }

  function createOffscreenCanvas(width, height) {
    if (typeof OffscreenCanvas !== 'undefined') {
      return new OffscreenCanvas(width, height);
    }
    var canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    return canvas;
  }

  function loadImage(imageUrl) {
    return new Promise(function (resolve, reject) {
      var img = document.createElement('img');
      img.onload = function () { resolve(img); };
      img.onerror = reject;
      img.src = imageUrl;
      img.crossOrigin = 'anonymous';
      img.loading = 'eager';
    });
  }

  // ── 着色器 ──────────────────────────────────────────────────────────
  var MESH_VERT_SHADER = [
    'precision mediump float;',
    '',
    'attribute vec2 a_pos;',
    'attribute vec3 a_color;',
    'attribute vec2 a_uv;',
    'varying vec3 v_color;',
    'varying vec2 v_uv;',
    '',
    'uniform float u_aspect;',
    '',
    'void main() {',
    '    v_color = a_color;',
    '    v_uv = a_uv;',
    '    vec2 pos = a_pos;',
    '    if (u_aspect > 1.0) {',
    '        pos.y *= u_aspect;',
    '    } else {',
    '        pos.x /= u_aspect;',
    '    }',
    '    gl_Position = vec4(pos, 0.0, 1.0);',
    '}',
  ].join('\n');

  var MESH_FRAG_SHADER = [
    'precision mediump float;',
    '',
    'varying vec3 v_color;',
    'varying vec2 v_uv;',
    'uniform sampler2D u_texture;',
    'uniform float u_volume;',
    'uniform float u_alpha;',
    'uniform float u_sinAngle;',
    'uniform float u_cosAngle;',
    '',
    '// 预计算常量',
    'const float INV_255 = 1.0 / 255.0;',
    'const float HALF_INV_255 = 0.5 / 255.0;',
    'const float GRADIENT_NOISE_A = 52.9829189;',
    'const vec2 GRADIENT_NOISE_B = vec2(0.06711056, 0.00583715);',
    '',
    'float gradientNoise(in vec2 uv) {',
    '    return fract(GRADIENT_NOISE_A * fract(dot(uv, GRADIENT_NOISE_B)));',
    '}',
    '',
    'void main() {',
    '    float volumeEffect = u_volume * 2.0;',
    '',
    '    float dither = INV_255 * gradientNoise(gl_FragCoord.xy) - HALF_INV_255;',
    '',
    '    vec2 centeredUV = v_uv - vec2(0.2);',
    '',
    '    vec2 rotatedUV = vec2(',
    '        u_cosAngle * centeredUV.x - u_sinAngle * centeredUV.y,',
    '        u_sinAngle * centeredUV.x + u_cosAngle * centeredUV.y',
    '    );',
    '',
    '    vec2 finalUV = rotatedUV * max(0.001, 1.0 - volumeEffect) + vec2(0.5);',
    '',
    '    vec4 result = texture2D(u_texture, finalUV);',
    '',
    '    float alphaVolumeFactor = u_alpha * max(0.5, 1.0 - u_volume * 0.5);',
    '    result.rgb *= v_color * alphaVolumeFactor;',
    '    result.a *= alphaVolumeFactor;',
    '',
    '    result.rgb += vec3(dither);',
    '',
    '    float dist = distance(v_uv, vec2(0.5));',
    '    float vignette = smoothstep(0.8, 0.3, dist);',
    '    float mask = 0.6 + vignette * 0.4;',
    '    result.rgb *= mask;',
    '',
    '    gl_FragColor = result;',
    '}',
  ].join('\n');

  var QUAD_VERT_SHADER = [
    'attribute vec2 a_pos;',
    'varying vec2 v_uv;',
    'void main() {',
    '    gl_Position = vec4(a_pos, 0.0, 1.0);',
    '    v_uv = a_pos * 0.5 + 0.5;',
    '}',
  ].join('\n');

  var QUAD_FRAG_SHADER = [
    'precision mediump float;',
    'varying vec2 v_uv;',
    'uniform sampler2D u_texture;',
    'uniform float u_alpha;',
    'void main() {',
    '    vec4 color = texture2D(u_texture, v_uv);',
    '    gl_FragColor = vec4(color.rgb, color.a * u_alpha);',
    '}',
  ].join('\n');

  // ── 着色器程序封装 ──────────────────────────────────────────────────
  class GLProgram {
    constructor(gl, vertexShaderSource, fragmentShaderSource, label) {
      this.gl = gl;
      this.label = label || 'unknown';
      this.uniformLocations = new Map();
      this.notFoundUniforms = new Set();
      var vertexShader = this.createShader(gl.VERTEX_SHADER, vertexShaderSource);
      var fragmentShader;
      try {
        fragmentShader = this.createShader(gl.FRAGMENT_SHADER, fragmentShaderSource);
        this.program = this.createProgram(vertexShader, fragmentShader);
      } catch (error) {
        gl.deleteShader(vertexShader);
        if (fragmentShader) gl.deleteShader(fragmentShader);
        throw error;
      }
      this.vertexShader = vertexShader;
      this.fragmentShader = fragmentShader;

      var num = gl.getProgramParameter(this.program, gl.ACTIVE_ATTRIBUTES);
      var attrs = {};
      for (var i = 0; i < num; i++) {
        var info = gl.getActiveAttrib(this.program, i);
        if (!info) continue;
        var location = gl.getAttribLocation(this.program, info.name);
        if (location === -1) continue;
        attrs[info.name] = location;
      }
      this.attrs = attrs;
    }

    createShader(type, source) {
      var gl = this.gl;
      var shader = gl.createShader(type);
      if (!shader) throw new Error('Failed to create shader');
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        var error = new Error(
          'Failed to compile shader for type ' + type + ' "' + this.label + '": ' +
          gl.getShaderInfoLog(shader)
        );
        gl.deleteShader(shader);
        throw error;
      }
      return shader;
    }

    createProgram(vertexShader, fragmentShader) {
      var gl = this.gl;
      var program = gl.createProgram();
      if (!program) throw new Error('Failed to create program');
      gl.attachShader(program, vertexShader);
      gl.attachShader(program, fragmentShader);
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        var errLog = gl.getProgramInfoLog(program);
        gl.deleteProgram(program);
        throw new Error('Failed to link program "' + this.label + '": ' + errLog);
      }
      return program;
    }

    use() {
      this.gl.useProgram(this.program);
    }

    getUniformLocation(name) {
      var location = this.uniformLocations.get(name);
      if (location === undefined) {
        location = this.gl.getUniformLocation(this.program, name);
        this.uniformLocations.set(name, location);
      }
      if (location === null && !this.notFoundUniforms.has(name)) {
        this.notFoundUniforms.add(name);
        console.warn('Failed to get uniform location for program "' + this.label + '": ' + name);
      }
      return location;
    }

    setUniform1f(name, value) {
      var location = this.getUniformLocation(name);
      if (location !== null) this.gl.uniform1f(location, value);
    }

    setUniform1i(name, value) {
      var location = this.getUniformLocation(name);
      if (location !== null) this.gl.uniform1i(location, value);
    }

    dispose() {
      var gl = this.gl;
      gl.deleteShader(this.vertexShader);
      gl.deleteShader(this.fragmentShader);
      gl.deleteProgram(this.program);
      this.uniformLocations.clear();
    }
  }

  // ── 控制点预设与生成 ────────────────────────────────────────────────
  function p(cx, cy, x, y, ur, vr, up, vp) {
    if (ur === undefined) ur = 0;
    if (vr === undefined) vr = 0;
    if (up === undefined) up = 1;
    if (vp === undefined) vp = 1;
    return Object.freeze({ cx: cx, cy: cy, x: x, y: y, ur: ur, vr: vr, up: up, vp: vp });
  }

  function preset(width, height, conf) {
    return Object.freeze({ width: width, height: height, conf: conf });
  }

  var CONTROL_POINT_PRESETS = [
    preset(5, 5, [
      p(0, 0, -1, -1, 0, 0, 1, 1),
      p(1, 0, -0.5, -1, 0, 0, 1, 1),
      p(2, 0, 0, -1, 0, 0, 1, 1),
      p(3, 0, 0.5, -1, 0, 0, 1, 1),
      p(4, 0, 1, -1, 0, 0, 1, 1),
      p(0, 1, -1, -0.5, 0, 0, 1, 1),
      p(1, 1, -0.5, -0.5, 0, 0, 1, 1),
      p(2, 1, -0.0052029684413368305, -0.6131420587090777, 0, 0, 1, 1),
      p(3, 1, 0.5884227308309977, -0.3990805107556692, 0, 0, 1, 1),
      p(4, 1, 1, -0.5, 0, 0, 1, 1),
      p(0, 2, -1, 0, 0, 0, 1, 1),
      p(1, 2, -0.4210024670505933, -0.11895058380429502, 0, 0, 1, 1),
      p(2, 2, -0.1019613423315412, -0.023812118047224606, 0, -47, 0.629, 0.849),
      p(3, 2, 0.40275125660925437, -0.06345314544600389, 0, 0, 1, 1),
      p(4, 2, 1, 0, 0, 0, 1, 1),
      p(0, 3, -1, 0.5, 0, 0, 1, 1),
      p(1, 3, 0.06801958477287173, 0.5205913248960121, -31, -45, 1, 1),
      p(2, 3, 0.21446469120128908, 0.29331610114301043, 6, -56, 0.566, 1.321),
      p(3, 3, 0.5, 0.5, 0, 0, 1, 1),
      p(4, 3, 1, 0.5, 0, 0, 1, 1),
      p(0, 4, -1, 1, 0, 0, 1, 1),
      p(1, 4, -0.31378372841550195, 1, 0, 0, 1, 1),
      p(2, 4, 0.26153633255328046, 1, 0, 0, 1, 1),
      p(3, 4, 0.5, 1, 0, 0, 1, 1),
      p(4, 4, 1, 1, 0, 0, 1, 1),
    ]),
    preset(4, 4, [
      p(0, 0, -1, -1, 0, 0, 1, 1),
      p(1, 0, -0.33333333333333337, -1, 0, 0, 1, 1),
      p(2, 0, 0.33333333333333326, -1, 0, 0, 1, 1),
      p(3, 0, 1, -1, 0, 0, 1, 1),
      p(0, 1, -1, -0.04495399932657351, 0, 0, 1, 1),
      p(1, 1, -0.24056117520129328, -0.22465999020104, 0, 0, 1, 1),
      p(2, 1, 0.334758885767489, -0.00531297192779423, 0, 0, 1, 1),
      p(3, 1, 0.9989920470678106, -0.3382976020775408, 8, 0, 0.566, 1.792),
      p(0, 2, -1, 0.33333333333333326, 0, 0, 1, 1),
      p(1, 2, -0.3425497314639411, -0.000027501607956947893, 0, 0, 1, 1),
      p(2, 2, 0.3321437945812673, 0.1981776353859399, 0, 0, 1, 1),
      p(3, 2, 1, 0.0766118180296832, 0, 0, 1, 1),
      p(0, 3, -1, 1, 0, 0, 1, 1),
      p(1, 3, -0.33333333333333337, 1, 0, 0, 1, 1),
      p(2, 3, 0.33333333333333326, 1, 0, 0, 1, 1),
      p(3, 3, 1, 1, 0, 0, 1, 1),
    ]),
    preset(4, 4, [
      p(0, 0, -1, -1, 0, 0, 1, 2.075),
      p(1, 0, -0.33333333333333337, -1, 0, 0, 1, 1),
      p(2, 0, 0.33333333333333326, -1, 0, 0, 1, 1),
      p(3, 0, 1, -1, 0, 0, 1, 1),
      p(0, 1, -1, -0.4545779491139603, 0, 0, 1, 1),
      p(1, 1, -0.33333333333333337, -0.33333333333333337, 0, 0, 1, 1),
      p(2, 1, 0.0889403142626457, -0.6025711180694033, -32, 45, 1, 1),
      p(3, 1, 1, -0.33333333333333337, 0, 0, 1, 1),
      p(0, 2, -1, -0.07402408608567845, 1, 0, 1, 0.094),
      p(1, 2, -0.2719422694359541, 0.09775369930903222, 25, -18, 1.321, 0),
      p(2, 2, 0.19877414408395877, 0.4307383294587789, 48, -40, 0.755, 0.975),
      p(3, 2, 1, 0.33333333333333326, -37, 0, 1, 1),
      p(0, 3, -1, 1, 0, 0, 1, 1),
      p(1, 3, -0.33333333333333337, 1, 0, 0, 1, 1),
      p(2, 3, 0.5125850864305672, 1, -20, -18, 0, 1.604),
      p(3, 3, 1, 1, 0, 0, 1, 1),
    ]),
    preset(5, 5, [
      p(0, 0, -1, -1, 0, 0, 1, 1),
      p(1, 0, -0.4501953125, -1, 0, 55, 1, 2.075),
      p(2, 0, 0.1953125, -1, 0, 0, 1, 1),
      p(3, 0, 0.4580078125, -1, 0, -25, 1, 1),
      p(4, 0, 1, -1, 0, 0, 1, 1),
      p(0, 1, -1, -0.2514475377525607, -16, 0, 2.327, 0.943),
      p(1, 1, -0.55859375, -0.6609325945787148, 47, 0, 2.358, 0.377),
      p(2, 1, 0.232421875, -0.5244375756366635, -66, -25, 1.855, 1.164),
      p(3, 1, 0.685546875, -0.3753706470552125, 0, 0, 1, 1),
      p(4, 1, 1, -0.6699125300354287, 0, 0, 1, 1),
      p(0, 2, -1, 0.035910396862284255, 0, 0, 1, 1),
      p(1, 2, -0.4921875, 0.005378616309457018, 90, 23, 1, 1.981),
      p(2, 2, 0.021484375, -0.1365043639066228, 0, 42, 1, 1),
      p(3, 2, 0.4765625, 0.05925822904974043, -30, 0, 1.95, 0.44),
      p(4, 2, 1, 0.251428847823418, 0, 0, 1, 1),
      p(0, 3, -1, 0.6968336464764276, -68, 0, 1, 0.786),
      p(1, 3, -0.6904296875, 0.5890744209958608, -68, 0, 1, 1),
      p(2, 3, 0.1845703125, 0.3879238667654693, 61, 0, 1, 1),
      p(3, 3, 0.60546875, 0.4633553246018661, -47, -59, 0.849, 1.73),
      p(4, 3, 1, 0.6214021886400309, -33, 0, 0.377, 1.604),
      p(0, 4, -1, 1, 0, 0, 1, 1),
      p(1, 4, -0.5, 1, 0, -73, 1, 1),
      p(2, 4, -0.3271484375, 1, 0, -24, 0.314, 2.704),
      p(3, 4, 0.5, 1, 0, 0, 1, 1),
      p(4, 4, 1, 1, 0, 0, 1, 1),
    ]),
    preset(5, 5, [
      p(0, 0, -1, -1),
      p(1, 0, -0.6393, -1, 0, 0, 1, 2.3884),
      p(2, 0, 0, -1),
      p(3, 0, 0.5, -1),
      p(4, 0, 1, -1),
      p(0, 1, -1, -0.2301),
      p(1, 1, -0.6934, -0.331, 0, -0.7188, 1, 1.063),
      p(2, 1, -0.0082, -0.6814, -0.2583, 0, 1.0964, 1),
      p(3, 1, 0.5836, -0.531, 0.7029, 0, 1.5466, 1),
      p(4, 1, 1, -0.6407),
      p(0, 2, -1, 0.2973, 0, 0, 1.8352, 1),
      p(1, 2, -0.4082, 0.0602),
      p(2, 2, -0.1803, -0.3646, -0.2998, 0, 1.1513, 1),
      p(3, 2, 0.477, -0.1027, 0.8903, -0.1882, 1.0807, 0.8551),
      p(4, 2, 1, -0.2973),
      p(0, 3, -1, 0.7628, 0, 0, 2.3868, 1),
      p(1, 3, -0.2525, 0.4814, -0.8406, -1.6199, 1.4093, 1.2215),
      p(2, 3, 0.3607, 0.2814, -1.0713, -0.0529, 1.0025, 0.7611),
      p(3, 3, 0.4885, 0.623, 0, 0.8184, 1, 1.2876),
      p(4, 3, 1, 0.5),
      p(0, 4, -1, 1),
      p(1, 4, -0.4033, 1),
      p(2, 4, 0.2672, 1),
      p(3, 4, 0.5967, 1),
      p(4, 4, 1, 1),
    ]),
    preset(5, 5, [
      p(0, 0, -1, -1),
      p(1, 0, -0.2197, -1),
      p(2, 0, 0.0197, -1),
      p(3, 0, 0.8033, -1),
      p(4, 0, 1, -1),
      p(0, 1, -1, -0.5451),
      p(1, 1, -0.4885, -0.4035, -1.0246, -0.2268, 1.1936, 0.8005),
      p(2, 1, -0.1213, -0.2867, 0, -0.6981, 1, 0.809),
      p(3, 1, 0.3246, -0.5628, 0, -1.2188, 1, 1.044),
      p(4, 1, 1, -0.3292),
      p(0, 2, -1, 0.1416),
      p(1, 2, -0.341, -0.0142, 0, -0.4004, 1, 1.1293),
      p(2, 2, -0.0393, -0.023, 0.2915, -0.373, 1.044, 0.9879),
      p(3, 2, 0.3148, -0.0673, -0.7853, -0.8962, 1.4709, 1.0247),
      p(4, 2, 1, 0.1912),
      p(0, 3, -1, 0.5),
      p(1, 3, -0.2689, 0.2743, 0.3404, -0.5248, 1.0184, 0.4391),
      p(2, 3, 0.0721, 0.269, 0.5302, 0.1244, 0.6723, 0.3225),
      p(3, 3, 0.4148, 0.3894, -0.6977, -0.6783, 0.8094, 0.9247),
      p(4, 3, 1, 0.446),
      p(0, 4, -1, 1),
      p(1, 4, -0.7311, 1),
      p(2, 4, 0.323, 1),
      p(3, 4, 0.6393, 1),
      p(4, 4, 1, 1),
    ]),
  ];

  function randomRange(min, max) {
    return Math.random() * (max - min) + min;
  }

  function smoothstep(edge0, edge1, x) {
    var t = clamp01((x - edge0) / (edge1 - edge0));
    return t * t * (3 - 2 * t);
  }

  function smoothifyControlPoints(conf, w, h, iterations, factor, factorIterationModifier) {
    var grid = [];
    var f = factor;
    var i, j;

    for (j = 0; j < h; j++) {
      grid[j] = [];
      for (i = 0; i < w; i++) {
        grid[j][i] = conf[j * w + i];
      }
    }

    var kernel = [
      [1, 2, 1],
      [2, 4, 2],
      [1, 2, 1],
    ];
    var kernelSum = 16;

    for (var iter = 0; iter < iterations; iter++) {
      var newGrid = [];
      for (j = 0; j < h; j++) {
        newGrid[j] = [];
        for (i = 0; i < w; i++) {
          if (i === 0 || i === w - 1 || j === 0 || j === h - 1) {
            newGrid[j][i] = grid[j][i];
            continue;
          }
          var sumX = 0, sumY = 0, sumUR = 0, sumVR = 0, sumUP = 0, sumVP = 0;
          for (var dj = -1; dj <= 1; dj++) {
            for (var di = -1; di <= 1; di++) {
              var weight = kernel[dj + 1][di + 1];
              var nb = grid[j + dj][i + di];
              sumX += nb.x * weight;
              sumY += nb.y * weight;
              sumUR += nb.ur * weight;
              sumVR += nb.vr * weight;
              sumUP += nb.up * weight;
              sumVP += nb.vp * weight;
            }
          }
          var avgX = sumX / kernelSum;
          var avgY = sumY / kernelSum;
          var avgUR = sumUR / kernelSum;
          var avgVR = sumVR / kernelSum;
          var avgUP = sumUP / kernelSum;
          var avgVP = sumVP / kernelSum;

          var cur = grid[j][i];
          newGrid[j][i] = p(
            i, j,
            cur.x * (1 - f) + avgX * f,
            cur.y * (1 - f) + avgY * f,
            cur.ur * (1 - f) + avgUR * f,
            cur.vr * (1 - f) + avgVR * f,
            cur.up * (1 - f) + avgUP * f,
            cur.vp * (1 - f) + avgVP * f
          );
        }
      }
      grid = newGrid;
      f = clamp01(f + factorIterationModifier);
    }

    for (j = 0; j < h; j++) {
      for (i = 0; i < w; i++) {
        conf[j * w + i] = grid[j][i];
      }
    }
  }

  function fract(x) {
    return x - Math.floor(x);
  }

  function noise(x, y) {
    return fract(Math.sin(x * 12.9898 + y * 78.233) * 43758.5453);
  }

  function smoothNoise(x, y) {
    var x0 = Math.floor(x);
    var y0 = Math.floor(y);
    var x1 = x0 + 1;
    var y1 = y0 + 1;
    var xf = x - x0;
    var yf = y - y0;
    var u = xf * xf * (3 - 2 * xf);
    var v = yf * yf * (3 - 2 * yf);
    var n00 = noise(x0, y0);
    var n10 = noise(x1, y0);
    var n01 = noise(x0, y1);
    var n11 = noise(x1, y1);
    var nx0 = n00 * (1 - u) + n10 * u;
    var nx1 = n01 * (1 - u) + n11 * u;
    return nx0 * (1 - v) + nx1 * v;
  }

  function computeNoiseGradient(perlinFn, x, y, epsilon) {
    var n1 = perlinFn(x + epsilon, y);
    var n2 = perlinFn(x - epsilon, y);
    var n3 = perlinFn(x, y + epsilon);
    var n4 = perlinFn(x, y - epsilon);
    var dx = (n1 - n2) / (2 * epsilon);
    var dy = (n3 - n4) / (2 * epsilon);
    var len = Math.sqrt(dx * dx + dy * dy) || 1;
    return [dx / len, dy / len];
  }

  function generateControlPoints(width, height, variationFraction, normalOffset, blendFactor, smoothIters, smoothFactor, smoothModifier) {
    if (variationFraction === undefined) variationFraction = randomRange(0.4, 0.6);
    if (normalOffset === undefined) normalOffset = randomRange(0.3, 0.6);
    if (blendFactor === undefined) blendFactor = 0.8;
    if (smoothIters === undefined) smoothIters = Math.floor(randomRange(3, 5));
    if (smoothFactor === undefined) smoothFactor = randomRange(0.2, 0.3);
    if (smoothModifier === undefined) smoothModifier = randomRange(-0.1, -0.05);

    var w = width || Math.floor(randomRange(3, 6));
    var h = height || Math.floor(randomRange(3, 6));

    var conf = [];
    var dx = w === 1 ? 0 : 2 / (w - 1);
    var dy = h === 1 ? 0 : 2 / (h - 1);

    for (var j = 0; j < h; j++) {
      for (var i = 0; i < w; i++) {
        var baseX = (w === 1 ? 0 : i / (w - 1)) * 2 - 1;
        var baseY = (h === 1 ? 0 : j / (h - 1)) * 2 - 1;

        var isBorder = i === 0 || i === w - 1 || j === 0 || j === h - 1;
        var pertX = isBorder ? 0 : randomRange(-variationFraction * dx, variationFraction * dx);
        var pertY = isBorder ? 0 : randomRange(-variationFraction * dy, variationFraction * dy);
        var x = baseX + pertX;
        var y = baseY + pertY;

        var ur = isBorder ? 0 : randomRange(-60, 60);
        var vr = isBorder ? 0 : randomRange(-60, 60);
        var up = isBorder ? 1 : randomRange(0.8, 1.2);
        var vp = isBorder ? 1 : randomRange(0.8, 1.2);

        if (!isBorder) {
          var uNorm = (baseX + 1) / 2;
          var vNorm = (baseY + 1) / 2;

          var grad = computeNoiseGradient(smoothNoise, uNorm, vNorm, 0.001);
          var offsetX = grad[0] * normalOffset;
          var offsetY = grad[1] * normalOffset;

          var distToBorder = Math.min(uNorm, 1 - uNorm, vNorm, 1 - vNorm);
          var weight = smoothstep(0, 1.0, distToBorder);
          offsetX *= weight;
          offsetY *= weight;

          x = x * (1 - blendFactor) + (x + offsetX) * blendFactor;
          y = y * (1 - blendFactor) + (y + offsetY) * blendFactor;
        }
        conf.push(p(i, j, x, y, ur, vr, up, vp));
      }
    }

    smoothifyControlPoints(conf, w, h, smoothIters, smoothFactor, smoothModifier);
    return preset(w, h, conf);
  }

  // ── 图片模糊（横向 + 纵向滑动窗口，质量参数 = 重复次数）───────────────
  function blurImage(imageData, radius, quality) {
    var pixels = imageData.data;
    var width = imageData.width;
    var height = imageData.height;

    var rsum, gsum, bsum, asum, x, y, i, pp, p1, p2, yp, yi, yw;
    var wm = width - 1;
    var hm = height - 1;
    var rad1x = radius + 1;
    var divx = radius + rad1x;
    var rad1y = radius + 1;
    var divy = radius + rad1y;
    var div2 = 1 / (divx * divy);

    var r = [];
    var g = [];
    var b = [];
    var a = [];
    var vmin = [];
    var vmax = [];

    while (quality-- > 0) {
      yw = yi = 0;

      for (y = 0; y < height; y++) {
        rsum = pixels[yw] * rad1x;
        gsum = pixels[yw + 1] * rad1x;
        bsum = pixels[yw + 2] * rad1x;
        asum = pixels[yw + 3] * rad1x;

        for (i = 1; i <= radius; i++) {
          pp = yw + ((i > wm ? wm : i) << 2);
          rsum += pixels[pp++];
          gsum += pixels[pp++];
          bsum += pixels[pp++];
          asum += pixels[pp];
        }

        for (x = 0; x < width; x++) {
          r[yi] = rsum;
          g[yi] = gsum;
          b[yi] = bsum;
          a[yi] = asum;

          if (y === 0) {
            vmin[x] = Math.min(x + rad1x, wm) << 2;
            vmax[x] = Math.max(x - radius, 0) << 2;
          }

          p1 = yw + vmin[x];
          p2 = yw + vmax[x];

          rsum += pixels[p1++] - pixels[p2++];
          gsum += pixels[p1++] - pixels[p2++];
          bsum += pixels[p1++] - pixels[p2++];
          asum += pixels[p1] - pixels[p2];

          yi++;
        }
        yw += width << 2;
      }

      for (x = 0; x < width; x++) {
        yp = x;
        rsum = r[yp] * rad1y;
        gsum = g[yp] * rad1y;
        bsum = b[yp] * rad1y;
        asum = a[yp] * rad1y;

        for (i = 1; i <= radius; i++) {
          yp += i > hm ? 0 : width;
          rsum += r[yp];
          gsum += g[yp];
          bsum += b[yp];
          asum += a[yp];
        }

        yi = x << 2;
        for (y = 0; y < height; y++) {
          pixels[yi] = (rsum * div2 + 0.5) | 0;
          pixels[yi + 1] = (gsum * div2 + 0.5) | 0;
          pixels[yi + 2] = (bsum * div2 + 0.5) | 0;
          pixels[yi + 3] = (asum * div2 + 0.5) | 0;

          if (x === 0) {
            vmin[y] = Math.min(y + rad1y, hm) * width;
            vmax[y] = Math.max(y - radius, 0) * width;
          }

          p1 = x + vmin[y];
          p2 = x + vmax[y];

          rsum += r[p1] - r[p2];
          gsum += g[p1] - g[p2];
          bsum += b[p1] - b[p2];
          asum += a[p1] - a[p2];

          yi += width << 2;
        }
      }
    }
  }

  // ── 网格 ────────────────────────────────────────────────────────────
  // 三次 Hermite 基矩阵（列主序）
  var H = new Float32Array([2, -2, 1, 1, -3, 3, -2, -1, 0, 0, 1, 0, 1, 0, 0, 0]);
  var H_T = mat4Transpose(new Float32Array(16), H);

  class ControlPoint {
    constructor() {
      this.color = { r: 1, g: 1, b: 1 };
      this.location = { x: 0, y: 0 };
      this.uTangent = { x: 0, y: 0 };
      this.vTangent = { x: 0, y: 0 };
      this._uRot = 0;
      this._vRot = 0;
      this._uScale = 1;
      this._vScale = 1;
    }

    get uRot() { return this._uRot; }
    get vRot() { return this._vRot; }
    get uScale() { return this._uScale; }
    get vScale() { return this._vScale; }

    set uRot(value) { this._uRot = value; this.updateUTangent(); }
    set vRot(value) { this._vRot = value; this.updateVTangent(); }
    set uScale(value) { this._uScale = value; this.updateUTangent(); }
    set vScale(value) { this._vScale = value; this.updateVTangent(); }

    updateUTangent() {
      this.uTangent.x = Math.cos(this._uRot) * this._uScale;
      this.uTangent.y = Math.sin(this._uRot) * this._uScale;
    }

    updateVTangent() {
      this.vTangent.x = -Math.sin(this._vRot) * this._vScale;
      this.vTangent.y = Math.cos(this._vRot) * this._vScale;
    }
  }

  function meshCoefficients(p00, p01, p10, p11, axis, output) {
    var l = function (p) { return p.location[axis]; };
    var u = function (p) { return p.uTangent[axis]; };
    var v = function (p) { return p.vTangent[axis]; };

    output[0] = l(p00);
    output[1] = l(p01);
    output[2] = v(p00);
    output[3] = v(p01);
    output[4] = l(p10);
    output[5] = l(p11);
    output[6] = v(p10);
    output[7] = v(p11);
    output[8] = u(p00);
    output[9] = u(p01);
    output[10] = 0;
    output[11] = 0;
    output[12] = u(p10);
    output[13] = u(p11);
    output[14] = 0;
    output[15] = 0;
    return output;
  }

  function colorCoefficients(p00, p01, p10, p11, axis, output) {
    var c = function (p) { return p.color[axis]; };
    output.fill(0);
    output[0] = c(p00);
    output[1] = c(p01);
    output[4] = c(p10);
    output[5] = c(p11);
    return output;
  }

  class Map2D {
    constructor(width, height) {
      this._width = 0;
      this._height = 0;
      this._data = [];
      this.resize(width, height);
    }
    resize(width, height) {
      this._width = width;
      this._height = height;
      this._data = new Array(width * height).fill(0);
    }
    set(x, y, value) { this._data[x + y * this._width] = value; }
    get(x, y) { return this._data[x + y * this._width]; }
    get width() { return this._width; }
    get height() { return this._height; }
  }

  class Mesh {
    constructor(gl, attrPos, attrColor, attrUV) {
      this.gl = gl;
      this.attrPos = attrPos;
      this.attrColor = attrColor;
      this.attrUV = attrUV;
      this.vertexWidth = 0;
      this.vertexHeight = 0;
      this.vertexIndexLength = 0;

      var vertexBuf = gl.createBuffer();
      if (!vertexBuf) throw new Error('Failed to create vertex buffer');
      this.vertexBuffer = vertexBuf;
      var indexBuf = gl.createBuffer();
      if (!indexBuf) throw new Error('Failed to create index buffer');
      this.indexBuffer = indexBuf;

      this.bind();

      this.vertexData = new Float32Array(0);
      this.indexData = new Uint16Array(0);

      this.resize(2, 2);
      this.update();
    }

    setVertexPos(vx, vy, x, y) {
      var idx = (vx + vy * this.vertexWidth) * 7;
      if (idx >= this.vertexData.length - 1) return;
      this.vertexData[idx] = x;
      this.vertexData[idx + 1] = y;
    }

    setVertexColor(vx, vy, r, g, b) {
      var idx = (vx + vy * this.vertexWidth) * 7 + 2;
      if (idx >= this.vertexData.length - 2) return;
      this.vertexData[idx] = r;
      this.vertexData[idx + 1] = g;
      this.vertexData[idx + 2] = b;
    }

    setVertexUV(vx, vy, x, y) {
      var idx = (vx + vy * this.vertexWidth) * 7 + 5;
      if (idx >= this.vertexData.length - 1) return;
      this.vertexData[idx] = x;
      this.vertexData[idx + 1] = y;
    }

    setVertexData(vx, vy, x, y, r, g, b, u, v) {
      var idx = (vx + vy * this.vertexWidth) * 7;
      if (idx >= this.vertexData.length - 6) return;
      var data = this.vertexData;
      data[idx] = x;
      data[idx + 1] = y;
      data[idx + 2] = r;
      data[idx + 3] = g;
      data[idx + 4] = b;
      data[idx + 5] = u;
      data[idx + 6] = v;
    }

    getVertexIndexLength() {
      return this.vertexIndexLength;
    }

    draw() {
      this.gl.drawElements(this.gl.TRIANGLES, this.vertexIndexLength, this.gl.UNSIGNED_SHORT, 0);
    }

    resize(vertexWidth, vertexHeight) {
      this.vertexWidth = vertexWidth;
      this.vertexHeight = vertexHeight;
      this.vertexIndexLength = vertexWidth * vertexHeight * 6;
      var vertexData = new Float32Array(vertexWidth * vertexHeight * (2 + 3 + 2));
      var indexData = new Uint16Array(this.vertexIndexLength);
      this.vertexData = vertexData;
      this.indexData = indexData;
      var x, y;
      for (y = 0; y < vertexHeight; y++) {
        for (x = 0; x < vertexWidth; x++) {
          var px = (x / (vertexWidth - 1)) * 2 - 1;
          var py = (y / (vertexHeight - 1)) * 2 - 1;
          this.setVertexPos(x, y, px || 0, py || 0);
          this.setVertexColor(x, y, 1, 1, 1);
          this.setVertexUV(x, y, x / (vertexWidth - 1), y / (vertexHeight - 1));
        }
      }
      for (y = 0; y < vertexHeight - 1; y++) {
        for (x = 0; x < vertexWidth - 1; x++) {
          var idx = (y * vertexWidth + x) * 6;
          indexData[idx] = y * vertexWidth + x;
          indexData[idx + 1] = y * vertexWidth + x + 1;
          indexData[idx + 2] = (y + 1) * vertexWidth + x;
          indexData[idx + 3] = y * vertexWidth + x + 1;
          indexData[idx + 4] = (y + 1) * vertexWidth + x + 1;
          indexData[idx + 5] = (y + 1) * vertexWidth + x;
        }
      }
      var gl = this.gl;
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.indexBuffer);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, this.indexData, gl.STATIC_DRAW);
    }

    bind() {
      var gl = this.gl;
      gl.bindBuffer(gl.ARRAY_BUFFER, this.vertexBuffer);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.indexBuffer);

      if (this.attrPos !== undefined) {
        gl.vertexAttribPointer(this.attrPos, 2, gl.FLOAT, false, 4 * 7, 0);
        gl.enableVertexAttribArray(this.attrPos);
      }
      if (this.attrColor !== undefined) {
        gl.vertexAttribPointer(this.attrColor, 3, gl.FLOAT, false, 4 * 7, 4 * 2);
        gl.enableVertexAttribArray(this.attrColor);
      }
      if (this.attrUV !== undefined) {
        gl.vertexAttribPointer(this.attrUV, 2, gl.FLOAT, false, 4 * 7, 4 * 5);
        gl.enableVertexAttribArray(this.attrUV);
      }
    }

    update() {
      var gl = this.gl;
      gl.bindBuffer(gl.ARRAY_BUFFER, this.vertexBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, this.vertexData, gl.DYNAMIC_DRAW);
    }

    dispose() {
      this.gl.deleteBuffer(this.vertexBuffer);
      this.gl.deleteBuffer(this.indexBuffer);
    }
  }

  // 双三次 Hermite 曲面网格
  class BHPMesh extends Mesh {
    constructor(gl, attrPos, attrColor, attrUV) {
      super(gl, attrPos, attrColor, attrUV);
      this._subDivisions = 10;
      this._controlPoints = new Map2D(3, 3);

      // 预分配重复使用的矩阵，避免频繁创建
      this.tempX = new Float32Array(16);
      this.tempY = new Float32Array(16);
      this.tempR = new Float32Array(16);
      this.tempG = new Float32Array(16);
      this.tempB = new Float32Array(16);

      this.tempXAcc = new Float32Array(16);
      this.tempYAcc = new Float32Array(16);
      this.tempRAcc = new Float32Array(16);
      this.tempGAcc = new Float32Array(16);
      this.tempBAcc = new Float32Array(16);

      this.tempUx = new Float32Array(4);
      this.tempUy = new Float32Array(4);
      this.tempUr = new Float32Array(4);
      this.tempUg = new Float32Array(4);
      this.tempUb = new Float32Array(4);

      this.resizeControlPoints(3, 3);
    }

    resetSubdivition(subDivisions) {
      this._subDivisions = subDivisions;
      this.resize(
        (this._controlPoints.width - 1) * subDivisions,
        (this._controlPoints.height - 1) * subDivisions
      );
    }

    resizeControlPoints(width, height) {
      if (!(width >= 2 && height >= 2)) {
        throw new Error('Control points must be larger than 3x3 or equal');
      }
      this._controlPoints.resize(width, height);
      for (var y = 0; y < height; y++) {
        for (var x = 0; x < width; x++) {
          var point = new ControlPoint();
          point.location.x = (x / (width - 1)) * 2 - 1;
          point.location.y = (y / (height - 1)) * 2 - 1;
          point.uTangent.x = 2 / (width - 1);
          point.vTangent.y = 2 / (height - 1);
          this._controlPoints.set(x, y, point);
        }
      }
      this.resetSubdivition(this._subDivisions);
    }

    getControlPoint(x, y) {
      return this._controlPoints.get(x, y);
    }

    precomputeMatrix(M, output) {
      mat4Transpose(output, M);
      mat4Multiply(output, output, H);
      mat4Multiply(output, H_T, output);
      return output;
    }

    updateMesh() {
      var subDivM1 = this._subDivisions - 1;
      var tW = subDivM1 * (this._controlPoints.height - 1);
      var tH = subDivM1 * (this._controlPoints.width - 1);
      var controlPointsWidth = this._controlPoints.width;
      var controlPointsHeight = this._controlPoints.height;
      var subDivisions = this._subDivisions;

      var invSubDivM1 = 1 / subDivM1;
      var invTH = 1 / tH;
      var invTW = 1 / tW;

      var normPowers = new Float32Array(subDivisions * 4);
      for (var i = 0; i < subDivisions; i++) {
        var norm = i * invSubDivM1;
        var nIdx = i * 4;
        normPowers[nIdx] = norm * norm * norm;
        normPowers[nIdx + 1] = norm * norm;
        normPowers[nIdx + 2] = norm;
        normPowers[nIdx + 3] = 1;
      }

      for (var x = 0; x < controlPointsWidth - 1; x++) {
        for (var y = 0; y < controlPointsHeight - 1; y++) {
          var p00 = this._controlPoints.get(x, y);
          var p01 = this._controlPoints.get(x, y + 1);
          var p10 = this._controlPoints.get(x + 1, y);
          var p11 = this._controlPoints.get(x + 1, y + 1);

          meshCoefficients(p00, p01, p10, p11, 'x', this.tempX);
          meshCoefficients(p00, p01, p10, p11, 'y', this.tempY);
          colorCoefficients(p00, p01, p10, p11, 'r', this.tempR);
          colorCoefficients(p00, p01, p10, p11, 'g', this.tempG);
          colorCoefficients(p00, p01, p10, p11, 'b', this.tempB);

          this.precomputeMatrix(this.tempX, this.tempXAcc);
          this.precomputeMatrix(this.tempY, this.tempYAcc);
          this.precomputeMatrix(this.tempR, this.tempRAcc);
          this.precomputeMatrix(this.tempG, this.tempGAcc);
          this.precomputeMatrix(this.tempB, this.tempBAcc);

          var sX = x / (controlPointsWidth - 1);
          var sY = y / (controlPointsHeight - 1);
          var baseVx = y * subDivisions;
          var baseVy = x * subDivisions;

          for (var u = 0; u < subDivisions; u++) {
            var vxOffset = baseVx + u;
            var uIdx = u * 4;

            this.tempUx[0] = normPowers[uIdx];
            this.tempUx[1] = normPowers[uIdx + 1];
            this.tempUx[2] = normPowers[uIdx + 2];
            this.tempUx[3] = normPowers[uIdx + 3];
            vec4TransformMat4(this.tempUx, this.tempUx, this.tempXAcc);

            this.tempUy[0] = normPowers[uIdx];
            this.tempUy[1] = normPowers[uIdx + 1];
            this.tempUy[2] = normPowers[uIdx + 2];
            this.tempUy[3] = normPowers[uIdx + 3];
            vec4TransformMat4(this.tempUy, this.tempUy, this.tempYAcc);

            this.tempUr[0] = normPowers[uIdx];
            this.tempUr[1] = normPowers[uIdx + 1];
            this.tempUr[2] = normPowers[uIdx + 2];
            this.tempUr[3] = normPowers[uIdx + 3];
            vec4TransformMat4(this.tempUr, this.tempUr, this.tempRAcc);

            this.tempUg[0] = normPowers[uIdx];
            this.tempUg[1] = normPowers[uIdx + 1];
            this.tempUg[2] = normPowers[uIdx + 2];
            this.tempUg[3] = normPowers[uIdx + 3];
            vec4TransformMat4(this.tempUg, this.tempUg, this.tempGAcc);

            this.tempUb[0] = normPowers[uIdx];
            this.tempUb[1] = normPowers[uIdx + 1];
            this.tempUb[2] = normPowers[uIdx + 2];
            this.tempUb[3] = normPowers[uIdx + 3];
            vec4TransformMat4(this.tempUb, this.tempUb, this.tempBAcc);

            for (var v = 0; v < subDivisions; v++) {
              var vy = baseVy + v;
              var vIdx = v * 4;

              var v0 = normPowers[vIdx];
              var v1 = normPowers[vIdx + 1];
              var v2 = normPowers[vIdx + 2];
              var v3 = normPowers[vIdx + 3];

              var px = v0 * this.tempUx[0] + v1 * this.tempUx[1] + v2 * this.tempUx[2] + v3 * this.tempUx[3];
              var py = v0 * this.tempUy[0] + v1 * this.tempUy[1] + v2 * this.tempUy[2] + v3 * this.tempUy[3];
              var pr = v0 * this.tempUr[0] + v1 * this.tempUr[1] + v2 * this.tempUr[2] + v3 * this.tempUr[3];
              var pg = v0 * this.tempUg[0] + v1 * this.tempUg[1] + v2 * this.tempUg[2] + v3 * this.tempUg[3];
              var pb = v0 * this.tempUb[0] + v1 * this.tempUb[1] + v2 * this.tempUb[2] + v3 * this.tempUb[3];

              var uvX = sX + v * invTH;
              var uvY = 1 - sY - u * invTW;

              this.setVertexData(vxOffset, vy, px, py, pr, pg, pb, uvX, uvY);
            }
          }
        }
      }
      this.update();
    }
  }

  class GLTexture {
    constructor(gl, albumImageData) {
      this.gl = gl;
      var albumTexture = gl.createTexture();
      if (!albumTexture) throw new Error('Failed to create texture');
      this.tex = albumTexture;
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, albumTexture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, albumImageData);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.MIRRORED_REPEAT);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.MIRRORED_REPEAT);
    }

    bind() {
      this.gl.bindTexture(this.gl.TEXTURE_2D, this.tex);
    }

    dispose() {
      this.gl.deleteTexture(this.tex);
    }
  }

  // ── 渲染器本体 ──────────────────────────────────────────────────────
  class MeshBackground {
    constructor(canvas) {
      this.canvas = canvas;
      // AMLL 文档里的默认流动速度是 8：渲染器里 uTime = 累计时间(ms) / 10000，
      // 取 1 时约 31 秒才转一圈，低分辨率封面纹理看不出在动，像一张静态图
      this.flowSpeed = 2;
      this.renderScale = 0.75;
      this.contextLost = false;
      this.albumRequestId = 0;
      this.albumLoadController = null;
      this._albumSource = null;
      this.lastImageData = undefined;
      this.lastFrameTime = 0;
      this.frameTime = 0;
      this.lastTickTime = 0;
      this.smoothedVolume = 0;
      this.volume = 0;
      this.tickHandle = 0;
      this.maxFPS = 60;
      this.paused = false;
      this.staticMode = false;
      this.fbo = null;
      this.fboTexture = null;
      this.reduceImageSizeCanvas = createOffscreenCanvas(COVER_SIZE, COVER_SIZE);
      this.targetSize = { x: 0, y: 0 };
      this.currentSize = { x: 0, y: 0 };
      this.isNoCover = true;
      this.meshStates = [];
      this._disposed = false;
      this._released = false;

      this._tick = this.onTick.bind(this);
      this._onContextLost = this.onContextLost.bind(this);
      this._onContextRestored = this.onContextRestored.bind(this);

      var self = this;
      this._orientTimer = 0;
      this._syncCanvasSize = function () {
        if (self._disposed || !self.canvas) return;
        var width = Math.max(1, self.canvas.clientWidth * window.devicePixelRatio * self.renderScale);
        var height = Math.max(1, self.canvas.clientHeight * window.devicePixelRatio * self.renderScale);
        self.onResize(width, height);
        if (!self.paused) self.requestTick();
      };
      this._onViewportResize = function () {
        if (self._disposed) return;
        self._syncCanvasSize();
        if (self._orientTimer) clearTimeout(self._orientTimer);
        self._orientTimer = setTimeout(function () {
          self._orientTimer = 0;
          self._syncCanvasSize();
        }, 200);
      };
      this.observer = new ResizeObserver(this._syncCanvasSize);
      this.observer.observe(canvas);
      window.addEventListener('resize', this._onViewportResize);
      window.addEventListener('orientationchange', this._onViewportResize);

      var gl = canvas.getContext('webgl', { antialias: true });
      if (!gl) throw new Error('WebGL not supported');
      this.gl = gl;
      this.initializeGLResources();
      canvas.addEventListener('webglcontextlost', this._onContextLost);
      canvas.addEventListener('webglcontextrestored', this._onContextRestored);

      this.requestTick();
    }

    isCurrentAlbumRequest(requestId) {
      return !this._disposed && !this.contextLost && requestId === this.albumRequestId;
    }

    initializeGLResources() {
      var gl = this.gl;
      gl.enable(gl.BLEND);
      gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.ALWAYS);

      this.mainProgram = new GLProgram(gl, MESH_VERT_SHADER, MESH_FRAG_SHADER, 'main-program-mg');
      this.quadProgram = new GLProgram(gl, QUAD_VERT_SHADER, QUAD_FRAG_SHADER, 'quad-program');
      var quadBuffer = gl.createBuffer();
      if (!quadBuffer) throw new Error('Failed to create quad buffer');
      this.quadBuffer = quadBuffer;
      gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuffer);
      gl.bufferData(
        gl.ARRAY_BUFFER,
        new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
        gl.STATIC_DRAW
      );
    }

    createMeshState(imageData) {
      var newMesh = new BHPMesh(
        this.gl,
        this.mainProgram.attrs.a_pos,
        this.mainProgram.attrs.a_color,
        this.mainProgram.attrs.a_uv
      );
      newMesh.resetSubdivition(50);

      var chosenPreset = Math.random() > 0.8
        ? generateControlPoints(6, 6)
        : CONTROL_POINT_PRESETS[Math.floor(Math.random() * CONTROL_POINT_PRESETS.length)];

      newMesh.resizeControlPoints(chosenPreset.width, chosenPreset.height);
      var uPower = 2 / (chosenPreset.width - 1);
      var vPower = 2 / (chosenPreset.height - 1);
      for (var i = 0; i < chosenPreset.conf.length; i++) {
        var cp = chosenPreset.conf[i];
        var point = newMesh.getControlPoint(cp.cx, cp.cy);
        point.location.x = cp.x;
        point.location.y = cp.y;
        point.uRot = (cp.ur * Math.PI) / 180;
        point.vRot = (cp.vr * Math.PI) / 180;
        point.uScale = uPower * cp.up;
        point.vScale = vPower * cp.vp;
      }

      newMesh.updateMesh();
      return {
        mesh: newMesh,
        texture: new GLTexture(this.gl, imageData),
        alpha: 0,
      };
    }

    onContextLost(event) {
      event.preventDefault();
      this.contextLost = true;
      if (this.albumLoadController) this.albumLoadController.abort();
      if (this.tickHandle) {
        cancelAnimationFrame(this.tickHandle);
        this.tickHandle = 0;
      }
    }

    onContextRestored() {
      if (this._disposed) return;
      this.contextLost = false;
      this.meshStates = [];
      this.fbo = null;
      this.fboTexture = null;
      this.currentSize = { x: 0, y: 0 };
      // 上下文丢失会一并作废程序/缓冲区，恢复后必须重建；
      // 即使仍处于主动释放期间也要先建好，否则 resume() 后无可用的着色器。
      this.initializeGLResources();
      this.lastFrameTime = performance.now();
      if (this._released) {
        this.lastImageData = undefined;
        this.isNoCover = true;
        return;
      }
      this.isNoCover = !this.lastImageData;
      if (this.lastImageData) {
        this.meshStates.push(this.createMeshState(this.lastImageData));
        this.requestTick();
      } else if (this._albumSource) {
        // 后台/释放期间上下文丢失时，恢复时 setAlbum 会被 contextLost 拦下，资源丢失后
        // 又没人再发起加载；这里用记住的封面源重新加载，避免回来时背景一直空白。
        this.setAlbum(this._albumSource);
      } else {
        this.requestTick();
      }
    }

    onTick(tickTime) {
      this.tickHandle = 0;
      if (this.paused || this._released) return;
      if (this._disposed) return;
      if (this.contextLost) return;

      var interval = 1000 / this.maxFPS;
      var delta = tickTime - this.lastTickTime;
      if (delta < interval) {
        this.requestTick();
        return;
      }

      if (Number.isNaN(this.lastFrameTime)) {
        this.lastFrameTime = tickTime;
      }
      var frameDelta = tickTime - this.lastFrameTime;
      this.lastFrameTime = tickTime;
      // 减去多余的时间，避免帧率漂移（例如高刷显示器限制低帧率时）
      this.lastTickTime = tickTime - (delta % interval);

      this.frameTime += frameDelta * this.flowSpeed;

      if (!(this.onRedraw(this.frameTime, frameDelta) && this.staticMode)) {
        this.requestTick();
      } else if (this.staticMode) {
        this.lastFrameTime = Number.NaN;
      }
    }

    checkIfResize() {
      var tW = this.targetSize.x;
      var tH = this.targetSize.y;
      var cW = this.currentSize.x;
      var cH = this.currentSize.y;
      if (tW !== cW || tH !== cH) {
        this.canvas.width = tW;
        this.canvas.height = tH;
        var gl = this.gl;
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(0, 0, tW, tH);
        this.currentSize.x = tW;
        this.currentSize.y = tH;
        if (tW > 0 && tH > 0) {
          this.updateFBO(tW, tH);
        }
      }
    }

    updateFBO(width, height) {
      var gl = this.gl;
      if (this.fbo) gl.deleteFramebuffer(this.fbo);
      if (this.fboTexture) gl.deleteTexture(this.fboTexture);

      this.fboTexture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, this.fboTexture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

      this.fbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.fboTexture, 0);

      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }

    onRedraw(tickTime, delta) {
      var latestMeshState = this.meshStates[this.meshStates.length - 1];
      var canBeStatic = false;
      var deltaFactor = delta / 500;
      var i, state;

      if (latestMeshState) {
        latestMeshState.mesh.bind();

        if (this.isNoCover) {
          var hasActiveStates = false;
          for (i = this.meshStates.length - 1; i >= 0; i--) {
            state = this.meshStates[i];
            if (state.alpha <= -0.1) {
              state.mesh.dispose();
              state.texture.dispose();
              this.meshStates.splice(i, 1);
            } else {
              state.alpha = Math.max(-0.1, state.alpha - deltaFactor);
              hasActiveStates = true;
            }
          }
          canBeStatic = !hasActiveStates;
        } else {
          if (latestMeshState.alpha >= 1.1) {
            var deleted = this.meshStates.splice(0, this.meshStates.length - 1);
            for (i = 0; i < deleted.length; i++) {
              deleted[i].mesh.dispose();
              deleted[i].texture.dispose();
            }
          } else {
            latestMeshState.alpha = Math.min(1.1, latestMeshState.alpha + deltaFactor);
          }
          canBeStatic = this.meshStates.length === 1 && latestMeshState.alpha >= 1.1;
        }
      }

      var gl = this.gl;
      this.checkIfResize();

      if (!this.fbo) return canBeStatic;

      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);

      var lerpFactor = Math.min(1.0, delta / 100.0);
      this.smoothedVolume += (this.volume - this.smoothedVolume) * lerpFactor;

      for (i = 0; i < this.meshStates.length; i++) {
        state = this.meshStates[i];

        // 1. 渲染到 FBO
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
        gl.disable(gl.BLEND);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);

        this.mainProgram.use();
        gl.activeTexture(gl.TEXTURE0);
        var uTime = tickTime / 10000;
        this.mainProgram.setUniform1f('u_aspect', this.canvas.width / this.canvas.height);
        this.mainProgram.setUniform1i('u_texture', 0);
        this.mainProgram.setUniform1f('u_volume', this.volume);
        this.mainProgram.setUniform1f('u_alpha', 1.0);
        var angle = (uTime + this.volume) * 2.0;
        this.mainProgram.setUniform1f('u_sinAngle', Math.sin(angle));
        this.mainProgram.setUniform1f('u_cosAngle', Math.cos(angle));

        state.texture.bind();
        state.mesh.bind();
        state.mesh.draw();

        // 2. 渲染 FBO 到屏幕
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.enable(gl.BLEND);
        gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        this.quadProgram.use();
        this.quadProgram.setUniform1i('u_texture', 0);
        this.quadProgram.setUniform1f('u_alpha', easeInOutSine(clamp01(state.alpha)));

        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, this.fboTexture);

        gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuffer);
        var a_pos = this.quadProgram.attrs.a_pos;
        gl.vertexAttribPointer(a_pos, 2, gl.FLOAT, false, 0, 0);
        gl.enableVertexAttribArray(a_pos);

        gl.drawArrays(gl.TRIANGLES, 0, 6);
        gl.disableVertexAttribArray(a_pos);
      }

      gl.flush();
      return canBeStatic;
    }

    requestTick() {
      if (this._disposed || this._released) return;
      if (this.tickHandle === 0) {
        this.tickHandle = requestAnimationFrame(this._tick);
      }
    }

    onResize(width, height) {
      if (this._released) return;
      this.targetSize.x = Math.ceil(width);
      this.targetSize.y = Math.ceil(height);
      this.requestTick();
    }

    setRenderScale(scale) {
      this.renderScale = scale;
      if (this._released) return;
      this.onResize(
        this.canvas.clientWidth * window.devicePixelRatio * this.renderScale,
        this.canvas.clientHeight * window.devicePixelRatio * this.renderScale
      );
    }

    setFlowSpeed(speed) {
      this.flowSpeed = speed;
    }

    setFPS(fps) {
      this.maxFPS = fps;
    }

    setStaticMode(enable) {
      this.staticMode = enable;
      this.lastFrameTime = performance.now();
      this.requestTick();
    }

    /**
     * 真正释放与视口等大的 GPU 表面和网格纹理，仅保留 WebGL 上下文/小程序。
     * 被视频背景遮挡、窗口隐藏或处于不透明模式时调用；下次可见时 resume() 重建。
     */
    releaseResources() {
      if (this._disposed || this._released) return;
      this._released = true;
      this.paused = true;
      if (this.tickHandle) {
        cancelAnimationFrame(this.tickHandle);
        this.tickHandle = 0;
      }
      this.albumRequestId++;
      if (this.albumLoadController) {
        try { this.albumLoadController.abort(); } catch (e) {  }
        this.albumLoadController = null;
      }
      this._deleteSurfaceResources();
      this.lastImageData = undefined;
      this.isNoCover = true;
      this.currentSize.x = 0;
      this.currentSize.y = 0;
      this.targetSize.x = 0;
      this.targetSize.y = 0;
      if (this.canvas.width !== 1 || this.canvas.height !== 1) {
        this.canvas.width = 1;
        this.canvas.height = 1;
      }
    }

    _deleteSurfaceResources() {
      var gl = this.gl;
      if (!gl) return;
      for (var i = 0; i < this.meshStates.length; i++) {
        try { this.meshStates[i].mesh.dispose(); } catch (e) {  }
        try { this.meshStates[i].texture.dispose(); } catch (e) {  }
      }
      this.meshStates = [];
      if (this.fbo) { gl.deleteFramebuffer(this.fbo); this.fbo = null; }
      if (this.fboTexture) { gl.deleteTexture(this.fboTexture); this.fboTexture = null; }
    }

    pause() {
      if (this.tickHandle) {
        cancelAnimationFrame(this.tickHandle);
        this.tickHandle = 0;
      }
      this.paused = true;
    }

    resume() {
      if (this._disposed) return;
      if (this._released) {
        this._released = false;
        this.paused = false;
        this.isNoCover = true;
        this.lastFrameTime = performance.now();
        this.lastTickTime = 0;
        this.onResize(
          Math.max(1, this.canvas.clientWidth * window.devicePixelRatio * this.renderScale),
          Math.max(1, this.canvas.clientHeight * window.devicePixelRatio * this.renderScale)
        );
        this.requestTick();
        return;
      }
      if (!this.paused) {
        this.requestTick();
        return;
      }
      this.paused = false;
      // 暂停期间积攒的时间不参与流动，恢复后从当前时刻接着走
      this.lastFrameTime = performance.now();
      this.lastTickTime = 0;
      this.requestTick();
    }

    setLowFreqVolume(volume) {
      this.volume = volume / 10;
    }

    setHasLyric(_hasLyric) {
      // 与 AMLL 一致：网格背景不按有无歌词调整
    }

    async setAlbum(albumSource) {
      var requestId = ++this.albumRequestId;
      if (this.albumLoadController) this.albumLoadController.abort();
      var loadController = new AbortController();
      this.albumLoadController = loadController;
      var hasSource = !(albumSource === undefined || albumSource === null ||
        (typeof albumSource === 'string' && albumSource.trim().length === 0));
      this._albumSource = hasSource ? albumSource : null;

      if (!hasSource) {
        this.isNoCover = true;
        this.lastImageData = undefined;
        return;
      }

      var res = null;
      var blob = null;
      var objectUrl;
      var remainRetryTimes = 5;
      while (!res && remainRetryTimes > 0) {
        try {
          if ('createImageBitmap' in window) {
            var response = await fetch(albumSource, { signal: loadController.signal });
            blob = await response.blob();
            if (!this.isCurrentAlbumRequest(requestId)) return;
            objectUrl = URL.createObjectURL(blob);
            res = await loadImage(objectUrl);
          } else {
            res = await loadImage(albumSource);
          }
          if (!this.isCurrentAlbumRequest(requestId)) {
            if (objectUrl) URL.revokeObjectURL(objectUrl);
            return;
          }
        } catch (error) {
          if (objectUrl) {
            URL.revokeObjectURL(objectUrl);
            objectUrl = undefined;
          }
          if (!this.isCurrentAlbumRequest(requestId)) return;
          remainRetryTimes--;
        }
      }
      if (!res) {
        if (!this.isCurrentAlbumRequest(requestId)) return;
        console.error('Failed to load album resource', albumSource);
        return;
      }

      var c = this.reduceImageSizeCanvas;
      var ctx = c.getContext('2d', { willReadFrequently: true });
      if (!ctx) throw new Error('Failed to create canvas context');
      ctx.clearRect(0, 0, c.width, c.height);
      var imgw = res.naturalWidth;
      var imgh = res.naturalHeight;
      if (imgw * imgh === 0) throw new Error('Invalid image size');

      var bitmap = null;
      try {
        if ('createImageBitmap' in window) {
          if (blob) {
            bitmap = await createImageBitmap(blob, {
              resizeWidth: c.width,
              resizeHeight: c.height,
              resizeQuality: 'low',
            });
          } else {
            bitmap = await createImageBitmap(res, {
              resizeWidth: c.width,
              resizeHeight: c.height,
              resizeQuality: 'low',
            });
          }
        }
      } catch (e) {
        // 退回到 drawImage 缩放
      }
      if (!this.isCurrentAlbumRequest(requestId)) {
        if (bitmap) bitmap.close();
        if (objectUrl) URL.revokeObjectURL(objectUrl);
        return;
      }

      if (bitmap) {
        ctx.drawImage(bitmap, 0, 0);
        bitmap.close();
      } else {
        ctx.drawImage(res, 0, 0, imgw, imgh, 0, 0, c.width, c.height);
      }

      var imageData = ctx.getImageData(0, 0, c.width, c.height);

      // 合并对比度、饱和度、亮度的处理，减少循环次数
      var pixels = imageData.data;
      for (var i = 0; i < pixels.length; i += 4) {
        var r = pixels[i];
        var g = pixels[i + 1];
        var b = pixels[i + 2];

        // contrast 0.4
        r = (r - 128) * 0.4 + 128;
        g = (g - 128) * 0.4 + 128;
        b = (b - 128) * 0.4 + 128;

        // saturate 3.0
        var gray = r * 0.3 + g * 0.59 + b * 0.11;
        r = gray * -2.0 + r * 3.0;
        g = gray * -2.0 + g * 3.0;
        b = gray * -2.0 + b * 3.0;

        // contrast 1.7
        r = (r - 128) * 1.7 + 128;
        g = (g - 128) * 1.7 + 128;
        b = (b - 128) * 1.7 + 128;

        // brightness 0.75
        pixels[i] = r * 0.75;
        pixels[i + 1] = g * 0.75;
        pixels[i + 2] = b * 0.75;
      }

      blurImage(imageData, 2, 4);

      if (!this.isCurrentAlbumRequest(requestId)) {
        if (objectUrl) URL.revokeObjectURL(objectUrl);
        return;
      }
      this.meshStates.push(this.createMeshState(imageData));
      this.isNoCover = false;
      this.lastImageData = imageData;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      this.requestTick();
    }

    dispose() {
      this._disposed = true;
      this._released = true;
      if (this.albumLoadController) {
        try { this.albumLoadController.abort(); } catch (e) {  }
        this.albumLoadController = null;
      }
      if (this.observer) this.observer.disconnect();
      if (this._orientTimer) {
        clearTimeout(this._orientTimer);
        this._orientTimer = 0;
      }
      if (this._onViewportResize) {
        window.removeEventListener('resize', this._onViewportResize);
        window.removeEventListener('orientationchange', this._onViewportResize);
      }
      this.canvas.removeEventListener('webglcontextlost', this._onContextLost);
      this.canvas.removeEventListener('webglcontextrestored', this._onContextRestored);
      if (this.tickHandle) {
        cancelAnimationFrame(this.tickHandle);
        this.tickHandle = 0;
      }
      if (this.mainProgram) this.mainProgram.dispose();
      if (this.quadProgram) this.quadProgram.dispose();
      if (this.quadBuffer) this.gl.deleteBuffer(this.quadBuffer);
      this._deleteSurfaceResources();
      this.lastImageData = undefined;
      this._albumSource = null;
      // 主动丢失上下文：GPU 进程立刻收回这条 WebGL 上下文的显存/命令缓冲；
      // 调用方随后会换一张新画布，避免旧上下文滞留。
      try {
        var loseExt = this.gl && this.gl.getExtension('WEBGL_lose_context');
        if (loseExt) loseExt.loseContext();
      } catch (e) {  }
      this.gl = null;
      this.reduceImageSizeCanvas = null;
    }
  }

  window.MeshBackground = MeshBackground;
})();
