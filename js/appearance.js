/* Apply the user's local appearance before stylesheets and map initialization. */
(() => {
  const KEY = 'cgb_appearance';
  const preferences = new Set(['system', 'light', 'dark']);
  const normalize = value => preferences.has(value) ? value : 'system';
  const media = window.matchMedia('(prefers-color-scheme: dark)');
  let preference = 'system';
  try { preference = normalize(window.localStorage.getItem(KEY)); } catch (_) {}
  let effective = null;

  function apply() {
    const next = preference === 'system' ? (media.matches ? 'dark' : 'light') : preference;
    document.documentElement.dataset.appearance = next;
    document.documentElement.dataset.appearancePreference = preference;
    document.querySelector('meta[name="color-scheme"]')?.setAttribute('content', next === 'light' ? 'only light' : 'dark');
    for (const meta of document.querySelectorAll('meta[name="theme-color"]')) {
      const light = meta.dataset.lightContent || meta.content;
      meta.dataset.lightContent = light;
      meta.content = next === 'dark' ? '#06152f' : light;
    }
    document.querySelectorAll('[data-appearance-preference]').forEach(select => {
      if (select.tagName === 'SELECT') select.value = preference;
    });
    const changed = effective !== next;
    effective = next;
    if (changed) window.dispatchEvent(new CustomEvent('cgb:appearance-change', {detail:{appearance:next}}));
  }

  function setPreference(value) {
    preference = normalize(value);
    try { window.localStorage.setItem(KEY, preference); } catch (_) {}
    apply();
  }

  window.CGBTheme = Object.freeze({
    getPreference: () => preference,
    getAppearance: () => effective,
    setPreference
  });
  document.addEventListener('change', event => {
    if (event.target?.matches?.('select[data-appearance-preference]')) setPreference(event.target.value);
  });
  window.addEventListener('storage', event => {
    if (event.key === KEY || event.key === null) {
      preference = normalize(event.newValue);
      apply();
    }
  });
  if (media.addEventListener) media.addEventListener('change', apply);
  else media.addListener?.(apply);
  document.addEventListener('DOMContentLoaded', apply, {once:true});
  apply();
})();
