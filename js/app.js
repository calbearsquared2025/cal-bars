import {
  bearCountCopy,
  buildGameUrl,
  buildVenueShareMessage,
  buildVenueUrl,
  calculateMinimalPan,
  compactVenueLocation,
  findExactVenueMatch,
  formatKickoff,
  gameEventTitle,
  gameRouteParam,
  gameTitle,
  getFanCount,
  getWatchPartiesForGame,
  getWatchParty,
  markerKind,
  markerTypeLabel,
  NEARBY_RADIUS_MILES,
  normalizeSearchText,
  rankNearbyVenues,
  rankVenues,
  resolveGameRouteParam,
  resolveSiteGame,
  siteMode,
  isDirectoryView,
  archiveSeasonTitle,
  directoryTitle,
  directoryVenues,
  resolveVenueRouteParam,
  selectDefaultGame,
  shareOrCopy,
  validateSnapshotShape,
  venueBadgeDescriptors,
  venueRouteParam,
  venueTypeLabel
} from './core.mjs';
import {
  activeFanIntentVenueId,
  appState as state,
  emitAppEvent,
  markApplicationReady,
  restoreSelectedVenueFromFanIntent,
  setCanonicalSnapshot,
  subscribeAppEvent
} from './app-state.mjs';
import { getVenueSeasonCount, legacyActivitySeason, venueActivityPresentation } from './venue-activity-core.mjs';
import { createIcon } from './icons.mjs';
import { appearanceMapStyle, bindMapAppearance } from './map-appearance.mjs';
import { scrollGameListToCurrent } from './game-dialog-scroll.mjs';
import { firstUsMapTilerResult } from './map-geocoding-core.mjs';
import { nearbyLocationControlPresentation, normalizedUserLocation } from './nearby-location-core.mjs';
import { clampTrayHeight, trayReleaseState } from './mobile-tray-geometry.mjs';
import { createSelectedVenueCard, renderListAttendanceCount } from './selected-profile-renderer.mjs';
import { formatVenueDistance, venueDirectionsUrl } from './venue-location-presentation.mjs';
import { DATA_ENDPOINT_OVERRIDE_STORAGE_KEY, readRuntimeConfig } from './config.mjs';
import { ACTIVE_INSTANCE_CONFIG } from './instance-config.mjs';
import { markCgbPerformance, measureCgbPerformance } from './performance.mjs';
import {
  publicSnapshotChanges,
  readSavedSnapshot,
  shouldUseSavedSnapshotAtStartup,
  shouldUseStaticSnapshotAtStartup
} from './snapshot-refresh.mjs';

markCgbPerformance('cgb:navigation:start');
markCgbPerformance('cgb:app:module-start');

const runtimeConfig = readRuntimeConfig();
const MAPTILER_KEY = runtimeConfig.mapTiler.apiKey;
const MAPTILER_STYLE = runtimeConfig.mapTiler.styleUrl;
const LAST_GOOD_KEY = ACTIVE_INSTANCE_CONFIG.storage.lastGoodSnapshot;
const REDUCED_MOTION = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const MAX_MAP_LAYOUT_WAIT_FRAMES = 2;
const MOBILE_MEDIA_QUERY = '(max-width: 899px)';
const MOBILE_MEDIA = window.matchMedia(MOBILE_MEDIA_QUERY);
const SEARCH_HELPER_DEBOUNCE_MS = 600;
const AREA_SEARCH_TIMEOUT_MS = 10000;
const MARKER_OVERVIEW_MAX_ZOOM = 5.5;
const MARKER_REGIONAL_MAX_ZOOM = 8;

const dom = {};
let previousMobileLayout = MOBILE_MEDIA.matches;
let activeTrayHeightTransition = null;
let searchHelperTimer = null;
let searchHelperReady = false;
let areaSearchSequence = 0;
let areaSearchController = null;
let initialMapConstructionMarked = false;
let initialMapLoadMarked = false;
let manualCopyReturnFocus = null;

function configureMapTilerSdk() {
  const sdk = window.maptilersdk;
  if (!sdk?.config) return false;
  sdk.config.apiKey = MAPTILER_KEY;
  sdk.config.session = true;
  return true;
}

configureMapTilerSdk();

function isMobileLayout() {
  return MOBILE_MEDIA.matches;
}

function markerDetailLevel(zoom) {
  const value = Number(zoom);
  if (!Number.isFinite(value)) return 'local';
  if (value < MARKER_OVERVIEW_MAX_ZOOM) return 'overview';
  if (value < MARKER_REGIONAL_MAX_ZOOM) return 'regional';
  return 'local';
}

function syncMarkerZoomPresentation() {
  if (!dom.map) return;
  const detail = markerDetailLevel(state.map?.getZoom?.());
  if (dom.map.dataset.markerDetail !== detail) dom.map.dataset.markerDetail = detail;
}

function storageGet(key) {
  try { return window.localStorage.getItem(key); } catch (_) { return null; }
}

function storageSet(key, value) {
  try { window.localStorage.setItem(key, value); } catch (_) {}
}

function storageRemove(key) {
  try { window.localStorage.removeItem(key); } catch (_) {}
}

function configuredEndpoint() {
  return readRuntimeConfig().dataEndpoint;
}

function cacheDom() {
  Object.assign(dom, {
    app: document.querySelector('#app'),
    mapView: document.querySelector('#map-view'),
    detailView: document.querySelector('#detail-view'),
    detailShell: document.querySelector('#detail-view .detail-shell'),
    venueDetail: document.querySelector('#venue-detail'),
    detailBack: document.querySelector('#detail-back'),
    map: document.querySelector('#map'),
    mapToolbar: document.querySelector('.map-toolbar'),
    mapFallback: document.querySelector('#map-fallback'),
    gameButton: document.querySelector('#game-button'),
    gameDialog: document.querySelector('#game-dialog'),
    gameList: document.querySelector('#game-list'),
    headerGameTitle: document.querySelector('#header-game-title'),
    headerGameLabel: document.querySelector('#header-game-label'),
    headerKickoff: document.querySelector('#header-kickoff'),
    partyStat: document.querySelector('#watch-party-stat'),
    locationStat: document.querySelector('#location-stat'),
    searchForm: document.querySelector('#location-search'),
    searchInput: document.querySelector('#location-query'),
    searchDropdown: document.querySelector('#search-dropdown'),
    suggestions: document.querySelector('#search-suggestions'),
    addLocationSearch: document.querySelector('#search-add-location-button'),
    nearMe: document.querySelector('#near-me-button'),
    tray: document.querySelector('#venue-tray'),
    trayHandle: document.querySelector('#tray-handle'),
    trayPeek: document.querySelector('#tray-peek'),
    traySelected: document.querySelector('#tray-selected'),
    trayList: document.querySelector('#tray-list'),
    browseButton: document.querySelector('#browse-locations-button'),
    closeList: document.querySelector('#close-list-button'),
    listLocationNearby: document.querySelector('#list-location-nearby'),
    listLocationAll: document.querySelector('#list-location-all'),
    listHeading: document.querySelector('#list-heading'),
    locationList: document.querySelector('#location-list'),
    status: document.querySelector('#status'),
    aboutButton: document.querySelector('#about-button'),
    aboutDialog: document.querySelector('#about-dialog'),
    manualCopyDialog: document.querySelector('#manual-copy-dialog'),
    manualCopyInput: document.querySelector('#manual-copy-input'),
    manualCopySelect: document.querySelector('#manual-copy-select')
  });
}

function showStatus(message, timeout = 2600) {
  if (!dom.status) return;
  dom.status.textContent = message;
  dom.status.hidden = false;
  window.clearTimeout(showStatus.timer);
  showStatus.timer = window.setTimeout(() => { dom.status.hidden = true; }, timeout);
}

function invalidateAreaSearch() {
  areaSearchSequence += 1;
  areaSearchController?.abort();
  areaSearchController = null;
}

async function fetchJson(url, timeoutMs = 8000) {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { signal: controller.signal, cache: 'no-store' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.json();
  } finally {
    window.clearTimeout(timeout);
  }
}

async function loadSnapshot() {
  markCgbPerformance('cgb:bootstrap:snapshot:start');
  const search = window.location?.search || '';
  const saved = readSavedSnapshot();
  if (shouldUseSavedSnapshotAtStartup({
    snapshot: saved,
    search,
    loadingCoverGameId: window.__cgbLoadingCoverGameId || ''
  })) {
    markCgbPerformance('cgb:snapshot:source:saved');
    markCgbPerformance('cgb:bootstrap:snapshot:ready');
    measureCgbPerformance(
      'cgb:bootstrap-snapshot',
      'cgb:bootstrap:snapshot:start',
      'cgb:bootstrap:snapshot:ready'
    );
    return setCanonicalSnapshot(saved, 'last-known-good');
  }

  try {
    markCgbPerformance('cgb:bootstrap:static-request:start');
    const fallback = await fetchJson(ACTIVE_INSTANCE_CONFIG.integrations.resources.fallbackSnapshotPath);
    markCgbPerformance('cgb:bootstrap:static-request:complete');
    measureCgbPerformance(
      'cgb:bootstrap-static-request',
      'cgb:bootstrap:static-request:start',
      'cgb:bootstrap:static-request:complete'
    );
    if (!shouldUseStaticSnapshotAtStartup({ snapshot: fallback, search })) {
      throw new Error('Static fallback is stale or does not contain the requested game');
    }
    markCgbPerformance('cgb:snapshot:source:static-fallback');
    markCgbPerformance('cgb:bootstrap:snapshot:ready');
    measureCgbPerformance(
      'cgb:bootstrap-snapshot',
      'cgb:bootstrap:snapshot:start',
      'cgb:bootstrap:snapshot:ready'
    );
    return setCanonicalSnapshot(fallback, 'fallback');
  } catch (error) {
    console.warn('Static snapshot unavailable or ineligible; trying the live endpoint.', error);
  }

  const configured = configuredEndpoint();
  if (!configured) throw new Error('No eligible public snapshot is available');
  markCgbPerformance('cgb:snapshot:request:start');
  const live = await fetchJson(configured);
  markCgbPerformance('cgb:snapshot:request:complete');
  measureCgbPerformance(
    'cgb:snapshot:request',
    'cgb:snapshot:request:start',
    'cgb:snapshot:request:complete'
  );
  if (!validateSnapshotShape(live)) throw new Error('Unexpected public-data shape');
  storageSet(LAST_GOOD_KEY, JSON.stringify(live));
  markCgbPerformance('cgb:snapshot:source:live');
  markCgbPerformance('cgb:bootstrap:snapshot:ready');
  return setCanonicalSnapshot(live, 'live');
}

async function refreshSnapshot({ restoreSelection = false } = {}) {
  const endpoint = configuredEndpoint();
  if (!endpoint || !state.snapshot) return false;
  const live = await fetchJson(endpoint);
  if (!validateSnapshotShape(live)) throw new Error('Unexpected public-data shape');
  const previousSnapshot = { ...state.snapshot };
  setCanonicalSnapshot(live, 'live');
  storageSet(LAST_GOOD_KEY, JSON.stringify(state.snapshot));
  const changes = publicSnapshotChanges(previousSnapshot, state.snapshot);
  const selectedBeforeRestore = state.selectedVenueId;
  if (restoreSelection) {
    restoreSelectedVenueFromFanIntent({ preserveCurrentWhenEmpty: true });
  }
  const selectionChanged = selectedBeforeRestore !== state.selectedVenueId;
  if (changes.changed || selectionChanged) {
    renderSnapshotRefresh(Object.assign({}, changes, { selectionChanged }));
  }
  return true;
}

function selectedGame() {
  return state.snapshot.games.find((game) => game.game_id === state.gameId) || null;
}

function selectedVenue() {
  return state.snapshot.venues.find((venue) => venue.venue_id === state.selectedVenueId) || null;
}

function rememberNearbyOrigin(origin = state.origin) {
  const location = normalizedUserLocation(origin);
  if (location) state.nearbyOrigin = location;
  return state.nearbyOrigin;
}

function initializeRoute() {
  const params = new URLSearchParams(location.search);
  const requestedGame = params.get('game');
  const requested = resolveGameRouteParam(state.snapshot.games, requestedGame);
  const game = resolveSiteGame(state.snapshot, requestedGame);
  const requestedGameRecord = requested?.game_id === game?.game_id ? requested : null;
  state.gameId = game?.game_id || null;

  const requestedVenue = venueRouteParam(location.pathname, location.search);
  const venue = resolveVenueRouteParam(state.snapshot.venues, requestedVenue);
  state.detailMode = Boolean(venue);
  state.selectedVenueId = venue?.venue_id || null;

  if (venue) {
    const canonicalUrl = new URL(buildVenueUrl(
      venue.slug,
      requestedGame && requestedGameRecord ? requestedGameRecord : null,
      location.href
    ));
    const currentRoute = `${location.pathname}${location.search}${location.hash}`;
    const canonicalRoute = `${canonicalUrl.pathname}${canonicalUrl.search}${canonicalUrl.hash}`;
    if (currentRoute !== canonicalRoute) {
      history.replaceState({}, '', canonicalRoute);
    }
    return;
  }

  if (requestedGame && requestedGameRecord) {
    const canonicalGameParam = gameRouteParam(requestedGameRecord);
    if (canonicalGameParam && canonicalGameParam !== requestedGame) {
      const url = new URL(buildGameUrl(requestedGameRecord, location.href));
      history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
    }
  }
}

function updateRouteForGame() {
  const venue = state.detailMode ? selectedVenue() : null;
  const game = selectedGame();
  const nextUrl = venue
    ? buildVenueUrl(venue.slug, game, location.href)
    : buildGameUrl(game, location.href);
  const url = new URL(nextUrl);
  history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
}

function renderHeaderAndStats() {
  const game = selectedGame();
  const directory = isDirectoryView(state.snapshot, state.gameId);
  const directorySeason = siteMode(state.snapshot) === 'directory';
  document.body.dataset.siteMode = directorySeason ? 'directory' : 'football';
  document.body.dataset.directoryView = String(directory);
  if (ACTIVE_INSTANCE_CONFIG.id === 'cal') {
    // Keep the link with the existing Browse surfaces, not the map controls.
    for (const container of [dom.trayPeek, document.querySelector('.tray-list__header')]) {
      if (!container) continue;
      let recap = container.querySelector('.season-recap-link');
      if (!recap) {
        recap = document.createElement('a');
        recap.className = 'season-recap-link';
        recap.href = '/season/2026/';
        recap.textContent = '2026 Season in Review';
        const arrow = document.createElement('span');
        arrow.setAttribute('aria-hidden', 'true');
        arrow.textContent = '→';
        recap.append(arrow);
        container.append(recap);
      }
      recap.hidden = !directory;
    }
  }
  if (dom.partyStat.closest('.opening-stat__item')) dom.partyStat.closest('.opening-stat__item').hidden = directory;
  const legend = document.querySelector('.map-legend');
  if (legend) legend.hidden = directory;
  const eventTitle = directory ? archiveSeasonTitle(state.snapshot) : directorySeason ? 'Archive' : gameEventTitle(game);
  if (dom.headerGameTitle) {
    dom.headerGameTitle.textContent = eventTitle;
    dom.headerGameTitle.hidden = !eventTitle;
  }
  dom.headerGameLabel.textContent = directory ? directoryTitle() : gameTitle(game);
  dom.headerKickoff.textContent = directory ? '' : formatKickoff(game);
  dom.headerKickoff.hidden = directory;
  const listIntro = document.querySelector('.tray-list__intro');
  if (listIntro) listIntro.textContent = directory
    ? `Explore nearby ${ACTIVE_INSTANCE_CONFIG.terminology.designatedVenuePlural} or suggest a new location.`
    : `Choose a location to see venue details, ${ACTIVE_INSTANCE_CONFIG.identity.fanSingular} activity, and ${ACTIVE_INSTANCE_CONFIG.terminology.watchPartyPlural} for this game.`;
  const partyCount = getWatchPartiesForGame(state.snapshot, state.gameId).length;
  dom.partyStat.textContent = `${partyCount} watch ${partyCount === 1 ? 'party' : 'parties'} for this game`;
  dom.locationStat.textContent = directory
    ? `${directoryVenues(state.snapshot).length} ${ACTIVE_INSTANCE_CONFIG.terminology.designatedVenuePlural} mapped`
    : `${state.snapshot.venues.length} locations mapped`;
}

function selectGame(gameId) {
  invalidateAreaSearch();
  state.gameId = gameId;
  if (!gameId && siteMode(state.snapshot) === 'directory') {
    state.detailMode = false;
    state.selectedVenueId = null;
  }
  state.listQuery = '';
  state.origin = null;
  dom.searchInput.value = '';
  if (state.detailMode) {
    state.selectedVenueId = selectedVenue()?.venue_id || state.selectedVenueId;
  } else {
    state.selectedVenueId = gameId && siteMode(state.snapshot) !== 'directory' ? activeFanIntentVenueId(gameId) : null;
    setTrayState(state.selectedVenueId ? 'selected' : 'peek');
  }
  updateRouteForGame();
  renderAll();
  renderUserMarker();
}

function renderGameDialog() {
  dom.gameList.replaceChildren();
  const directory = siteMode(state.snapshot) === 'directory';
  const currentGameId = directory ? null : selectDefaultGame(state.snapshot.games)?.game_id;
  dom.gameDialog.querySelector('.dialog-header h2').textContent = directory ? 'Season Archive' : 'Choose a game';
  if (directory) {
    const back = document.createElement('button');
    back.type = 'button';
    back.className = 'game-option game-option--back';
    back.append(createIcon('arrow-left'), document.createTextNode(`Back to ${directoryTitle()}`));
    back.addEventListener('click', () => {
      selectGame(null);
      dom.gameDialog.close();
    });
    dom.gameList.append(back);
  }
  const games = [...state.snapshot.games].filter(game => !directory || game.game_status === 'completed').sort((a, b) =>
    Number(a.season) - Number(b.season) || Number(a.schedule_order) - Number(b.schedule_order));
  games.forEach((game) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'game-option';
    button.dataset.gameId = game.game_id;
    button.dataset.selected = String(game.game_id === state.gameId);
    button.dataset.current = String(game.game_id === currentGameId);
    const gameInfo = document.createElement('span');
    const gameName = document.createElement('strong');
    gameName.textContent = gameTitle(game);
    const gameTime = document.createElement('small');
    gameTime.textContent = formatKickoff(game);
    gameInfo.append(gameName, gameTime);
    const status = document.createElement('span');
    status.className = 'game-status';
    status.textContent = game.game_status;
    button.append(gameInfo, status);
    button.addEventListener('click', () => {
      selectGame(game.game_id);
      dom.gameDialog.close();
    });
    dom.gameList.append(button);
  });
}

function updateMarkerElement(button, venue) {
  const kind = markerKind(state.snapshot, state.gameId, venue);
  const count = getFanCount(state.snapshot, state.gameId, venue.venue_id);
  button.className = `cgb-marker marker--${kind}`;
  button.tabIndex = -1;
  button.classList.toggle('has-attendance', count > 0);
  button.classList.toggle('is-selected', venue.venue_id === state.selectedVenueId);
  button.setAttribute('aria-label', `${venue.name}, ${markerTypeLabel(state.snapshot, state.gameId, venue)}. ${bearCountCopy(count)}`);
  button.dataset.venueId = venue.venue_id;

  const symbol = document.createElement('span');
  symbol.className = kind === 'watch-party' ? 'marker-star' : 'marker-pin';
  symbol.setAttribute('aria-hidden', 'true');
  if (kind === 'watch-party') symbol.textContent = '★';
  const children = [symbol];
  if (count > 0) {
    const badge = document.createElement('span');
    badge.className = 'marker-count';
    badge.textContent = count === 1 ? '1 Bear' : `${count} Bears`;
    badge.setAttribute('aria-hidden', 'true');
    children.push(badge);
  }
  button.replaceChildren(...children);
  return button;
}

function markerElement(venue) {
  const button = document.createElement('button');
  button.type = 'button';
  button.addEventListener('click', () => selectVenue(venue.venue_id));
  return updateMarkerElement(button, venue);
}

function initMap() {
  if ((state.detailMode && isMobileLayout()) || state.map || !dom.map) return;
  if (!configureMapTilerSdk()) {
    dom.mapFallback.hidden = false;
    dom.map.classList.add('map--fallback');
    return;
  }
  const sdk = window.maptilersdk;
  if (!sdk?.Map || !sdk?.Marker || !sdk?.LngLatBounds || !sdk?.NavigationControl) {
    dom.mapFallback.hidden = false;
    dom.map.classList.add('map--fallback');
    return;
  }

  const rect = dom.map.getBoundingClientRect();
  const hasLayout = [rect.width, rect.height, dom.map.clientWidth, dom.map.clientHeight]
    .every((dimension) => Number.isFinite(dimension) && dimension > 0);
  if (!hasLayout) {
    if (state.mapLayoutWaitFrames < MAX_MAP_LAYOUT_WAIT_FRAMES && state.mapLayoutFrame === null) {
      state.mapLayoutWaitFrames += 1;
      state.mapLayoutFrame = requestAnimationFrame(() => {
        state.mapLayoutFrame = null;
        initMap();
      });
    } else if (state.mapLayoutWaitFrames >= MAX_MAP_LAYOUT_WAIT_FRAMES) {
      dom.mapFallback.hidden = false;
      dom.map.classList.add('map--fallback');
    }
    return;
  }

  const bounds = new sdk.LngLatBounds();
  state.snapshot.venues.forEach((venue) => bounds.extend([Number(venue.longitude), Number(venue.latitude)]));

  if (!initialMapConstructionMarked) {
    initialMapConstructionMarked = markCgbPerformance('cgb:map:construct:start');
  }
  state.map = new sdk.Map({
    container: dom.map,
    style: appearanceMapStyle(MAPTILER_STYLE),
    center: [...runtimeConfig.defaultGeography.center],
    zoom: runtimeConfig.defaultGeography.zoom,
    navigationControl: false,
    geolocateControl: false,
    maptilerLogo: false,
    attributionControl: { compact: 'auto' },
    fadeDuration: 100
  });
  bindMapAppearance(state.map, MAPTILER_STYLE);
  if (!bounds.isEmpty()) {
    state.map.fitBounds(bounds, { padding: 56, maxZoom: 7, duration: 0 });
  }
  syncMarkerZoomPresentation();
  state.map.addControl(new sdk.NavigationControl({ showCompass: false }), 'top-right');
  state.map.on('error', (event) => console.warn('Map error', event?.error || event));
  state.map.on('zoomend', syncMarkerZoomPresentation);
  state.map.on('load', () => {
    if (!initialMapLoadMarked) {
      initialMapLoadMarked = markCgbPerformance('cgb:map:load');
      measureCgbPerformance('cgb:map-construct-to-load', 'cgb:map:construct:start', 'cgb:map:load');
    }
    syncMarkerZoomPresentation();
    renderMarkers();
    if (!isMobileLayout() && state.selectedVenueId) focusReturnedDetailVenue(selectedVenue());
  });
  new ResizeObserver(() => state.map?.resize()).observe(dom.map);
}

function rankedVisibleVenues(query = state.listQuery) {
  if (query) return rankVenues(state.snapshot, state.gameId, state.origin, query);
  if (state.origin) return rankNearbyVenues(state.snapshot, state.gameId, state.origin);
  return rankVenues(state.snapshot, state.gameId);
}

function rankedMapVenues(query = state.listQuery) {
  return rankVenues(state.snapshot, state.gameId, state.origin, query);
}

function focusLocation(origin, nearby) {
  if (!state.map || !origin) return;
  const center = [Number(origin.lon), Number(origin.lat)];
  if (!center.every(Number.isFinite)) return;
  if (origin.venueId) state.locationFocusVenueId = origin.venueId;
  const ranked = nearby ?? rankNearbyVenues(state.snapshot, state.gameId, origin);

  if (isMobileLayout()) {
    const points = [
      center,
      ...ranked.slice(0, 2).map(({ venue }) => [Number(venue.longitude), Number(venue.latitude)])
    ].filter(([lon, lat]) => Number.isFinite(lon) && Number.isFinite(lat));

    if (points.length > 1) {
      const lons = points.map(([lon]) => lon);
      const lats = points.map(([, lat]) => lat);
      state.map.fitBounds([
        [Math.min(...lons), Math.min(...lats)],
        [Math.max(...lons), Math.max(...lats)]
      ], {
        padding: { top: 72, right: 54, bottom: 148, left: 54 },
        maxZoom: 11,
        duration: REDUCED_MOTION ? 0 : 520,
        essential: true
      });
      return;
    }
  }

  state.map.easeTo({
    center,
    zoom: isMobileLayout() ? 10 : 11,
    duration: REDUCED_MOTION ? 0 : 500,
    essential: true
  });
}

function renderMarkers() {
  const sdk = window.maptilersdk;
  if (!state.map || !sdk?.Marker) return;
  const ranked = rankedMapVenues();
  const visibleIds = new Set(ranked.map(({ venue }) => venue.venue_id));

  state.markers.forEach((marker, venueId) => {
    if (visibleIds.has(venueId)) return;
    marker.remove();
    state.markers.delete(venueId);
  });

  ranked.forEach(({ venue }) => {
    const coordinates = [Number(venue.longitude), Number(venue.latitude)];
    let marker = state.markers.get(venue.venue_id);
    if (!marker) {
      const element = markerElement(venue);
      marker = new sdk.Marker({ element, anchor: 'bottom' })
        .setLngLat(coordinates)
        .addTo(state.map);
      state.markers.set(venue.venue_id, marker);
      return;
    }

    const element = marker.getElement?.() || marker.options?.element;
    if (element) updateMarkerElement(element, venue);
    marker.setLngLat?.(coordinates);
  });
  renderUserMarker();
}

function renderUserMarker() {
  const sdk = window.maptilersdk;
  if (!state.map || !sdk?.Marker) return;
  state.userMarker?.remove();
  state.userMarker = null;
  if (!state.origin) return;
  const dot = document.createElement('div');
  dot.className = 'user-marker';
  dot.setAttribute('aria-label', 'Your search location');
  state.userMarker = new sdk.Marker({ element: dot, anchor: 'center' })
    .setLngLat([state.origin.lon, state.origin.lat])
    .addTo(state.map);
}

function mapVisibilityMetrics() {
  const mapRect = dom.map.getBoundingClientRect();
  const mobile = isMobileLayout();
  const insets = { top: 16, right: 16, bottom: 16, left: 16 };

  if (mobile && dom.mapToolbar) {
    const toolbarRect = dom.mapToolbar.getBoundingClientRect();
    if (toolbarRect.bottom > mapRect.top && toolbarRect.top < mapRect.bottom) {
      insets.top = Math.max(insets.top, toolbarRect.bottom - mapRect.top + 12);
    }
  }

  if (mobile && dom.tray && getComputedStyle(dom.tray).display !== 'none') {
    const trayRect = dom.tray.getBoundingClientRect();
    if (trayRect.top < mapRect.bottom && trayRect.bottom > mapRect.top) {
      insets.bottom = Math.max(insets.bottom, mapRect.bottom - Math.max(mapRect.top, trayRect.top) + 12);
    }
  }

  if (!mobile && dom.tray && getComputedStyle(dom.tray).display !== 'none') {
    const trayRect = dom.tray.getBoundingClientRect();
    if (trayRect.left < mapRect.right && trayRect.right > mapRect.left) {
      insets.right = Math.max(insets.right, mapRect.right - Math.max(mapRect.left, trayRect.left) + 16);
    }
  }

  return { viewport: { width: mapRect.width, height: mapRect.height }, insets };
}

function panToVenue(venue) {
  if (!state.map || !venue) return;
  const point = state.map.project([Number(venue.longitude), Number(venue.latitude)]);
  const { viewport, insets } = mapVisibilityMetrics();
  const offset = calculateMinimalPan({ point, viewport, insets });
  if (Math.abs(offset.x) < 0.5 && Math.abs(offset.y) < 0.5) return;

  const currentZoom = state.map.getZoom();
  const centerPoint = state.map.project(state.map.getCenter());
  const nextCenter = state.map.unproject([centerPoint.x - offset.x, centerPoint.y - offset.y]);
  state.map.easeTo({
    center: nextCenter,
    zoom: currentZoom,
    duration: REDUCED_MOTION ? 0 : 320,
    essential: true
  });
}

function clearVenueVisibilitySchedule() {
  if (state.venueVisibilityFrame !== null) {
    cancelAnimationFrame(state.venueVisibilityFrame);
    state.venueVisibilityFrame = null;
  }
}

function scheduleSelectedVenueVisibility() {
  clearVenueVisibilitySchedule();
  if (!state.map || !state.selectedVenueId ||
      (isMobileLayout() && (state.detailMode || state.trayState !== 'selected'))) return;
  state.venueVisibilityFrame = requestAnimationFrame(() => {
    state.venueVisibilityFrame = requestAnimationFrame(() => {
      state.venueVisibilityFrame = null;
      panToVenue(selectedVenue());
    });
  });
}

function observeTrayLayout() {
  if (typeof ResizeObserver !== 'function' || !dom.tray) return;
  state.trayResizeObserver?.disconnect();
  state.trayResizeObserver = new ResizeObserver((entries) => {
    const rect = entries[0]?.contentRect;
    if (!rect) return;
    const size = `${Math.round(rect.width)}x${Math.round(rect.height)}`;
    if (size === state.lastTraySize) return;
    state.lastTraySize = size;
    if (dom.tray.classList.contains('tray--gesture')) return;
    state.map?.resize();
    scheduleSelectedVenueVisibility();
  });
  state.trayResizeObserver.observe(dom.tray);
}

function selectVenue(venueId) {
  invalidateAreaSearch();
  state.selectedVenueId = venueId;
  setTrayState('selected');
  if (!isMobileLayout()) {
    state.detailMode = true;
    updateRouteForGame();
    renderAll();
    focusReturnedDetailVenue(selectedVenue());
    return;
  }
  renderMarkers();
  renderTray();
  scheduleSelectedVenueVisibility();
  emitRendered();
}

function trayHandleLabel(next) {
  if (next === 'peek') return 'Location tray collapsed';
  return 'Collapse to mini profile';
}


function clearTrayHeightTransition() {
  if (activeTrayHeightTransition) {
    activeTrayHeightTransition();
    return;
  }
  dom.tray?.classList.remove('tray--state-transition');
  dom.tray?.style.removeProperty('--tray-transition-height');
}

function animateTrayHeight(previousHeight) {
  if (!isMobileLayout() || REDUCED_MOTION || !dom.tray) return;
  const nextHeight = dom.tray.getBoundingClientRect().height;
  if (!Number.isFinite(previousHeight) || !Number.isFinite(nextHeight) || Math.abs(previousHeight - nextHeight) < 1) return;

  let frame = null;
  let finished = false;
  const finish = (event) => {
    if (finished || (event && (event.target !== dom.tray || event.propertyName !== 'height'))) return;
    finished = true;
    if (frame !== null) cancelAnimationFrame(frame);
    dom.tray.removeEventListener('transitionend', finish);
    dom.tray.removeEventListener('transitioncancel', finish);
    dom.tray.classList.remove('tray--state-transition');
    dom.tray.style.removeProperty('--tray-transition-height');
    if (activeTrayHeightTransition === finish) activeTrayHeightTransition = null;
    state.map?.resize();
    scheduleSelectedVenueVisibility();
  };

  activeTrayHeightTransition = finish;
  dom.tray.classList.add('tray--state-transition');
  dom.tray.style.setProperty('--tray-transition-height', `${previousHeight}px`);
  void dom.tray.offsetHeight;

  frame = requestAnimationFrame(() => {
    frame = null;
    if (finished) return;
    dom.tray.addEventListener('transitionend', finish);
    dom.tray.addEventListener('transitioncancel', finish);
    dom.tray.style.setProperty('--tray-transition-height', `${nextHeight}px`);
    void dom.tray.offsetHeight;

    const heightTransitions = typeof dom.tray.getAnimations === 'function'
      ? dom.tray.getAnimations().filter((animation) => animation.transitionProperty === 'height')
      : [];
    if (heightTransitions.length) {
      Promise.allSettled(heightTransitions.map((animation) => animation.finished)).then(() => finish());
    } else if (typeof dom.tray.getAnimations === 'function') {
      finish();
    }
  });
}

function clearTrayFreeHeight() {
  dom.tray?.classList.remove('tray--free');
  dom.tray?.style.removeProperty('--tray-free-height');
}

function setTrayState(next, { animate = false, preserveFreeHeight = false } = {}) {
  const changed = state.trayState !== next;
  const previousHeight = animate && changed && dom.tray && isMobileLayout() && !REDUCED_MOTION
    ? dom.tray.getBoundingClientRect().height
    : null;
  if (!preserveFreeHeight) clearTrayFreeHeight();
  if (changed || !activeTrayHeightTransition) clearTrayHeightTransition();
  state.trayState = next;
  if (!dom.tray) return changed;
  dom.tray.dataset.state = next;
  dom.tray.classList.remove('tray--peek', 'tray--selected', 'tray--full');
  dom.tray.classList.add('venue-tray', `tray--${next}`);
  const draggable = Boolean(state.selectedVenueId) && next !== 'full';
  dom.tray.classList.toggle('tray--draggable', draggable);
  dom.trayHandle.disabled = !draggable;
  dom.trayHandle.setAttribute('aria-hidden', String(!draggable));
  dom.trayHandle.setAttribute('aria-expanded', String(draggable && next !== 'peek'));
  dom.trayHandle.setAttribute('aria-label', trayHandleLabel(next));
  dom.trayPeek.hidden = next !== 'peek';
  dom.traySelected.hidden = next !== 'selected';
  dom.trayList.hidden = next !== 'full';
  if (previousHeight !== null) animateTrayHeight(previousHeight);
  requestAnimationFrame(() => state.map?.resize());
  if (changed) scheduleSelectedVenueVisibility();
  return changed;
}

function createBadges(venue, party) {
  const badges = document.createElement('span');
  badges.className = 'venue-badges';
  venueBadgeDescriptors(venue, party).forEach(({ text, kind }) => {
    const badge = document.createElement('span');
    badge.className = `venue-badge badge--${kind}`;
    badge.textContent = text;
    badges.append(badge);
  });
  return badges;
}

function createDetailLocalMap(venue) {
  const latitude = Number(venue.latitude);
  const longitude = Number(venue.longitude);
  if (venue.photo_url || ![latitude, longitude].every(Number.isFinite)) return null;
  const map = document.createElement('div');
  map.className = 'detail-local-map';
  map.dataset.venueId = venue.venue_id;
  map.dataset.latitude = String(latitude);
  map.dataset.longitude = String(longitude);
  map.dataset.zoom = '15';
  map.dataset.markerKind = markerKind(state.snapshot, state.gameId, venue);
  map.setAttribute('role', 'group');
  map.setAttribute('aria-label', `Local map centered on ${venue.name}`);
  map.setAttribute('aria-busy', 'true');
  return map;
}

function takeReusableDetailLocalMap(venue) {
  if (venue.photo_url) return null;
  const map = dom.venueDetail.querySelector(':scope > .detail-hero > .detail-local-map');
  const latitude = Number(venue.latitude);
  const longitude = Number(venue.longitude);
  const reusable = map?.dataset.venueId === venue.venue_id &&
    Number(map.dataset.latitude) === latitude &&
    Number(map.dataset.longitude) === longitude &&
    map.dataset.markerKind === markerKind(state.snapshot, state.gameId, venue);
  if (!reusable) return null;
  map.remove();
  return map;
}

function renderDetailAttendanceCopy(element, copy) {
  const raw = String(copy || '').trim();
  const match = raw.match(/^(\d+)\s+Bear(?:s)?\s+watching here/i);
  element.setAttribute('aria-label', raw);
  if (!match) {
    element.textContent = raw;
    return;
  }
  const number = Number(match[1]);
  const numeral = document.createElement('span');
  numeral.className = 'bear-count__number';
  numeral.textContent = String(number);
  const label = document.createElement('span');
  label.className = 'bear-count__label';
  label.textContent = number === 1 ? 'Bear watching here' : 'Bears watching here';
  element.replaceChildren(numeral, label);
}

function createDetailActionRow(venue) {
  const row = document.createElement('div');
  row.className = 'action-row detail-primary-actions';
  row.dataset.venueId = venue.venue_id;

  const intent = document.createElement('button');
  intent.type = 'button';
  intent.className = 'primary-button intent-button';
  intent.dataset.venueId = venue.venue_id;
  intent.textContent = 'I’ll be here';
  intent.disabled = true;

  const share = document.createElement('button');
  share.type = 'button';
  share.className = 'secondary-button detail-share';
  share.textContent = 'Share';
  share.addEventListener('click', () => shareVenue(venue));
  if (!isDirectoryView(state.snapshot, state.gameId)) row.append(intent);
  row.append(share);
  return row;
}

function createDetailContribution() {
  // Secondary maintenance actions use a native disclosure; the individual
  // existing contribution destinations remain available without new routing.
  const disclosure = document.createElement('details');
  disclosure.className = 'detail-contribution';
  disclosure.hidden = true;
  const summary = document.createElement('summary');
  summary.className = 'detail-contribution__summary';
  summary.textContent = 'Help improve this listing';
  const actions = document.createElement('div');
  actions.className = 'detail-contribution__actions';
  disclosure.append(summary, actions);
  return disclosure;
}

function legacyCopyText(text) {
  const proxy = document.createElement('textarea');
  proxy.className = 'copy-proxy';
  proxy.value = text;
  proxy.readOnly = true;
  proxy.setAttribute('aria-hidden', 'true');
  document.body.append(proxy);
  proxy.focus();
  proxy.select();
  proxy.setSelectionRange(0, proxy.value.length);
  let copied = false;
  try { copied = typeof document.execCommand === 'function' && document.execCommand('copy') === true; } catch (_) {}
  proxy.remove();
  return copied;
}

function restoreManualCopyFocus() {
  const target = manualCopyReturnFocus;
  manualCopyReturnFocus = null;
  if (!(target instanceof HTMLElement)) return;
  let attempt = 0;
  const restore = () => {
    if (!target.isConnected) return;
    target.focus({ preventScroll: true });
    if (document.activeElement !== target && attempt < 4) {
      attempt += 1;
      requestAnimationFrame(restore);
    }
  };
  restore();
}

function restoreManualCopyFocusAfterClose() {
  const restoreWhenClosed = () => {
    if (dom.manualCopyDialog?.open) {
      requestAnimationFrame(restoreWhenClosed);
      return;
    }
    restoreManualCopyFocus();
  };
  requestAnimationFrame(restoreWhenClosed);
}

function showManualCopy(text, returnFocus = null) {
  if (!dom.manualCopyDialog || !dom.manualCopyInput) return;
  manualCopyReturnFocus = returnFocus instanceof HTMLElement && returnFocus.isConnected
    ? returnFocus
    : document.activeElement instanceof HTMLElement ? document.activeElement : null;
  dom.manualCopyInput.value = text;
  if (!dom.manualCopyDialog.open) dom.manualCopyDialog.showModal();
  requestAnimationFrame(() => {
    dom.manualCopyInput.focus({ preventScroll: true });
    dom.manualCopyInput.select();
  });
}

function buildVenueShareUrl(venue, game) {
  const slug = gameRouteParam(game);
  if (!slug) return buildVenueUrl(venue.slug, game, location.href);

  const url = new URL(`/share/${encodeURIComponent(slug)}/`, location.origin);
  url.searchParams.set('venue', venue.slug);
  return url.href;
}

function buildVenueSharePayload(venue) {
  const game = selectedGame();
  const url = buildVenueShareUrl(venue, game);
  const party = getWatchParty(state.snapshot, state.gameId, venue.venue_id);
  if (siteMode(state.snapshot) === 'directory') return {
    title: `${venue.name} · ${ACTIVE_INSTANCE_CONFIG.identity.productName}`,
    text: `Find ${venue.name} on ${ACTIVE_INSTANCE_CONFIG.identity.productName}: ${url}`
  };
  return {
    title: `${party ? 'Watch Party at ' : ''}${venue.name} · Cal Golden Bars`,
    text: buildVenueShareMessage({
      venueName: venue.name,
      opponentName: game?.opponent_name,
      hasWatchParty: Boolean(party),
      url
    })
  };
}

async function shareVenue(venue) {
  const payload = buildVenueSharePayload(venue);
  const returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  let nativeShareAvailable = typeof navigator.share === 'function';
  if (nativeShareAvailable && typeof navigator.canShare === 'function') {
    try { nativeShareAvailable = navigator.canShare(payload); } catch (_) { nativeShareAvailable = false; }
  }
  const result = await shareOrCopy({
    payload,
    copyText: payload.text,
    share: nativeShareAvailable ? (sharePayload) => navigator.share(sharePayload) : null,
    writeClipboard: typeof navigator.clipboard?.writeText === 'function'
      ? (text) => navigator.clipboard.writeText(text)
      : null,
    legacyCopy: legacyCopyText
  });

  if (result.method === 'clipboard' || result.method === 'legacy-copy') showStatus('Message copied');
  else if (result.method === 'manual') showManualCopy(result.text, returnFocus);
  return result;
}

async function openSelectedWatchPartyForm() {
  const module = await import('./watch-party-form.js');
  return module.openSelectedWatchPartyForm({ app: window.CGBApp, documentObject: document, windowObject: window });
}

function renderSelectedCard() {
  const venue = selectedVenue();
  dom.traySelected.replaceChildren();
  if (!venue) {
    setTrayState(isMobileLayout() && state.trayState !== 'full' ? 'peek' : 'full');
    return;
  }
  const ranked = rankVenues(state.snapshot, state.gameId, state.origin);
  const distance = ranked.find((item) => item.venue.venue_id === venue.venue_id)?.distance;
  const card = createSelectedVenueCard({
    state,
    venue,
    game: selectedGame(),
    mobile: isMobileLayout(),
    distance,
    detailHref: buildVenueUrl(venue.slug, selectedGame(), location.href),
    directionsHref: venueDirectionsUrl(venue),
    onCollapse: () => setTrayState('peek', { animate: true }),
    onShare: () => shareVenue(venue),
    onPlanWatchParty: () => openSelectedWatchPartyForm(),
    documentObject: document
  });
  dom.traySelected.append(card);
}

function renderLocationControl() {
  const presentation = nearbyLocationControlPresentation({
    origin: state.origin,
    nearbyOrigin: state.nearbyOrigin,
    query: state.listQuery,
    radiusMiles: NEARBY_RADIUS_MILES
  });
  const { usingNearby, browsingAll } = presentation;
  dom.listLocationNearby.setAttribute('aria-pressed', String(usingNearby));
  dom.listLocationAll.setAttribute('aria-pressed', String(browsingAll));
  dom.listLocationNearby.setAttribute('aria-label', presentation.nearbyLabel);
  dom.listLocationAll.setAttribute('aria-label', presentation.allLabel);
}

function locationCardSignature({ venue, party, fanCount, distance }) {
  return JSON.stringify({
    venue,
    party: party || null,
    fanCount,
    directory: isDirectoryView(state.snapshot, state.gameId),
    distance: Number.isFinite(distance) ? Number(distance.toFixed(2)) : null
  });
}

function createLocationCard({ venue, party, fanCount, distance }, signature) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'location-card';
  button.dataset.venueId = venue.venue_id;
  button.dataset.publicSignature = signature;
  const top = document.createElement('div');
  top.className = 'location-card__top';
  const info = document.createElement('div');
  info.append(createBadges(venue, party));
  const name = document.createElement('strong');
  name.textContent = venue.name;
  info.append(name);
  const meta = document.createElement('span');
  meta.textContent = [venue.city, venue.region, formatVenueDistance(distance)].filter(Boolean).join(' · ');
  info.append(meta);
  top.append(info);
  const count = document.createElement('span');
  count.className = 'location-card__count';
  const game = selectedGame();
  renderListAttendanceCount(count, {
    count: fanCount,
    game,
    seasonCount: getVenueSeasonCount(state.snapshot, game?.season, venue.venue_id),
    mobile: isMobileLayout()
  });
  if (!isDirectoryView(state.snapshot, state.gameId)) top.append(count);
  button.append(top);
  if (party) {
    const host = document.createElement('span');
    host.className = 'location-card__party';
    host.textContent = `Hosted by ${party.organizer_name}`;
    button.append(host);
  } else if (venue.short_description) {
    const desc = document.createElement('span');
    desc.className = 'location-card__description';
    desc.textContent = venue.short_description;
    button.append(desc);
  }
  button.addEventListener('click', () => selectVenue(venue.venue_id));
  return button;
}

function reconcileLocationList(nodes) {
  nodes.forEach((node, index) => {
    const current = dom.locationList.children[index] || null;
    if (current !== node) dom.locationList.insertBefore(node, current);
  });
  while (dom.locationList.children.length > nodes.length) {
    dom.locationList.lastElementChild.remove();
  }
}

function renderLocationList(query = state.listQuery) {
  renderLocationControl();
  const ranked = rankedVisibleVenues(query);
  dom.listHeading.textContent = query
    ? `${ranked.length} matching ${ranked.length === 1 ? 'location' : 'locations'}`
    : state.origin
      ? `${ranked.length} ${ranked.length === 1 ? 'location' : 'locations'} within ${NEARBY_RADIUS_MILES} miles`
      : ACTIVE_INSTANCE_CONFIG.copy.findCrowd;

  if (!ranked.length) {
    const empty = document.createElement('section');
    empty.className = 'empty-state';
    if (state.origin && !query) {
      const heading = document.createElement('strong');
      heading.textContent = `No listed Cal gathering locations within ${NEARBY_RADIUS_MILES} miles.`;
      const guidance = document.createElement('p');
      guidance.textContent = 'Try another city or ZIP, or choose All locations to browse every mapped location.';
      empty.append(heading, guidance);
    } else {
      empty.textContent = 'No mapped locations match this search.';
    }
    reconcileLocationList([empty]);
    return;
  }

  const existing = new Map(
    [...dom.locationList.querySelectorAll('.location-card[data-venue-id]')]
      .map((card) => [card.dataset.venueId, card])
  );
  const cards = ranked.map((entry) => {
    const signature = locationCardSignature(entry);
    const current = existing.get(entry.venue.venue_id);
    const card = current?.dataset.publicSignature === signature
      ? current
      : createLocationCard(entry, signature);
    card.dataset.selected = String(entry.venue.venue_id === state.selectedVenueId);
    return card;
  });
  reconcileLocationList(cards);
}

function renderTray() {
  renderSelectedCard();
  renderLocationList();
}

function disposeMapForDetail() {
  if (state.mapLayoutFrame !== null) {
    cancelAnimationFrame(state.mapLayoutFrame);
    state.mapLayoutFrame = null;
  }
  clearVenueVisibilitySchedule();
  state.markers.forEach((marker) => marker.remove());
  state.markers.clear();
  state.userMarker?.remove();
  state.userMarker = null;
  state.map?.remove?.();
  state.map = null;
}

function placeVenueProfile(mobile) {
  if (mobile) {
    if (dom.venueDetail.parentElement !== dom.detailShell) dom.detailShell.append(dom.venueDetail);
    return;
  }
  if (dom.venueDetail.parentElement !== dom.traySelected) dom.traySelected.replaceChildren(dom.venueDetail);
}

function renderVenueProfile() {
  const venue = selectedVenue();
  if (!state.detailMode || !venue) return;
  const mobile = isMobileLayout();
  const game = selectedGame();

  placeVenueProfile(mobile);
  if (mobile) {
    disposeMapForDetail();
    document.body.dataset.view = 'detail';
    dom.mapView.hidden = true;
    dom.detailView.hidden = false;
    dom.detailView.setAttribute('aria-busy', 'true');
    dom.detailBack.href = buildGameUrl(game, location.href);
  } else {
    document.body.dataset.view = 'map';
    delete document.body.dataset.detailState;
    dom.mapView.hidden = false;
    dom.detailView.hidden = true;
    dom.detailView.setAttribute('aria-busy', 'false');
    setTrayState('selected');
  }

  const party = getWatchParty(state.snapshot, state.gameId, venue.venue_id);
  const count = getFanCount(state.snapshot, state.gameId, venue.venue_id);
  const activityPresentation = venueActivityPresentation({
    snapshot: state.snapshot,
    game,
    venue,
    currentCopy: bearCountCopy(count)
  });

  const localMap = takeReusableDetailLocalMap(venue) || createDetailLocalMap(venue);
  dom.venueDetail.replaceChildren();
  dom.venueDetail.dataset.venueId = venue.venue_id;
  dom.venueDetail.dataset.profilePresentation = mobile ? 'mobile' : 'desktop';
  const hero = document.createElement('header');
  hero.className = `detail-hero${venue.photo_url ? '' : ' detail-hero--no-photo'}`;
  if (localMap) hero.append(localMap);
  hero.append(createBadges(venue, party));
  const title = document.createElement('h1');
  title.textContent = venue.name;
  hero.append(title);

  const streetAddress = [venue.address_line_1, venue.address_line_2].filter(Boolean).join(', ');
  const addressLabel = (streetAddress
    ? [streetAddress, venue.city, venue.region, venue.postal_code].filter(Boolean).join(', ')
    : [venue.city, venue.region].filter(Boolean).join(', ')) || venue.name;
  const address = document.createElement('p');
  address.className = 'detail-address';
  const directions = document.createElement('a');
  directions.className = 'detail-directions-inline';
  directions.href = venueDirectionsUrl(venue);
  directions.target = '_blank';
  directions.rel = 'noopener';
  directions.append(createIcon('directions'), document.createTextNode(addressLabel));
  address.append(directions);
  hero.append(address);

  if (venue.website_url) {
    const addressActions = document.createElement('div');
    addressActions.className = 'detail-address-actions';
    const website = document.createElement('a');
    website.className = 'detail-website-inline';
    website.href = venue.website_url;
    website.target = '_blank';
    website.rel = 'noopener';
    website.append(createIcon('external'), document.createTextNode('Visit venue website'));
    addressActions.append(website);
    hero.append(addressActions);
  }
  if (venue.short_description && !legacyActivitySeason(venue)) {
    const description = document.createElement('p');
    description.className = 'detail-description';
    description.textContent = venue.short_description;
    hero.append(description);
  }
  dom.venueDetail.append(hero);

  const activity = document.createElement('section');
  activity.className = 'activity-card';
  const current = document.createElement('strong');
  renderDetailAttendanceCopy(current, activityPresentation.primary);
  activity.append(current);
  const historical = document.createElement('p');
  historical.hidden = activityPresentation.secondary.length === 0;
  activityPresentation.secondary.forEach((line, index) => {
    if (index > 0) historical.append(document.createElement('br'));
    historical.append(document.createTextNode(line));
  });
  activity.append(historical);
  if (activityPresentation.primary || activityPresentation.secondary.length) dom.venueDetail.append(activity);

  dom.venueDetail.append(createDetailContribution());
  dom.venueDetail.append(createDetailActionRow(venue));
}

function emitRendered() {
  emitAppEvent('rendered', {
    snapshot: state.snapshot,
    gameId: state.gameId,
    selectedVenueId: state.selectedVenueId,
    detailMode: state.detailMode
  });
}

function renderSnapshotRefresh({
  changedVenueIds = [],
  gamesChanged = false,
  selectionChanged = false,
  directEntryChanged = false,
  modeChanged = false
} = {}) {
  if (!state.snapshot) return;
  if (modeChanged || (siteMode(state.snapshot) === 'directory' && selectedGame()?.game_status !== 'completed' && state.gameId)) {
    const requested = new URLSearchParams(location.search).get('game');
    state.gameId = resolveSiteGame(state.snapshot, requested)?.game_id || null;
    if (!state.detailMode && isDirectoryView(state.snapshot, state.gameId) && selectedVenue()?.venue_type !== 'cal_bar') {
      state.selectedVenueId = null;
      setTrayState('peek');
    }
    renderAll();
    return;
  }
  const affected = new Set(changedVenueIds);
  const selectedAffected = Boolean(state.selectedVenueId) &&
    affected.has(state.selectedVenueId);

  renderHeaderAndStats();
  if (gamesChanged) renderGameDialog();
  const mobile = isMobileLayout();
  if (state.detailMode) {
    if (selectedAffected || gamesChanged || selectionChanged || directEntryChanged) {
      renderVenueProfile();
    }
    if (!mobile) renderLocationList();
  } else {
    if (state.trayState === 'selected' &&
        (selectedAffected || gamesChanged || selectionChanged)) {
      renderSelectedCard();
    }
    renderLocationList();
  }
  renderMarkers();
  emitRendered();
}

function renderAll() {
  if (!state.snapshot) return;
  renderHeaderAndStats();
  renderGameDialog();
  const mobile = isMobileLayout();

  if (!mobile && state.selectedVenueId && !state.detailMode && state.trayState !== 'full') {
    state.detailMode = true;
  }

  if (state.detailMode) {
    renderVenueProfile();
    if (!mobile) {
      renderLocationList();
      if (state.map) renderMarkers();
      else initMap();
      scheduleSelectedVenueVisibility();
    }
  } else {
    document.body.dataset.view = 'map';
    delete document.body.dataset.detailState;
    dom.mapView.hidden = false;
    dom.detailView.hidden = true;
    renderTray();
    if (state.map) renderMarkers();
    else initMap();
  }
  emitRendered();
}

function showLocations() {
  invalidateAreaSearch();
  state.detailMode = false;
  setTrayState('full', { animate: isMobileLayout() });
  updateRouteForGame();
  renderAll();
}

function showSelectedVenue() {
  if (!state.selectedVenueId) {
    setTrayState('peek');
    return;
  }
  if (isMobileLayout()) {
    setTrayState('selected', { animate: true });
    return;
  }
  state.detailMode = true;
  setTrayState('selected');
  updateRouteForGame();
  renderAll();
}

function showAllLocations() {
  invalidateAreaSearch();
  const savedLocation = Boolean(rememberNearbyOrigin());
  state.listQuery = '';
  state.origin = null;
  dom.searchInput.value = '';
  dom.searchDropdown.hidden = true;
  state.detailMode = false;
  setTrayState('full');
  updateRouteForGame();
  renderAll();
  showStatus(savedLocation
    ? 'Showing all mapped locations. Your location is saved for Nearby.'
    : 'Showing all mapped locations');
  return savedLocation;
}

function showNearbyLocations({ trayState = 'full', focus = true, preserveSelectedProfile = false } = {}) {
  invalidateAreaSearch();
  const remembered = normalizedUserLocation(state.nearbyOrigin);
  if (!remembered) return false;
  state.nearbyOrigin = remembered;
  state.origin = { ...remembered };
  state.listQuery = '';
  dom.searchInput.value = '';
  dom.searchDropdown.hidden = true;
  if (!preserveSelectedProfile) state.detailMode = false;
  setTrayState(trayState);
  updateRouteForGame();
  const nearby = rankNearbyVenues(state.snapshot, state.gameId, state.origin, NEARBY_RADIUS_MILES);
  renderAll();
  if (focus) requestAnimationFrame(() => focusLocation(state.origin, nearby));
  showStatus(nearby.length
    ? `Showing ${nearby.length} ${nearby.length === 1 ? 'location' : 'locations'} within ${NEARBY_RADIUS_MILES} miles using your saved location`
    : `No listed locations within ${NEARBY_RADIUS_MILES} miles of your saved location`);
  return true;
}

function locateOnMap() {
  invalidateAreaSearch();
  const mobile = isMobileLayout();
  const preserveSelectedProfile = Boolean(state.selectedVenueId) &&
    (mobile ? state.trayState === 'selected' : state.detailMode);
  const nextTrayState = preserveSelectedProfile ? 'selected' : mobile ? 'peek' : 'full';
  if (!normalizedUserLocation(state.origin) && showNearbyLocations({
    trayState: nextTrayState,
    focus: true,
    preserveSelectedProfile
  })) return;
  if (!navigator.geolocation) return showStatus('Location is not available in this browser');

  const requestSequence = areaSearchSequence;
  dom.nearMe.disabled = true;
  showStatus('Finding your location…', 5000);
  navigator.geolocation.getCurrentPosition((position) => {
    if (requestSequence !== areaSearchSequence) {
      dom.nearMe.disabled = false;
      return;
    }
    state.origin = { lat: position.coords.latitude, lon: position.coords.longitude, label: 'your location' };
    rememberNearbyOrigin();
    state.listQuery = '';
    if (!preserveSelectedProfile) state.detailMode = false;
    dom.searchInput.value = '';
    dom.searchDropdown.hidden = true;
    setTrayState(nextTrayState);
    updateRouteForGame();
    const nearby = rankNearbyVenues(state.snapshot, state.gameId, state.origin, NEARBY_RADIUS_MILES);
    renderAll();
    requestAnimationFrame(() => focusLocation(state.origin, nearby));
    dom.nearMe.disabled = false;
    showStatus(nearby.length
      ? `Showing ${nearby.length} ${nearby.length === 1 ? 'location' : 'locations'} within ${NEARBY_RADIUS_MILES} miles`
      : `No listed locations within ${NEARBY_RADIUS_MILES} miles of your location`);
  }, () => {
    dom.nearMe.disabled = false;
    if (requestSequence !== areaSearchSequence) return;
    showStatus('Location permission was not available');
  }, { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 });
}

function focusReturnedDetailVenue(venue) {
  const longitude = Number(venue?.longitude);
  const latitude = Number(venue?.latitude);
  if (![longitude, latitude].every(Number.isFinite)) return;

  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      if ((state.detailMode && isMobileLayout()) || state.selectedVenueId !== venue.venue_id || !state.map) return;
      const currentZoom = Number(state.map.getZoom?.()) || 0;
      state.map.easeTo({
        center: [longitude, latitude],
        zoom: Math.max(currentZoom, 11),
        duration: REDUCED_MOTION ? 0 : 420,
        essential: true
      });
      scheduleSelectedVenueVisibility();
    });
  });
}

function returnToMapFromDetail(event) {
  const venue = selectedVenue();
  if (!state.detailMode || !venue) return;
  event.preventDefault();
  if (!isMobileLayout()) return;
  state.detailMode = false;
  setTrayState('selected');
  updateRouteForGame();
  renderAll();
  focusReturnedDetailVenue(venue);
}

function restoreSelection({ preserveCurrentWhenEmpty = false } = {}) {
  const before = state.selectedVenueId;
  restoreSelectedVenueFromFanIntent({ preserveCurrentWhenEmpty });
  if (!state.detailMode) setTrayState(state.trayState);
  return before !== state.selectedVenueId;
}

async function geocode(query, signal) {
  const url = new URL(`https://api.maptiler.com/geocoding/${encodeURIComponent(query)}.json`);
  url.searchParams.set('key', MAPTILER_KEY);
  url.searchParams.set('language', 'en');
  url.searchParams.set('limit', '5');
  url.searchParams.set('autocomplete', 'false');
  url.searchParams.set('country', 'us');
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error('Location search failed');
  const data = await response.json();
  const features = Array.isArray(data?.features) ? data.features : [];
  const result = firstUsMapTilerResult(features, query);
  if (result) return result;
  throw new Error('Location not found');
}

function queryMatchesMappedLocationField(query) {
  const normalizedQuery = normalizeSearchText(query);
  if (!normalizedQuery) return false;
  return (isDirectoryView(state.snapshot, state.gameId) ? directoryVenues(state.snapshot) : state.snapshot.venues).some((venue) =>
    [venue.city, venue.region, venue.postal_code, venue.address_line_1]
      .some((value) => normalizeSearchText(value).includes(normalizedQuery))
  );
}

async function runSearch(query) {
  const normalizedQuery = query.trim();
  if (!normalizedQuery) return;
  invalidateAreaSearch();
  const sequence = areaSearchSequence;

  const mappedMatches = rankVenues(state.snapshot, state.gameId, state.origin, normalizedQuery);
  const exact = findExactVenueMatch(mappedMatches.map(({ venue }) => venue), normalizedQuery);
  resetSearchHelper();
  dom.searchDropdown.hidden = true;

  if (exact) {
    state.origin = null;
    state.listQuery = '';
    renderUserMarker();
    selectVenue(exact.venue_id);
    return;
  }

  if (mappedMatches.length && !queryMatchesMappedLocationField(normalizedQuery)) {
    state.selectedVenueId = null;
    state.detailMode = false;
    state.origin = null;
    state.listQuery = normalizedQuery;
    updateRouteForGame();
    renderUserMarker();
    renderLocationList();
    renderMarkers();
    setTrayState('full');
    showStatus(`${mappedMatches.length} mapped ${mappedMatches.length === 1 ? 'location matches' : 'locations match'} your search`);
    emitRendered();
    return;
  }

  showStatus('Finding that area…', 5000);
  const controller = new AbortController();
  areaSearchController = controller;
  const timeout = window.setTimeout(() => controller.abort(), AREA_SEARCH_TIMEOUT_MS);
  try {
    const origin = await geocode(normalizedQuery, controller.signal);
    if (sequence !== areaSearchSequence || dom.searchInput.value.trim() !== normalizedQuery) return;
    state.selectedVenueId = null;
    state.detailMode = false;
    state.origin = origin;
    state.listQuery = '';
    updateRouteForGame();
    renderUserMarker();
    const nearby = rankedVisibleVenues();
    renderLocationList();
    renderMarkers();
    setTrayState('full');
    state.map?.easeTo({
      center: [state.origin.lon, state.origin.lat],
      zoom: 10,
      duration: REDUCED_MOTION ? 0 : 500
    });
    showStatus(nearby.length
      ? `Showing ${nearby.length} ${nearby.length === 1 ? 'location' : 'locations'} within ${NEARBY_RADIUS_MILES} miles of ${state.origin.label}`
      : `No listed locations within ${NEARBY_RADIUS_MILES} miles of ${state.origin.label}`);
    emitRendered();
  } catch (error) {
    if (sequence !== areaSearchSequence || error?.name === 'AbortError') return;
    showStatus('Location not found');
  } finally {
    window.clearTimeout(timeout);
    if (areaSearchController === controller) areaSearchController = null;
  }
}

function resetSearchHelper() {
  if (searchHelperTimer !== null) {
    window.clearTimeout(searchHelperTimer);
    searchHelperTimer = null;
  }
  searchHelperReady = false;
  if (dom.addLocationSearch) dom.addLocationSearch.hidden = true;
}

function scheduleSearchHelper() {
  resetSearchHelper();
  const query = dom.searchInput.value.trim();
  if (!query || state.searchMode !== 'existing') return;
  searchHelperTimer = window.setTimeout(() => {
    searchHelperTimer = null;
    if (dom.searchInput.value.trim() !== query || state.searchMode !== 'existing') return;
    searchHelperReady = true;
    renderSuggestions();
  }, SEARCH_HELPER_DEBOUNCE_MS);
}

function renderSuggestions() {
  const query = dom.searchInput.value.trim();
  const mobileSearchSurface = isMobileLayout() && document.body.dataset.commandSurface === 'search';
  dom.suggestions.replaceChildren();
  const showAddLocationAction = state.searchMode === 'existing' && searchHelperReady && Boolean(query);
  dom.addLocationSearch.hidden = !showAddLocationAction;
  if (!query) {
    resetSearchHelper();
    dom.searchDropdown.hidden = true;
    if (mobileSearchSurface) return;
    state.listQuery = '';
    renderLocationList();
    renderMarkers();
    emitRendered();
    return;
  }

  const matches = rankVenues(state.snapshot, state.gameId, state.origin, query).slice(0, 5);
  matches.forEach(({ venue, party }) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.venueId = venue.venue_id;
    const name = document.createElement('strong');
    name.textContent = venue.name;
    const locationLine = document.createElement('span');
    locationLine.textContent = `${party ? 'Watch Party · ' : ''}${venue.city}, ${venue.region}`;
    button.append(name, locationLine);
    button.addEventListener('click', () => {
      resetSearchHelper();
      dom.searchInput.value = venue.name;
      state.origin = null;
      state.listQuery = '';
      dom.searchDropdown.hidden = true;
      renderUserMarker();
      selectVenue(venue.venue_id);
    });
    dom.suggestions.append(button);
  });
  dom.searchDropdown.hidden = matches.length === 0 && !showAddLocationAction;
  if (mobileSearchSurface) return;
  state.listQuery = query;
  renderLocationList();
  renderMarkers();
  emitRendered();
}

function wireTrayDrag() {
  let gesture = null;
  let suppressNextClick = false;

  const suppressGeneratedClick = () => {
    suppressNextClick = true;
    window.setTimeout(() => { suppressNextClick = false; }, 350);
  };

  const measureHiddenContentHeight = (element) => {
    if (!element) return 0;
    const wasHidden = element.hidden;
    const previous = {
      position: element.style.position,
      visibility: element.style.visibility,
      pointerEvents: element.style.pointerEvents,
      width: element.style.width
    };
    if (wasHidden) element.hidden = false;
    element.style.position = 'absolute';
    element.style.visibility = 'hidden';
    element.style.pointerEvents = 'none';
    element.style.width = `${Math.max(0, dom.tray?.clientWidth || window.innerWidth)}px`;
    const height = element.scrollHeight;
    element.style.position = previous.position;
    element.style.visibility = previous.visibility;
    element.style.pointerEvents = previous.pointerEvents;
    element.style.width = previous.width;
    if (wasHidden) element.hidden = true;
    return height;
  };

  const restingHeights = () => {
    const viewportHeight = window.visualViewport?.height || window.innerHeight;
    const currentHeight = dom.tray?.getBoundingClientRect().height || 0;
    const handleHeight = dom.trayHandle?.getBoundingClientRect().height || 24;
    const freeHeight = dom.tray?.classList.contains('tray--free');
    const peekContentHeight = measureHiddenContentHeight(dom.trayPeek);
    const measuredPeekHeight = Math.max(96, peekContentHeight + Math.max(24, handleHeight));
    const peekHeight = state.trayState === 'peek' && !freeHeight
      ? currentHeight
      : measuredPeekHeight;
    const configuredSelectedHeight = Number.parseFloat(
      dom.tray?.style.getPropertyValue('--cgb-selected-tray-max-height') || ''
    );
    const fallbackSelectedHeight = Math.max(
      peekHeight,
      Math.min(viewportHeight * 0.58, 520)
    );
    const canonicalSelectedHeight = Number.isFinite(configuredSelectedHeight) && configuredSelectedHeight > 0
      ? configuredSelectedHeight
      : fallbackSelectedHeight;
    const selectedHeight = state.trayState === 'selected' && !freeHeight
      ? currentHeight
      : canonicalSelectedHeight;
    const heights = { peek: peekHeight };
    if (state.selectedVenueId) heights.selected = Math.max(peekHeight, selectedHeight || currentHeight);
    return heights;
  };

  const applyGestureHeight = (height) => {
    if (!dom.tray) return;
    dom.tray.style.setProperty('--tray-drag-height', `${height}px`);
  };

  const cleanupTransientGeometry = () => {
    dom.tray?.classList.remove('tray--gesture', 'tray--gesture-settling');
    dom.tray?.style.removeProperty('--tray-drag-height');
    state.map?.resize();
    scheduleSelectedVenueVisibility();
  };

  const commitFreeHeight = (height) => {
    if (!dom.tray || !Number.isFinite(height)) return;
    dom.tray.classList.remove('tray--gesture', 'tray--gesture-settling');
    dom.tray.style.removeProperty('--tray-drag-height');
    dom.tray.classList.add('tray--free');
    dom.tray.style.setProperty('--tray-free-height', `${height}px`);
    state.map?.resize();
    scheduleSelectedVenueVisibility();
  };

  const settleTo = (nextState, _targetHeight, { currentHeight = null } = {}) => {
    if (!dom.tray) return;
    const fromHeight = Number.isFinite(currentHeight)
      ? currentHeight
      : dom.tray.getBoundingClientRect().height;

    // Hand off from transient pointer geometry before measuring the canonical
    // destination, then force the starting height into layout before setting the
    // target. This avoids depending on a requestAnimationFrame between pointer
    // release/click and the state transition.
    dom.tray.classList.remove('tray--gesture', 'tray--gesture-settling');
    dom.tray.style.removeProperty('--tray-drag-height');
    setTrayState(nextState);
    if (nextState === 'selected') emitRendered();

    const renderedTargetHeight = dom.tray.getBoundingClientRect().height;
    const configuredSelectedHeight = Number.parseFloat(
      dom.tray.style.getPropertyValue('--cgb-selected-tray-max-height') || ''
    );
    const targetHeight = nextState === 'selected' && Number.isFinite(configuredSelectedHeight) && configuredSelectedHeight > 0
      ? configuredSelectedHeight
      : nextState === 'selected' && Number.isFinite(_targetHeight) && _targetHeight > 0
        ? _targetHeight
        : renderedTargetHeight;
    if (
      REDUCED_MOTION ||
      !Number.isFinite(targetHeight) ||
      Math.abs(fromHeight - targetHeight) < 1
    ) {
      state.map?.resize();
      scheduleSelectedVenueVisibility();
      return;
    }

    let finished = false;
    let fallbackTimer = null;
    const finish = (event) => {
      if (finished || (event && (event.target !== dom.tray || event.propertyName !== 'height'))) return;
      finished = true;
      if (fallbackTimer !== null) window.clearTimeout(fallbackTimer);
      dom.tray.removeEventListener('transitionend', finish);
      dom.tray.removeEventListener('transitioncancel', finish);
      dom.tray.classList.remove('tray--state-transition');
      dom.tray.style.removeProperty('--tray-transition-height');
      if (activeTrayHeightTransition === finish) activeTrayHeightTransition = null;
      state.map?.resize();
      scheduleSelectedVenueVisibility();
    };

    activeTrayHeightTransition = finish;
    dom.tray.classList.add('tray--state-transition');
    dom.tray.style.setProperty('--tray-transition-height', `${fromHeight}px`);
    void dom.tray.offsetHeight;
    dom.tray.addEventListener('transitionend', finish);
    dom.tray.addEventListener('transitioncancel', finish);
    dom.tray.style.setProperty('--tray-transition-height', `${targetHeight}px`);
    fallbackTimer = window.setTimeout(() => finish(), 260);
  };

  const finishGesture = (event, cancelled = false, force = false) => {
    if (!gesture || (!force && event.pointerId !== gesture.pointerId) || !dom.tray) return;
    const current = gesture;
    gesture = null;
    if (cancelled) {
      setTrayState(current.startState);
      if (Number.isFinite(current.startFreeHeight)) commitFreeHeight(current.startFreeHeight);
      else cleanupTransientGeometry();
      return;
    }

    if (!current.moved) {
      if (Number.isFinite(current.startFreeHeight)) commitFreeHeight(current.startFreeHeight);
      else cleanupTransientGeometry();
      return;
    }

    const renderedHeight = dom.tray.getBoundingClientRect().height;
    const sinceLastMove = Math.max(0, event.timeStamp - current.latestTime);
    const velocityY = sinceLastMove > 80 ? 0 : current.velocityY;
    const nextState = trayReleaseState({
      startState: current.startState,
      height: renderedHeight,
      velocityY,
      restingHeights: current.restingHeights
    });
    suppressGeneratedClick();
    event.preventDefault?.();
    if (nextState) {
      const targetHeight = current.restingHeights[nextState] || current.startHeight;
      settleTo(nextState, targetHeight, { currentHeight: renderedHeight });
      return;
    }

    if (state.selectedVenueId && state.trayState !== 'selected') {
      setTrayState('selected', { preserveFreeHeight: true });
    }
    commitFreeHeight(renderedHeight);
  };

  dom.trayHandle.addEventListener('pointerdown', (event) => {
    if (!isMobileLayout() || !state.selectedVenueId || !dom.tray || event.button > 0) return;
    clearTrayHeightTransition();
    const heights = restingHeights();
    const values = Object.values(heights);
    if (!values.length) return;
    const rect = dom.tray.getBoundingClientRect();
    gesture = {
      pointerId: event.pointerId,
      startState: state.trayState,
      startY: event.clientY,
      latestY: event.clientY,
      latestTime: event.timeStamp,
      velocityY: 0,
      startHeight: rect.height,
      startFreeHeight: dom.tray.classList.contains('tray--free') ? rect.height : null,
      currentHeight: rect.height,
      minHeight: Math.min(...values),
      maxHeight: Math.max(...values),
      restingHeights: heights,
      moved: false
    };
    dom.tray.classList.add('tray--gesture');
    applyGestureHeight(rect.height);
    clearTrayFreeHeight();
    try { dom.trayHandle.setPointerCapture?.(event.pointerId); } catch (_) {}
  });

  const moveGesture = (event) => {
    if (!gesture || event.pointerId !== gesture.pointerId) return;
    const deltaY = event.clientY - gesture.startY;
    gesture.moved ||= Math.abs(deltaY) > 3;
    const elapsed = Math.max(1, event.timeStamp - gesture.latestTime);
    gesture.velocityY = (event.clientY - gesture.latestY) / elapsed;
    gesture.latestY = event.clientY;
    gesture.latestTime = event.timeStamp;
    gesture.currentHeight = clampTrayHeight(
      gesture.startHeight - deltaY,
      gesture.minHeight,
      gesture.maxHeight
    );
    if (
      gesture.startState === 'peek' &&
      state.selectedVenueId &&
      state.trayState === 'peek' &&
      gesture.currentHeight > (gesture.restingHeights.peek || gesture.minHeight) + 4
    ) {
      setTrayState('selected', { preserveFreeHeight: true });
    }
    applyGestureHeight(gesture.currentHeight);
    if (gesture.moved) event.preventDefault();
  };

  // Continue tracking after the finger leaves the 24px handle. Pointer capture is
  // still requested when available, but the gesture must not depend on it.
  document.addEventListener('pointermove', moveGesture, { capture: true, passive: false });
  document.addEventListener('pointerup', (event) => finishGesture(event), { capture: true });
  document.addEventListener('pointercancel', (event) => finishGesture(event, true, true), { capture: true });

  dom.trayHandle.addEventListener('click', (event) => {
    if (!state.selectedVenueId) return;
    if (suppressNextClick) {
      suppressNextClick = false;
      event.preventDefault();
      return;
    }
    state.map?.stop?.();
    const heights = restingHeights();
    const next = state.trayState === 'peek' ? 'selected' : 'peek';
    const targetHeight = heights[next] || heights.peek;
    settleTo(next, targetHeight);
  });
}

function handleViewportClassChange() {
  const mobile = isMobileLayout();
  if (mobile === previousMobileLayout) return;
  previousMobileLayout = mobile;
  if (!mobile && state.selectedVenueId) state.detailMode = true;
  renderAll();
  if (!mobile && state.selectedVenueId) focusReturnedDetailVenue(selectedVenue());
}

function wireEvents() {
  dom.manualCopyInput?.addEventListener('focus', () => dom.manualCopyInput.select());
  dom.manualCopySelect?.addEventListener('click', () => {
    dom.manualCopyInput?.focus({ preventScroll: true });
    dom.manualCopyInput?.select();
  });
  dom.manualCopyDialog?.addEventListener('close', restoreManualCopyFocus);
  dom.manualCopyDialog?.querySelector('form')?.addEventListener('submit', restoreManualCopyFocusAfterClose);
  dom.gameButton.addEventListener('click', () => {
    dom.gameDialog.showModal();
    scrollGameListToCurrent();
  });
  dom.detailBack.addEventListener('click', returnToMapFromDetail);
  dom.browseButton.addEventListener('click', showLocations);
  dom.closeList.addEventListener('click', showSelectedVenue);
  dom.searchForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const query = dom.searchInput.value.trim();
    if (query) runSearch(query);
  });
  dom.searchInput.addEventListener('input', () => {
    invalidateAreaSearch();
    scheduleSearchHelper();
    renderSuggestions();
  });
  dom.searchInput.addEventListener('focus', renderSuggestions);
  dom.searchInput.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      resetSearchHelper();
      dom.searchDropdown.hidden = true;
      dom.searchInput.blur();
    }
  });
  dom.searchForm.addEventListener('focusout', () => {
    requestAnimationFrame(() => {
      if (dom.searchForm.contains(document.activeElement)) return;
      resetSearchHelper();
      dom.searchDropdown.hidden = true;
    });
  });
  document.addEventListener('click', (event) => {
    if (!dom.searchForm.contains(event.target)) {
      resetSearchHelper();
      dom.searchDropdown.hidden = true;
    }
  });
  dom.listLocationAll.addEventListener('click', () => {
    if (state.origin || state.listQuery) showAllLocations();
  });
  dom.listLocationNearby.addEventListener('click', () => {
    if (normalizedUserLocation(state.origin)) return;
    if (showNearbyLocations()) return;
    if (!navigator.geolocation) return showStatus('Location is not available in this browser');
    invalidateAreaSearch();
    const requestSequence = areaSearchSequence;
    dom.listLocationNearby.disabled = true;
    showStatus('Finding your location…', 5000);
    navigator.geolocation.getCurrentPosition((position) => {
      if (requestSequence !== areaSearchSequence) {
        dom.listLocationNearby.disabled = false;
        return;
      }
      state.origin = { lat: position.coords.latitude, lon: position.coords.longitude, label: 'your location' };
      rememberNearbyOrigin();
      state.listQuery = '';
      renderUserMarker();
      const nearby = rankedVisibleVenues();
      renderLocationList();
      renderMarkers();
      setTrayState('full');
      focusLocation(state.origin, nearby);
      dom.listLocationNearby.disabled = false;
      showStatus(nearby.length
        ? `Showing ${nearby.length} ${nearby.length === 1 ? 'location' : 'locations'} within ${NEARBY_RADIUS_MILES} miles`
        : `No listed locations within ${NEARBY_RADIUS_MILES} miles of your location`);
      emitRendered();
    }, () => {
      dom.listLocationNearby.disabled = false;
      if (requestSequence !== areaSearchSequence) return;
      showStatus('Location permission was not available');
    }, { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 });
  });
  dom.nearMe?.addEventListener('click', locateOnMap);
  dom.aboutButton.addEventListener('click', () => dom.aboutDialog.showModal());
  wireTrayDrag();
  observeTrayLayout();
  window.addEventListener('popstate', () => location.reload());
  window.addEventListener('resize', () => {
    state.map?.resize();
    scheduleSelectedVenueVisibility();
  });
  MOBILE_MEDIA.addEventListener?.('change', handleViewportClassChange);
}

async function boot() {
  markCgbPerformance('cgb:boot:start');
  cacheDom();
  wireEvents();
  try {
    await loadSnapshot();
    markCgbPerformance('cgb:snapshot:ready');
    measureCgbPerformance('cgb:boot-to-snapshot-ready', 'cgb:boot:start', 'cgb:snapshot:ready');
    initializeRoute();
    renderAll();
    markCgbPerformance('cgb:render:initial-complete');
    markCgbPerformance('cgb:list-search:usable');
    measureCgbPerformance('cgb:snapshot-ready-to-initial-render', 'cgb:snapshot:ready', 'cgb:render:initial-complete');
    measureCgbPerformance('cgb:boot-to-list-search-usable', 'cgb:boot:start', 'cgb:list-search:usable');
    dom.app.setAttribute('aria-busy', 'false');
    state.publicDataUsable = true;
    markCgbPerformance('cgb:app:ready');
    measureCgbPerformance('cgb:boot-to-app-ready', 'cgb:boot:start', 'cgb:app:ready');
    markApplicationReady();
    if (state.dataSource !== 'live') console.info(`CGB v2 using ${state.dataSource} data.`);
  } catch (error) {
    console.error(error);
    dom.app.setAttribute('aria-busy', 'false');
    if (document.body.dataset.detailState === 'pending') {
      document.body.dataset.detailState = 'ready';
      dom.detailView.setAttribute('aria-busy', 'false');
    }
    showStatus('The location data could not be loaded.', 6000);
    dom.mapFallback.hidden = false;
  }
}

window.CGBApp = Object.freeze({
  mapTilerKey: MAPTILER_KEY,
  getState: () => state,
  getSnapshot: () => state.snapshot,
  render: renderAll,
  renderSnapshotRefresh,
  refreshSnapshot,
  focusLocation,
  showAllLocations,
  showNearbyLocations,
  showLocations,
  setTrayState,
  showSelectedVenue,
  restoreSelection,
  selectGame,
  shareVenue,
  showStatus,
  subscribe: subscribeAppEvent
});

window.CGBPreview = Object.freeze({
  setDataEndpoint(url) {
    storageSet(DATA_ENDPOINT_OVERRIDE_STORAGE_KEY, String(url || '').trim());
    location.reload();
  },
  clearDataEndpoint() {
    storageRemove(DATA_ENDPOINT_OVERRIDE_STORAGE_KEY);
    location.reload();
  },
  clearLastKnownGood() {
    storageRemove(LAST_GOOD_KEY);
  }
});

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot, { once: true });
} else {
  boot();
}
