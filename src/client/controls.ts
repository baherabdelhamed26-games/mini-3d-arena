// Shared input state, written by keyboard / touch UI, read by the game loop.
export const controls = {
  keys: new Set<string>(),
  joyX: 0, joyY: 0, // joystick: x right, y forward (-1..1)
  jumpTouch: false,
  yaw: 0.0, pitch: 0.55,
  enabled: true,
};
export function axis() {
  const k = controls.keys;
  let x = (k.has("KeyD") || k.has("ArrowRight") ? 1 : 0) - (k.has("KeyA") || k.has("ArrowLeft") ? 1 : 0);
  let y = (k.has("KeyW") || k.has("ArrowUp") ? 1 : 0) - (k.has("KeyS") || k.has("ArrowDown") ? 1 : 0);
  x += controls.joyX; y += controls.joyY;
  const l = Math.hypot(x, y);
  if (l > 1) { x /= l; y /= l; }
  return { x, y };
}
export function jumpHeld() { return controls.keys.has("Space") || controls.jumpTouch; }
