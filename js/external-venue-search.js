import { appState, subscribeAppEvent, waitForApplicationReady } from './app-state.mjs';
import {
  INTENT_SELECTIONS_STORAGE_KEY,
  applyAggregateResponse,
  withStoredSelection
} from './fan-intent-core.mjs';
import {
  buildMapTilerSearchUrl,
  externalCreationFailureCopy,
  externalSearchFailureCopy,
  hasStrongMapTilerVenueMatch,
  normalizeUserLocationProximity,
  rankMapTilerResults,
  upsertCanonicalVenue,
  validateJoinExternalVenueResponse
} from './external-venue-core.mjs';
import {
  buildMapTilerAddressSearchUrl,
  buildMapTilerReverseGeocodeUrl,
  manualPlaceName,
  resolvedManualPlace
} from './manual-place-core.mjs';
import {
  canonicalVenueWasKnown,
  showNewLocationContributionPrompt
} from './new-location-contribution-prompt.mjs';
import { readRuntimeConfig } from './config.mjs';
import { siteMode } from './core.mjs';
import { ACTIVE_INSTANCE_CONFIG } from './instance-config.mjs';
import { createExternalVenueWithoutAttendance } from './external-venue-contribution.js';
import { trackCgbEvent } from './analytics.mjs';

const SEARCH_DEBOUNCE_MS = 600;
const SEARCH_TIMEOUT_MS = 8000;
const WRITE_TIMEOUT_MS = 12000;
const MINIMUM_QUERY_LENGTH = 4;
const MINIMUM_ADDRESS_LENGTH = 3;
const MANUAL_ADD_COPY = 'Can’t find it? Add this place';
const USER_LOCATION_OPTIONS = Object.freeze({
  enableHighAccuracy: true,
  timeout: 10000,
  maximumAge: 60000
});

let searchTimer = null;
let searchSequence = 0;
let searchController = null;
let addLocationProximityAttempted = false;
let addLocationProximityPending = false;
let proximityRefreshQueryKey = '';
let lastCompletedSearch = null;
const externalSearchCache = new Map();
let dom = null;

function storageGet(key) {
  try { return window.localStorage.getItem(key); } catch (_) { return null; }
}

function storageSet(key, value) {
  try { window.localStorage.setItem(key, value); } catch (_) {}
}

function configuredEndpoint() {
  return readRuntimeConfig().dataEndpoint;
}

function ensureExternalState() {
  if (!appState.externalSearch) {
    appState.externalSearch = {
      query: '',
      results: [],
      selected: null,
      pending: false,
      retry: null,
      error: null,
      manual: null
    };
  } else if (!Object.prototype.hasOwnProperty.call(appState.externalSearch, 'manual')) {
    appState.externalSearch.manual = null;
  }
  return appState.externalSearch;
}

function configuredMapTilerKey() {
  return readRuntimeConfig().mapTiler.apiKey;
}

function currentUserProximity() {
  const remembered = normalizeUserLocationProximity(appState.nearbyOrigin);
  if (remembered) return remembered;
  const active = normalizeUserLocationProximity(appState.origin);
  if (!active) return null;
  appState.nearbyOrigin = { ...active, label: 'your location' };
  return active;
}

function normalizedSearchQuery(query) {
  return String(query ?? '')
    .normalize('NFKC')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function proximityKey(proximity) {
  if (!proximity) return 'none';
  const latitude = Number(proximity.lat ?? proximity.latitude);
  const longitude = Number(proximity.lon ?? proximity.longitude);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return 'none';
  return `${longitude.toFixed(5)},${latitude.toFixed(5)}`;
}

function externalCacheKey(query, proximity) {
  return `${normalizedSearchQuery(query)}|${proximityKey(proximity)}`;
}

function reusableCachedSearch(query, proximity, finalized) {
  const cached = externalSearchCache.get(externalCacheKey(query, proximity));
  if (!cached) return null;
  if (!finalized || cached.finalized || cached.strong) return cached;
  return null;
}

function rememberCompletedSearch(query, proximity, results, finalized) {
  const record = Object.freeze({
    queryKey: normalizedSearchQuery(query),
    proximityKey: proximityKey(proximity),
    results,
    finalized: Boolean(finalized),
    strong: hasStrongMapTilerVenueMatch(results, query)
  });
  externalSearchCache.set(externalCacheKey(query, proximity), record);
  lastCompletedSearch = record;
  return record;
}

function currentCompletedSearchIsStrong(query) {
  return lastCompletedSearch?.queryKey === normalizedSearchQuery(query) && lastCompletedSearch.strong;
}

function requestAddLocationProximity() {
  if (appState.searchMode !== 'add-location') return;
  if (currentUserProximity() || addLocationProximityAttempted || addLocationProximityPending) return;
  addLocationProximityAttempted = true;

  const geolocation = window.navigator?.geolocation;
  if (!geolocation?.getCurrentPosition) return;

  addLocationProximityPending = true;
  geolocation.getCurrentPosition((position) => {
    addLocationProximityPending = false;
    const location = normalizeUserLocationProximity({
      lat: position?.coords?.latitude,
      lon: position?.coords?.longitude,
      label: 'your location'
    });
    if (!location) return;
    appState.nearbyOrigin = { ...location, label: 'your location' };

    const query = dom?.searchInput?.value?.trim() || '';
    if (appState.searchMode !== 'add-location' || query.length < MINIMUM_QUERY_LENGTH) return;
    if (searchTimer !== null) return;
    if (searchController) {
      proximityRefreshQueryKey = normalizedSearchQuery(query);
      return;
    }
    if (currentCompletedSearchIsStrong(query)) return;
    scheduleExternalSearch({ immediate: true });
  }, () => {
    addLocationProximityPending = false;
  }, USER_LOCATION_OPTIONS);
}

async function fetchJson(url, options = {}, timeoutMs = SEARCH_TIMEOUT_MS) {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...options, signal: controller.signal, cache: 'no-store' });
    const payload = await response.json().catch(() => null);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return payload;
  } finally {
    window.clearTimeout(timeout);
  }
}

function resultGroup(kind, headingText) {
  const group = document.createElement('section');
  group.className = `search-result-group search-result-group--${kind}`;
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', headingText);
  const heading = document.createElement('strong');
  heading.className = 'search-result-group__heading';
  heading.textContent = headingText;
  group.append(heading);
  return group;
}

function decorateExistingResults() {
  const container = dom.suggestions;
  if (!container || container.querySelector(':scope > .search-result-group--existing')) return;
  const buttons = Array.from(container.children).filter((child) =>
    child.matches?.('button[data-venue-id]')
  );
  if (!buttons.length) return;
  const group = resultGroup('existing', 'Existing CGB locations');
  buttons.forEach((button) => group.append(button));
  container.prepend(group);
}

function manualAddButton() {
  if (appState.searchMode !== 'add-location') return null;
  const state = ensureExternalState();
  if (state.query.trim().length < MINIMUM_QUERY_LENGTH) return null;
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'missing-location-link text-button';
  button.textContent = siteMode(appState.snapshot) === 'directory' ? 'Can’t find it? Enter the venue and address' : MANUAL_ADD_COPY;
  button.addEventListener('click', openManualAddFlow);
  return button;
}

function replaceExternalGroup(contentBuilder) {
  dom.suggestions.querySelector(':scope > .search-result-group--external')?.remove();
  const group = resultGroup('external', 'External MapTiler places');
  const note = document.createElement('span');
  note.className = 'search-result-group__note';
  note.textContent = 'Not yet listed in Cal Golden Bars.';
  group.append(note);
  contentBuilder(group);
  dom.suggestions.append(group);
  dom.searchDropdown.hidden = false;
}

function showExternalLoading() {
  decorateExistingResults();
  replaceExternalGroup((group) => {
    const status = document.createElement('span');
    status.className = 'external-search-status';
    status.textContent = 'Searching external places…';
    group.append(status);
  });
}

function showExternalFailure(error) {
  const state = ensureExternalState();
  state.error = externalSearchFailureCopy(error);
  state.results = [];
  decorateExistingResults();
  replaceExternalGroup((group) => {
    const status = document.createElement('span');
    status.className = 'external-search-status external-search-status--error';
    status.setAttribute('role', 'status');
    status.textContent = state.error;
    group.append(status);
  });
}

function showExternalResults(results) {
  const state = ensureExternalState();
  state.results = results;
  state.error = null;
  decorateExistingResults();
  replaceExternalGroup((group) => {
    if (!results.length) {
      const status = document.createElement('span');
      status.className = 'external-search-status';
      status.textContent = 'No concrete external places found.';
      group.append(status);
      const fallback = manualAddButton();
      if (fallback) group.append(fallback);
      return;
    }

    results.forEach((place) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'external-place-result';
      button.dataset.externalPlaceId = place.placeId;
      const name = document.createElement('strong');
      name.textContent = place.name;
      const address = document.createElement('span');
      address.textContent = place.address;
      const source = document.createElement('small');
      source.textContent = 'External place result';
      button.append(name, address, source);
      button.addEventListener('click', () => selectExternalPlace(place));
      group.append(button);
    });
    const fallback = manualAddButton();
    if (fallback) group.append(fallback);
  });
}

function searchIsCurrent(query, sequence) {
  return sequence === searchSequence && dom.searchInput.value.trim() === query;
}

function maybeRefreshWeakSearchForNewProximity(query, sequence, usedProximity) {
  const queryKey = normalizedSearchQuery(query);
  if (proximityRefreshQueryKey !== queryKey) return;
  proximityRefreshQueryKey = '';
  if (!searchIsCurrent(query, sequence) || lastCompletedSearch?.strong) return;
  const latestProximity = currentUserProximity();
  if (proximityKey(latestProximity) === proximityKey(usedProximity)) return;
  scheduleExternalSearch({ immediate: true });
}

async function searchExternalPlaces(query, sequence, { finalized = false } = {}) {
  const key = configuredMapTilerKey();
  if (!key) {
    showExternalFailure(Object.assign(new Error('maptiler_not_configured'), { code: 'maptiler_not_configured' }));
    return;
  }

  const proximity = currentUserProximity();
  const cached = reusableCachedSearch(query, proximity, finalized);
  if (cached) {
    if (!searchIsCurrent(query, sequence)) return;
    lastCompletedSearch = cached;
    showExternalResults(cached.results);
    return;
  }

  searchController?.abort();
  const controller = new AbortController();
  searchController = controller;
  const timeout = window.setTimeout(() => controller.abort(), SEARCH_TIMEOUT_MS);
  try {
    const url = buildMapTilerSearchUrl(query, key, {
      limit: finalized ? 10 : 6,
      autocomplete: !finalized,
      fuzzyMatch: true,
      proximity
    });
    const response = await fetch(url, { signal: controller.signal, cache: 'no-store' });
    if (!response.ok) throw new Error(`external_search_http_${response.status}`);
    const payload = await response.json();
    if (!searchIsCurrent(query, sequence)) return;

    const results = rankMapTilerResults(payload, query, {
      maximum: 6,
      filterWeak: finalized
    });
    rememberCompletedSearch(query, proximity, results, finalized);
    showExternalResults(results);
  } catch (error) {
    if (!searchIsCurrent(query, sequence) && error?.name === 'AbortError') return;
    if (sequence !== searchSequence) return;
    showExternalFailure(error);
  } finally {
    window.clearTimeout(timeout);
    if (searchController === controller) searchController = null;
    maybeRefreshWeakSearchForNewProximity(query, sequence, proximity);
  }
}

function invalidateExternalSearch() {
  const state = ensureExternalState();
  searchSequence += 1;
  window.clearTimeout(searchTimer);
  searchTimer = null;
  searchController?.abort();
  searchController = null;
  proximityRefreshQueryKey = '';
  state.results = [];
  state.error = null;
  dom?.suggestions?.querySelector(':scope > .search-result-group--external')?.remove();
}

function handleSearchSubmit(event) {
  const query = dom.searchInput.value.trim();
  if (!query || appState.searchMode !== 'add-location') return;

  event.preventDefault();
  event.stopImmediatePropagation();
  if (currentCompletedSearchIsStrong(query)) {
    searchSequence += 1;
    window.clearTimeout(searchTimer);
    searchTimer = null;
    searchController?.abort();
    searchController = null;
    const state = ensureExternalState();
    state.query = query;
    showExternalResults(lastCompletedSearch.results);
    return;
  }
  scheduleExternalSearch({ immediate: true, finalized: true });
}

function externalSearchAllowed() {
  return appState.searchMode === 'add-location' || appState.searchMode === 'contribution-external';
}

function scheduleExternalSearch({ immediate = false, finalized = false } = {}) {
  const query = dom.searchInput.value.trim();
  const state = ensureExternalState();
  state.query = query;
  requestAddLocationProximity();
  searchSequence += 1;
  const sequence = searchSequence;
  window.clearTimeout(searchTimer);
  searchTimer = null;
  searchController?.abort();
  searchController = null;
  decorateExistingResults();

  if (!externalSearchAllowed() || query.length < MINIMUM_QUERY_LENGTH) {
    dom.suggestions.querySelector(':scope > .search-result-group--external')?.remove();
    return;
  }

  const run = () => {
    searchTimer = null;
    showExternalLoading();
    searchExternalPlaces(query, sequence, { finalized });
  };
  if (immediate) run();
  else searchTimer = window.setTimeout(run, SEARCH_DEBOUNCE_MS);
}

function setStandardConfirmationVisible(visible) {
  dom.externalHeader.hidden = !visible;
  dom.externalDisclosure.hidden = !visible;
  dom.externalActions.hidden = !visible;
  dom.manualPanel.hidden = visible;
  if (!visible) dom.externalError.hidden = true;
}

function renderConfirmation() {
  const state = ensureExternalState();
  const selected = state.selected;
  if (!selected) return;
  setStandardConfirmationVisible(true);
  dom.externalName.textContent = selected.name;
  dom.externalAddress.textContent = selected.address;
  dom.externalContext.textContent = selected.locationContext;
  dom.externalError.hidden = !state.error;
  dom.externalError.textContent = state.error || '';
  dom.externalConfirm.disabled = state.pending;
  dom.externalCancel.disabled = state.pending;
  const directory = siteMode(appState.snapshot) === 'directory';
  const label = ACTIVE_INSTANCE_CONFIG.terminology.designatedVenueSingular;
  dom.externalDisclosure.textContent = directory
    ? `Nominate this venue as a ${label}. It will appear in the directory only if approved as a ${label}.`
    : `This place isn’t on ${ACTIVE_INSTANCE_CONFIG.identity.productName} yet. Each add option below will publish it immediately as a Community Location.`;
  dom.externalConfirm.textContent = directory ? (state.pending ? 'Preparing form…' : `Nominate as a ${label}`) : state.pending
    ? 'Adding location…'
    : state.retry
      ? 'Retry'
      : 'Add & I’ll be here';
}

function selectExternalPlace(place) {
  const state = ensureExternalState();
  state.manual = null;
  state.selected = { ...place, gameId: appState.gameId };
  state.retry = null;
  state.error = null;
  dom.searchDropdown.hidden = true;
  renderConfirmation();
  if (!dom.externalDialog.open) dom.externalDialog.showModal();
  trackCgbEvent('external_place_selected', { place_type: place.placeType });
}

function manualErrorCopy(error, method) {
  const code = String(error?.code ?? error?.message ?? '');
  if (method === 'location' && (Number(error?.code) === 1 || code.includes('permission'))) {
    return 'Location access was denied. Enter the address instead.';
  }
  if (method === 'location' && code.includes('geolocation_unavailable')) {
    return 'Your location is not available in this browser. Enter the address instead.';
  }
  if (code.includes('maptiler_not_configured')) return 'Address lookup is not configured.';
  if (code.includes('AbortError') || code.includes('timeout')) return 'Address lookup timed out. Try again.';
  return method === 'location'
    ? 'Couldn’t resolve your current location to an address. Enter the address instead.'
    : 'Couldn’t resolve that address. Check it and try again.';
}

function renderManualPanel() {
  const state = ensureExternalState();
  const manual = state.manual;
  if (!manual) return;
  setStandardConfirmationVisible(false);
  dom.manualAddressForm.hidden = manual.mode !== 'address';
  dom.manualStatus.hidden = !manual.status;
  dom.manualStatus.textContent = manual.status || '';
  dom.manualError.hidden = !manual.error;
  dom.manualError.textContent = manual.error || '';
  dom.manualName.disabled = manual.pending;
  dom.manualHere.disabled = manual.pending;
  dom.manualAddressChoice.disabled = manual.pending;
  dom.manualAddress.disabled = manual.pending;
  dom.manualAddressSubmit.disabled = manual.pending;
  dom.manualCancel.disabled = manual.pending;
  dom.manualHere.textContent = manual.pending && manual.method === 'location'
    ? 'Finding address…'
    : 'I’m here now';
  dom.manualAddressSubmit.textContent = manual.pending && manual.method === 'address'
    ? 'Finding address…'
    : 'Use this address';
}

function openManualAddFlow() {
  if (appState.searchMode !== 'add-location') return;
  const state = ensureExternalState();
  const name = manualPlaceName(state.query || dom.searchInput.value);
  if (!name) return;
  state.selected = null;
  state.retry = null;
  state.error = null;
  state.manual = {
    gameId: appState.gameId,
    mode: 'choice',
    method: '',
    pending: false,
    status: '',
    error: ''
  };
  dom.manualName.value = name;
  dom.manualAddress.value = '';
  dom.searchDropdown.hidden = true;
  renderManualPanel();
  if (!dom.externalDialog.open) dom.externalDialog.showModal();
  trackCgbEvent('manual_place_add_started');
}

function manualVenueNameOrError() {
  const name = manualPlaceName(dom.manualName.value);
  if (name) {
    dom.manualName.value = name;
    return name;
  }
  const state = ensureExternalState();
  if (state.manual) {
    state.manual.error = 'Enter the venue name first.';
    state.manual.status = '';
    renderManualPanel();
  }
  return '';
}

function requestManualUserLocation() {
  const known = currentUserProximity();
  if (known) return Promise.resolve(known);
  const geolocation = window.navigator?.geolocation;
  if (!geolocation?.getCurrentPosition) {
    const error = new Error('geolocation_unavailable');
    error.code = 'geolocation_unavailable';
    return Promise.reject(error);
  }

  return new Promise((resolve, reject) => {
    geolocation.getCurrentPosition((position) => {
      const location = normalizeUserLocationProximity({
        lat: position?.coords?.latitude,
        lon: position?.coords?.longitude,
        label: 'your location'
      });
      if (!location) {
        const error = new Error('invalid_user_location');
        error.code = 'invalid_user_location';
        reject(error);
        return;
      }
      appState.nearbyOrigin = { ...location, label: 'your location' };
      resolve(location);
    }, reject, USER_LOCATION_OPTIONS);
  });
}

async function resolveManualHereNow() {
  const state = ensureExternalState();
  const manual = state.manual;
  if (!manual || manual.pending) return;
  const name = manualVenueNameOrError();
  if (!name) return;

  manual.pending = true;
  manual.method = 'location';
  manual.status = 'Using your location to find the street address…';
  manual.error = '';
  renderManualPanel();

  try {
    const location = await requestManualUserLocation();
    const url = buildMapTilerReverseGeocodeUrl(location, configuredMapTilerKey());
    const payload = await fetchJson(url);
    const place = resolvedManualPlace(payload, name);
    if (!place) throw new Error('unresolved_address');
    trackCgbEvent('manual_place_resolved', { method: 'location' });
    selectExternalPlace(place);
  } catch (error) {
    manual.pending = false;
    manual.mode = 'address';
    manual.method = '';
    manual.status = '';
    manual.error = manualErrorCopy(error, 'location');
    renderManualPanel();
    requestAnimationFrame(() => dom.manualAddress?.focus({ preventScroll: true }));
    return;
  }

  manual.pending = false;
}

function showManualAddressEntry() {
  const state = ensureExternalState();
  const manual = state.manual;
  if (!manual || manual.pending) return;
  manual.mode = 'address';
  manual.method = '';
  manual.status = '';
  manual.error = '';
  renderManualPanel();
  requestAnimationFrame(() => dom.manualAddress?.focus({ preventScroll: true }));
}

async function resolveManualAddress(event) {
  event?.preventDefault?.();
  const state = ensureExternalState();
  const manual = state.manual;
  if (!manual || manual.pending) return;
  const name = manualVenueNameOrError();
  if (!name) return;
  const address = String(dom.manualAddress.value || '').trim();
  if (address.length < MINIMUM_ADDRESS_LENGTH) {
    manual.error = 'Enter the street address.';
    manual.status = '';
    renderManualPanel();
    return;
  }

  manual.pending = true;
  manual.method = 'address';
  manual.status = 'Finding that address…';
  manual.error = '';
  renderManualPanel();

  try {
    const url = buildMapTilerAddressSearchUrl(address, configuredMapTilerKey());
    const payload = await fetchJson(url);
    const place = resolvedManualPlace(payload, name, address);
    if (!place) throw new Error('unresolved_address');
    trackCgbEvent('manual_place_resolved', { method: 'address' });
    selectExternalPlace(place);
  } catch (error) {
    manual.pending = false;
    manual.method = '';
    manual.status = '';
    manual.error = manualErrorCopy(error, 'address');
    renderManualPanel();
    return;
  }

  manual.pending = false;
}

function cancelManualFlow() {
  const state = ensureExternalState();
  if (state.manual?.pending) return;
  state.manual = null;
  state.error = null;
  dom.manualPanel.hidden = true;
  dom.externalHeader.hidden = false;
  dom.externalDisclosure.hidden = false;
  dom.externalActions.hidden = false;
  if (dom.externalDialog.open) dom.externalDialog.close();
}

function createManualPanel() {
  const panel = document.createElement('section');
  panel.className = 'external-venue-manual';
  panel.hidden = true;

  const header = document.createElement('header');
  header.className = 'external-venue-header';
  const eyebrow = document.createElement('span');
  eyebrow.className = 'eyebrow';
  eyebrow.textContent = 'Add this place';
  const title = document.createElement('h2');
  title.textContent = 'Add this place';
  const intro = document.createElement('p');
  intro.className = 'external-venue-context';
  intro.textContent = 'Keep the venue name, then use your location or enter the street address.';
  header.append(eyebrow, title, intro);

  const nameLabel = document.createElement('label');
  nameLabel.htmlFor = 'manual-venue-name';
  nameLabel.textContent = 'Venue name';
  const nameField = document.createElement('div');
  nameField.className = 'external-venue-manual-field';
  const nameInput = document.createElement('input');
  nameInput.id = 'manual-venue-name';
  nameInput.type = 'text';
  nameInput.autocomplete = 'organization';
  nameInput.autocapitalize = 'words';
  nameInput.maxLength = 180;
  nameField.append(nameLabel, nameInput);

  const choices = document.createElement('div');
  choices.className = 'external-venue-actions';
  const hereButton = document.createElement('button');
  hereButton.type = 'button';
  hereButton.className = 'primary-button';
  hereButton.textContent = 'I’m here now';
  const addressChoice = document.createElement('button');
  addressChoice.type = 'button';
  addressChoice.className = 'secondary-button';
  addressChoice.textContent = 'Enter address';
  choices.append(hereButton, addressChoice);

  const addressForm = document.createElement('form');
  addressForm.className = 'external-venue-manual-field external-venue-address-form';
  addressForm.hidden = true;
  const addressLabel = document.createElement('label');
  addressLabel.htmlFor = 'manual-venue-address';
  addressLabel.textContent = 'Street address';
  const addressInput = document.createElement('input');
  addressInput.id = 'manual-venue-address';
  addressInput.type = 'search';
  addressInput.autocomplete = 'street-address';
  addressInput.placeholder = 'Street address, city, state';
  const addressSubmit = document.createElement('button');
  addressSubmit.type = 'submit';
  addressSubmit.className = 'primary-button';
  addressSubmit.textContent = 'Use this address';
  addressForm.append(addressLabel, addressInput, addressSubmit);

  const status = document.createElement('p');
  status.className = 'external-venue-status';
  status.setAttribute('role', 'status');
  status.hidden = true;
  const error = document.createElement('p');
  error.className = 'external-venue-error';
  error.setAttribute('role', 'alert');
  error.hidden = true;
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'secondary-button';
  cancel.textContent = 'Cancel';

  panel.append(header, nameField, choices, addressForm, status, error, cancel);
  dom.externalShell.append(panel);
  Object.assign(dom, {
    manualPanel: panel,
    manualName: nameInput,
    manualHere: hereButton,
    manualAddressChoice: addressChoice,
    manualAddressForm: addressForm,
    manualAddress: addressInput,
    manualAddressSubmit: addressSubmit,
    manualStatus: status,
    manualError: error,
    manualCancel: cancel
  });
}

function externalPlacePayload(selected) {
  const payload = {
    source: selected.source,
    placeId: selected.placeId,
    name: selected.name
  };
  if (selected.submittedAddress) payload.submittedAddress = selected.submittedAddress;
  return payload;
}

async function postJoinExternalVenue(selected) {
  const endpoint = configuredEndpoint();
  if (!endpoint) {
    const error = new Error('not_configured');
    error.code = 'not_configured';
    throw error;
  }
  const response = await fetchJson(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
    body: JSON.stringify({
      action: 'joinExternalVenue',
      browserId: appState.fanIntent.browserId,
      gameId: selected.gameId,
      externalPlace: externalPlacePayload(selected)
    })
  }, WRITE_TIMEOUT_MS);
  if (!response?.ok) {
    const error = new Error(response?.error || 'write_failed');
    error.code = response?.error || 'write_failed';
    throw error;
  }
  if (!validateJoinExternalVenueResponse(response)) throw new Error('invalid_write_response');
  return response;
}

function persistSelection(gameId, venueId) {
  appState.fanIntent.selections = withStoredSelection(appState.fanIntent.selections, gameId, venueId);
  storageSet(INTENT_SELECTIONS_STORAGE_KEY, JSON.stringify(appState.fanIntent.selections));
}

function commitExternalVenue(response, selected) {
  const venue = upsertCanonicalVenue(appState.snapshot, response.venue);
  if (!applyAggregateResponse(appState.snapshot, response)) throw new Error('invalid_aggregate_response');
  persistSelection(selected.gameId, response.selection.venue_id);
  appState.selectedVenueId = venue.venue_id;
  appState.listQuery = '';
  appState.origin = null;
  appState.trayState = 'selected';
  dom.searchInput.value = venue.name;
  dom.searchDropdown.hidden = true;
  return venue;
}

function renderApplicationSafely(context) {
  try {
    window.CGBApp?.render();
  } catch (error) {
    console.error(`External venue ${context} render failed.`, error);
  }
}

async function joinSelectedExternalVenue() {
  const state = ensureExternalState();
  const selected = state.retry || state.selected;
  if (!selected || state.pending || appState.fanIntent.pending) return false;
  if (siteMode(appState.snapshot) === 'directory') {
    return Boolean(await createExternalVenueWithoutAttendance({ selected }));
  }
  if (selected.gameId !== appState.gameId) {
    state.error = 'Choose the external place again for the currently selected game.';
    state.retry = null;
    renderConfirmation();
    return false;
  }

  state.pending = true;
  state.error = null;
  appState.fanIntent.pending = {
    action: 'joinExternalVenue',
    gameId: selected.gameId,
    externalPlaceId: selected.placeId
  };
  renderConfirmation();
  renderApplicationSafely('pending-state');

  try {
    let response;
    try {
      response = await postJoinExternalVenue(selected);
    } catch (error) {
      state.retry = selected;
      state.error = externalCreationFailureCopy(error);
      window.CGBApp?.showStatus(state.error, 5000);
      return false;
    }

    try {
      const venueAlreadyKnown = canonicalVenueWasKnown(appState.snapshot, response.venue?.venue_id);
      const venue = commitExternalVenue(response, selected);
      state.selected = null;
      state.retry = null;
      state.error = null;
      if (dom.externalDialog.open) dom.externalDialog.close();
      window.CGBApp?.showStatus('Community Location added. You’ll be here.', 3200);
      trackCgbEvent('community_location_created');
      window.CGBApp?.focusLocation?.({
        lon: venue.longitude,
        lat: venue.latitude,
        venueId: venue.venue_id
      });
      renderApplicationSafely('post-success');
      if (!venueAlreadyKnown) showNewLocationContributionPrompt(venue);
      return true;
    } catch (error) {
      console.error('External venue write succeeded but the local application commit failed.', error);
      state.selected = null;
      state.retry = null;
      state.error = null;
      if (dom.externalDialog.open) dom.externalDialog.close();
      window.CGBApp?.showStatus('Location saved. Refresh to update the map.', 5000);
      return true;
    }
  } finally {
    state.pending = false;
    appState.fanIntent.pending = null;
    renderConfirmation();
    renderApplicationSafely('settled-state');
  }
}

function cancelConfirmation() {
  const state = ensureExternalState();
  if (state.pending) return;
  state.selected = null;
  state.retry = null;
  state.error = null;
  state.manual = null;
  dom.externalDialog.close();
}

function cacheDom() {
  dom = {
    searchForm: document.querySelector('#location-search'),
    searchInput: document.querySelector('#location-query'),
    searchDropdown: document.querySelector('#search-dropdown'),
    suggestions: document.querySelector('#search-suggestions'),
    externalDialog: document.querySelector('#external-venue-dialog'),
    externalShell: document.querySelector('#external-venue-dialog .external-venue-shell'),
    externalHeader: document.querySelector('#external-venue-dialog .external-venue-header'),
    externalName: document.querySelector('#external-venue-name'),
    externalAddress: document.querySelector('#external-venue-address'),
    externalContext: document.querySelector('#external-venue-context'),
    externalDisclosure: document.querySelector('#external-venue-dialog .external-venue-disclosure'),
    externalError: document.querySelector('#external-venue-error'),
    externalActions: document.querySelector('#external-venue-dialog .external-venue-actions'),
    externalConfirm: document.querySelector('#external-venue-confirm'),
    externalCancel: document.querySelector('#external-venue-cancel')
  };
  return Object.values(dom).every(Boolean);
}

async function bootExternalVenueSearch() {
  ensureExternalState();
  await waitForApplicationReady();
  if (!cacheDom()) throw new Error('external_search_dom_missing');
  createManualPanel();
  dom.searchInput.addEventListener('input', () => scheduleExternalSearch());
  dom.searchForm.addEventListener('submit', handleSearchSubmit, { capture: true });
  dom.suggestions.addEventListener('click', (event) => {
    if (event.target.closest('button[data-venue-id]')) invalidateExternalSearch();
  }, { capture: true });
  dom.externalConfirm.addEventListener('click', joinSelectedExternalVenue);
  dom.externalCancel.addEventListener('click', cancelConfirmation);
  dom.manualHere.addEventListener('click', resolveManualHereNow);
  dom.manualAddressChoice.addEventListener('click', showManualAddressEntry);
  dom.manualAddressForm.addEventListener('submit', resolveManualAddress);
  dom.manualCancel.addEventListener('click', cancelManualFlow);
  dom.externalDialog.addEventListener('cancel', (event) => {
    const state = ensureExternalState();
    if (state.pending || state.manual?.pending) {
      event.preventDefault();
      return;
    }
    if (state.manual) cancelManualFlow();
    else cancelConfirmation();
  });
  subscribeAppEvent('rendered', () => {
    const state = ensureExternalState();
    if (state.selected && state.selected.gameId !== appState.gameId && !state.pending) {
      state.selected = null;
      state.retry = null;
      state.error = null;
      if (dom.externalDialog.open) dom.externalDialog.close();
    }
    if (state.selected && !state.pending) renderConfirmation();
    if (state.manual && state.manual.gameId !== appState.gameId && !state.manual.pending) {
      cancelManualFlow();
    }
  });
}

window.CGBExternalVenueSearch = Object.freeze({
  invalidate: invalidateExternalSearch,
  searchCurrentQuery: scheduleExternalSearch,
  retry: joinSelectedExternalVenue,
  getState: () => ensureExternalState()
});

bootExternalVenueSearch().catch((error) => console.error('External venue search initialization failed.', error));
