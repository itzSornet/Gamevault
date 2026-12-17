'use strict';

function pixelSize(display) {
  return {
    width: Math.round(display.size.width * display.scaleFactor),
    height: Math.round(display.size.height * display.scaleFactor),
  };
}

function selectSource(sources, target, displays) {
  if (!sources.length) return {};
  const matches = (src, d) => src.display_id != null && src.display_id !== '' &&
    String(src.display_id) === String(d.id);
  if (target) {
    const src = sources.find(s => matches(s, target));
    if (src) return { src, ...pixelSize(target) };
  }
  // PipeWire returns the user's selection, often without a display ID.
  // Never guess based on enumeration order or constrain it to another monitor.
  if (sources.length !== 1) throw new Error('Could not identify the selected display');
  const src = sources[0];
  const display = displays.find(d => matches(src, d));
  if (target && displays.length > 1) {
    throw new Error('Could not identify the display under the pointer');
  }
  return { src, ...(display ? pixelSize(display) : {}) };
}

function recorderPermission(recorder, requester, permission) {
  return !!recorder && requester === recorder &&
    (permission === 'media' || permission === 'display-capture');
}

module.exports = { selectSource, pixelSize, recorderPermission };
