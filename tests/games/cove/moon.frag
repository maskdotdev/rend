// The cove at night, for a test: a look of the game's own instead of the water of the package `coast`.
// `own.x` is how much of the moon there is. It lights land and water alike.

vec4 coastLook(bool fine, float deep, vec2 at, float scale, float turn, vec2 own) {
    vec3 night = vec3(0.34, 0.42, 0.62) * (0.5 + own.x);
    if (deep < 0.0) return vec4(coastGround().rgb * night, 1.0);
    // Where it is deep nobody sees the ground, so nothing reads it.
    vec3 color = vec3(0.05, 0.12, 0.22);
    float clear = 1.0 - deep / coastReach();
    if (clear > 0.0) color = mix(color, coastGround().rgb * night, clear);
    float line = fract(deep / 12.0 + 9.0 * turn);
    // Without this a place exactly between two lines would be bright or dark by the last bit of a card.
    line *= 1.0 - smoothstep(0.85, 1.0, line);
    if (fine) line *= 0.7 + 0.3 * sin((at.x + at.y) * (6.283185307179586 * 40.0 / 2048.0));
    return vec4(color + 0.35 * line * line * clear, 1.0);
}
