const gestures = [0, 1, 2, 3];
export function normalizeBlueBindings(value) {
  const visualizer = gestures.includes(value?.visualizer) ? value.visualizer : 1;
  let screenOff = gestures.includes(value?.screenOff) ? value.screenOff : 2;
  if (visualizer !== 0 && visualizer === screenOff) screenOff = 0;
  return { visualizer, screenOff };
}

// One gesture per function. If occupied, swap with the old gesture,
// including Disabled, rather than silently dropping the other binding.
export function changeBlueBinding(bindings, action, gesture) {
  const next = normalizeBlueBindings(bindings);
  if (!['visualizer', 'screenOff'].includes(action) || !gestures.includes(gesture)) return next;
  const other = action === 'visualizer' ? 'screenOff' : 'visualizer';
  if (gesture !== 0 && next[other] === gesture) next[other] = next[action];
  next[action] = gesture;
  return next;
}

export function applyBlueBindings(win, bindings) {
  const { visualizer, screenOff } = normalizeBlueBindings(bindings);
  try {
    return Boolean(win.h5vcc && win.h5vcc.settings &&
      win.h5vcc.settings.set('Ytaf.BlueBindings', visualizer + 4 * screenOff));
  } catch {
    return false;
  }
}
