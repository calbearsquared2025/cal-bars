// Shared appearance control for the signed-in, signed-out and footer entry points.
export function appearanceSettingHtml(preference = globalThis.window?.CGBTheme?.getPreference() || 'system') {
  const selected = ['system', 'light', 'dark'].includes(preference) ? preference : 'system';
  return `<label class="appearance-setting"><span>Appearance</span><select data-appearance-preference aria-label="Appearance">${['System', 'Light', 'Dark'].map(label => `<option value="${label.toLowerCase()}"${selected === label.toLowerCase() ? ' selected' : ''}>${label}</option>`).join('')}</select></label>`;
}

export function initializeAppearanceShortcut(documentObject = globalThis.document, windowObject = globalThis.window) {
  const trigger = documentObject?.querySelector('#appearance-button');
  const dialog = documentObject?.querySelector('#appearance-dialog');
  const setting = dialog?.querySelector('[data-appearance-setting]');
  if (!trigger || !dialog || !setting || !windowObject?.CGBTheme) return false;
  trigger.addEventListener('click', () => {
    if (dialog.open) return;
    setting.innerHTML = appearanceSettingHtml(windowObject.CGBTheme.getPreference());
    dialog.showModal();
  });
  return true;
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => initializeAppearanceShortcut(), { once: true });
  else initializeAppearanceShortcut();
}
