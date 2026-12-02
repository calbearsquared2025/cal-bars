const darkStyle = new URL('../styles/dataviz-with-cgb-states-dark.json', import.meta.url).href;

export function appearanceMapStyle(lightStyle, windowObject = globalThis.window) {
  return windowObject?.CGBTheme?.getAppearance() === 'dark' ? darkStyle : lightStyle;
}

// HTML markers, camera position and current selection belong to the existing map,
// not the style. Swap only the basemap, and unsubscribe when the map is destroyed.
export function bindMapAppearance(map, lightStyle, windowObject = globalThis.window) {
  let applied = appearanceMapStyle(lightStyle, windowObject);
  const update = () => {
    const next = appearanceMapStyle(lightStyle, windowObject);
    if (next === applied || typeof map?.setStyle !== 'function') return;
    map.setStyle(next);
    applied = next;
  };
  windowObject?.addEventListener?.('cgb:appearance-change', update);
  map?.on?.('remove', () => windowObject?.removeEventListener?.('cgb:appearance-change', update));
  return update;
}
