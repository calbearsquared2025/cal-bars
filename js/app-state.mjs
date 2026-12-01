const PUBLIC_SNAPSHOT_KEYS = [
  'siteMode',
  'venues',
  'games',
  'watchParties',
  'fanCounts',
  'venueHistoryCounts',
  'venueSeasonCounts',
  'fanExperiences'
];

export const appState = {
  snapshot: null,
  gameId: null,
  selectedVenueId: null,
  origin: null,
  nearbyOrigin: null,
  listQuery: '',
  searchMode: 'existing',
  trayState: 'peek',
  map: null,
  locationFocusVenueId: null,
  markers: new Map(),
  userMarker: null,
  detailMode: false,
  publicDataUsable: false,
  dataSource: 'fallback',
  mapLayoutWaitFrames: 0,
  mapLayoutFrame: null,
  venueVisibilityFrame: null,
  trayResizeObserver: null,
  lastTraySize: '',
  fanIntent: {
    browserId: null,
    selections: {},
    pending: null,
    retry: null,
    accountMode: false,
    visibilityByGame: {}
  },
  externalSearch: {
    query: '',
    results: [],
    selected: null,
    pending: false,
    retry: null,
    error: null
  }
};

const listeners = new Map();
let ready = false;
let resolveReady;
const readyPromise = new Promise((resolve) => { resolveReady = resolve; });

export function presentationSnapshot(snapshot) {
  return {
    ...snapshot,
    venues: (snapshot.venues || []).map((venue) => {
      const { verification_status: _verificationStatus, ...presentationVenue } = venue || {};
      return presentationVenue;
    }),
    fanExperiences: Array.isArray(snapshot.fanExperiences) ? snapshot.fanExperiences : []
  };
}

function snapshotPreservingPendingFanIntent(currentSnapshot, nextSnapshot, fanIntent = appState.fanIntent) {
  const next = presentationSnapshot(nextSnapshot || {});
  if (!fanIntent?.pending || !currentSnapshot || !Array.isArray(currentSnapshot.fanCounts)) return next;
  return {
    ...next,
    fanCounts: currentSnapshot.fanCounts.map((row) => ({ ...row }))
  };
}

export function setCanonicalSnapshot(snapshot, dataSource = appState.dataSource) {
  if (!snapshot || typeof snapshot !== 'object') throw new Error('invalid_snapshot');
  const nextSnapshot = snapshotPreservingPendingFanIntent(appState.snapshot, snapshot, appState.fanIntent);

  if (!appState.snapshot) {
    appState.snapshot = nextSnapshot;
  } else {
    PUBLIC_SNAPSHOT_KEYS.forEach((key) => {
      appState.snapshot[key] = nextSnapshot[key];
    });
    if ('schemaVersion' in nextSnapshot) appState.snapshot.schemaVersion = nextSnapshot.schemaVersion;
    if ('generatedAt' in nextSnapshot) appState.snapshot.generatedAt = nextSnapshot.generatedAt;
  }

  appState.dataSource = dataSource;
  return appState.snapshot;
}

export function markApplicationReady() {
  if (ready) return;
  ready = true;
  resolveReady(appState);
  emitAppEvent('ready', { state: appState });
}

export function waitForApplicationReady() {
  return ready ? Promise.resolve(appState) : readyPromise;
}

export function subscribeAppEvent(name, listener) {
  if (typeof listener !== 'function') return () => {};
  const group = listeners.get(name) || new Set();
  group.add(listener);
  listeners.set(name, group);
  return () => {
    group.delete(listener);
    if (group.size === 0) listeners.delete(name);
  };
}

export function emitAppEvent(name, detail = {}) {
  (listeners.get(name) || []).forEach((listener) => listener(detail));
}

export function activeFanIntentVenueId(gameId = appState.gameId) {
  return appState.fanIntent.selections[gameId] || null;
}

export function clearSelectedMapVenue({ allowDetailMode = false } = {}) {
  if ((!allowDetailMode && appState.detailMode) || !appState.selectedVenueId) return false;
  appState.selectedVenueId = null;
  appState.trayState = 'peek';
  appState.locationFocusVenueId = null;
  if (allowDetailMode) appState.detailMode = false;
  return true;
}

// Compatibility hook for existing refresh callers. Fan Intent is attendance state,
// not map-navigation state, so refreshes must never replace the user's map selection.
export function restoreSelectedVenueFromFanIntent(_options = {}) {
  if (appState.detailMode || !appState.snapshot) return appState.selectedVenueId;
  const venueId = appState.selectedVenueId;
  const exists = venueId && appState.snapshot.venues.some((venue) => venue.venue_id === venueId);
  if (venueId && !exists) {
    appState.selectedVenueId = null;
    appState.trayState = 'peek';
    appState.locationFocusVenueId = null;
  }
  return appState.selectedVenueId;
}

export function resetAppStateForTests() {
  appState.snapshot = null;
  appState.gameId = null;
  appState.selectedVenueId = null;
  appState.origin = null;
  appState.nearbyOrigin = null;
  appState.listQuery = '';
  appState.searchMode = 'existing';
  appState.trayState = 'peek';
  appState.locationFocusVenueId = null;
  appState.detailMode = false;
  appState.publicDataUsable = false;
  appState.dataSource = 'fallback';
  appState.fanIntent.browserId = null;
  appState.fanIntent.selections = {};
  appState.fanIntent.pending = null;
  appState.fanIntent.retry = null;
  appState.fanIntent.accountMode = false;
  appState.fanIntent.visibilityByGame = {};
  appState.externalSearch.query = '';
  appState.externalSearch.results = [];
  appState.externalSearch.selected = null;
  appState.externalSearch.pending = false;
  appState.externalSearch.retry = null;
  appState.externalSearch.error = null;
}