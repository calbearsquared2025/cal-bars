import {
  bearCountCopy,
  compactVenueLocation,
  getFanCount,
  isDirectoryView,
  siteMode,
  venueBadgeDescriptors
} from './core.mjs';
import { createIcon } from './icons.mjs';
import { ACTIVE_INSTANCE_CONFIG } from './instance-config.mjs';
import { formatVenueDistance } from './venue-location-presentation.mjs';
import { getVenueSeasonCount, listSeasonActivityCopy, venueActivityPresentation } from './venue-activity-core.mjs';
import { compactListFanCountCopy } from './fan-intent-core.mjs';
import {
  getWatchPartiesForVenueGame,
  markWatchPartyTrayRenderCurrent
} from './watch-party-display-core.mjs';
import { createWatchPartyModule } from './watch-party-renderer.mjs';

function createBadges(venue, party, documentObject) {
  const badges = documentObject.createElement('span');
  badges.className = 'venue-badges';
  venueBadgeDescriptors(venue, party).forEach(({ text, kind }) => {
    const badge = documentObject.createElement('span');
    badge.className = `venue-badge badge--${kind}`;
    badge.textContent = text;
    badges.append(badge);
  });
  return badges;
}

export function selectedAttendanceViewModel({ state, game, venue } = {}) {
  const publicCount = getFanCount(state?.snapshot, state?.gameId, venue?.venue_id);
  const selectedByThisBrowser = state?.fanIntent?.selections?.[state?.gameId] === venue?.venue_id;
  const number = selectedByThisBrowser ? Math.max(publicCount, 1) : publicCount;
  const currentCopy = bearCountCopy(number);
  const presentation = venueActivityPresentation({
    snapshot: state?.snapshot,
    game,
    venue,
    currentCopy
  });

  if (game?.game_status === 'completed' || isDirectoryView(state?.snapshot, state?.gameId)) {
    return {
      kind: 'completed',
      number,
      seasonNumber: game?.game_status === 'completed'
        ? getVenueSeasonCount(state?.snapshot, game.season, venue?.venue_id)
        : 0,
      ariaLabel: presentation.primary,
      primary: presentation.primary,
      secondary: presentation.secondary
    };
  }

  return {
    kind: number === 0 ? 'empty' : 'positive',
    number,
    ariaLabel: currentCopy,
    primary: presentation.primary,
    secondary: presentation.secondary
  };
}

export function renderEmptyAttendancePrompt(count, { hero = false, documentObject = count?.ownerDocument || document } = {}) {
  const prompt = documentObject.createElement(hero ? 'span' : 'strong');
  prompt.className = 'bear-count__prompt';
  prompt.textContent = hero ? 'BE THE FIRST.' : 'Be the first.';
  if (hero) {
    const guidance = documentObject.createElement('span');
    guidance.className = 'bear-count__guidance';
    guidance.textContent = 'Say you’ll be here for this game.';
    count.replaceChildren(prompt, guidance);
  } else {
    const icon = createIcon('users', { className: 'ui-icon bear-count__icon', documentObject });
    count.replaceChildren(icon, prompt);
  }
  return count;
}

export function renderSelectedAttendanceCount(count, view, {
  hero = false,
  pending = false,
  documentObject = count?.ownerDocument || document
} = {}) {
  if (!count || !view) return count;
  count.classList.toggle('bear-count--empty', view.kind === 'empty');
  count.toggleAttribute('aria-busy', pending);
  count.dataset.intentPending = pending ? 'true' : 'false';
  count.setAttribute('aria-label', pending ? `${view.ariaLabel}. Saving attendance.` : view.ariaLabel);
  count.replaceChildren();

  const season = view.kind === 'completed' && view.seasonNumber > 0;
  const number = season ? view.seasonNumber : view.number;
  if (view.kind === 'completed' && !season) {
    count.textContent = view.primary;
  } else if (view.kind === 'empty') {
    renderEmptyAttendancePrompt(count, { hero, documentObject });
  } else {
    const numeral = documentObject.createElement('span');
    numeral.className = 'bear-count__number';
    numeral.textContent = String(number);
    const label = documentObject.createElement('span');
    label.className = 'bear-count__label';
    label.textContent = (number === 1
      ? ACTIVE_INSTANCE_CONFIG.identity.fanSingular
      : ACTIVE_INSTANCE_CONFIG.identity.fanPlural).toUpperCase();
    const attending = documentObject.createElement('span');
    attending.className = 'bear-count__attending';
    attending.textContent = season ? (view.list ? 'WATCHED' : 'WATCHED HERE') : 'ATTENDING';
    const context = documentObject.createElement('span');
    context.className = 'bear-count__context';
    const product = ACTIVE_INSTANCE_CONFIG.identity.productShortName.toUpperCase();
    context.textContent = season
      ? (view.list ? `THIS SEASON · ON ${product}` : 'THIS SEASON')
      : `ON ${product}`;
    count.append(numeral, label, attending, context);
  }

  if (pending) {
    const saving = documentObject.createElement('span');
    saving.className = 'bear-count__pending';
    saving.textContent = 'Saving…';
    count.append(saving);
  }
  return count;
}

/** Keep the List's attendance semantics in sync with the selected Venue Profile. */
export function renderListAttendanceCount(element, { count = 0, game, seasonCount = 0 } = {}) {
  if (!element) return element;
  const completed = game?.game_status === 'completed';
  const total = Math.max(0, Math.trunc(Number(count) || 0));
  const copy = completed ? listSeasonActivityCopy(seasonCount) : compactListFanCountCopy(total);
  const showProfileHierarchy = Boolean(copy);
  element.classList.toggle('location-card__count--profile', showProfileHierarchy);
  element.hidden = !copy;

  if (!showProfileHierarchy) {
    element.removeAttribute('aria-label');
    element.textContent = copy;
    return element;
  }

  return renderSelectedAttendanceCount(element, {
    kind: completed ? 'completed' : 'positive',
    number: total,
    seasonNumber: Math.max(0, Math.trunc(Number(seasonCount) || 0)),
    list: true,
    ariaLabel: completed ? copy : bearCountCopy(total)
  });
}

function createAttendance(state, game, venue, documentObject, { hero = false } = {}) {
  const view = selectedAttendanceViewModel({ state, game, venue });
  const count = documentObject.createElement('p');
  count.className = 'bear-count';
  if (hero) count.classList.add('bear-count--hero');
  renderSelectedAttendanceCount(count, view, { hero, documentObject });

  let history = null;
  if (view.secondary.length && view.kind !== 'positive') {
    history = documentObject.createElement('p');
    history.className = 'venue-activity-history';
    view.secondary.forEach((line, index) => {
      if (index > 0) history.append(documentObject.createElement('br'));
      history.append(documentObject.createTextNode(line));
    });
  }
  return { count, history };
}

function createDirectionsLink(href, documentObject) {
  const directions = documentObject.createElement('a');
  directions.className = 'selected-card__directions-inline';
  directions.href = href;
  directions.target = '_blank';
  directions.rel = 'noopener';
  directions.textContent = 'Directions';
  return directions;
}

function createPlanWatchPartyAction(documentObject, onActivate) {
  const button = documentObject.createElement('button');
  button.type = 'button';
  button.className = 'selected-card__plan-party';
  button.setAttribute('aria-label', 'No listed Watch Party for this game. Add a Watch Party');

  const status = documentObject.createElement('span');
  status.className = 'selected-card__plan-party-status';
  status.textContent = 'No listed Watch Party for this game.';
  const action = documentObject.createElement('span');
  action.className = 'selected-card__plan-party-action';
  action.textContent = '+ Add a Watch Party';
  button.append(status, action);
  if (typeof onActivate === 'function') button.addEventListener('click', onActivate);
  return button;
}

function createIntentButton(state, venue, documentObject) {
  const selected = state?.fanIntent?.selections?.[state?.gameId] === venue.venue_id;
  const intent = documentObject.createElement('button');
  intent.type = 'button';
  intent.className = 'primary-button intent-button';
  intent.dataset.venueId = venue.venue_id;
  intent.dataset.intentState = selected ? 'selected' : 'available';
  intent.setAttribute('aria-pressed', String(selected));
  intent.setAttribute('aria-label', selected ? 'You’ll be here. Undo selection' : 'I’ll be here');
  intent.disabled = true;

  const main = documentObject.createElement('span');
  main.className = 'intent-button__main';
  if (selected) main.append(createIcon('check', { documentObject }), documentObject.createTextNode('You’ll be here'));
  else main.textContent = 'I’ll be here';
  intent.append(main);
  if (selected) {
    const undo = documentObject.createElement('span');
    undo.className = 'intent-button__undo';
    undo.textContent = 'Undo';
    intent.append(undo);
  }
  return intent;
}

function createSelectedActionRow({ state, venue, hasWatchParty, onShare, documentObject }) {
  const row = documentObject.createElement('div');
  row.className = 'action-row';
  row.dataset.venueId = venue.venue_id;
  if (!isDirectoryView(state.snapshot, state.gameId)) row.append(createIntentButton(state, venue, documentObject));

  const share = documentObject.createElement('button');
  share.type = 'button';
  share.className = 'secondary-button selected-card__share';
  share.setAttribute('aria-label', hasWatchParty ? 'Share Watch Party' : 'Share');
  if (hasWatchParty) {
    const fullLabel = documentObject.createElement('span');
    fullLabel.className = 'selected-card__share-label-full';
    fullLabel.textContent = 'Share Watch Party';
    const shortLabel = documentObject.createElement('span');
    shortLabel.className = 'selected-card__share-label-short';
    shortLabel.textContent = 'Share';
    share.append(fullLabel, shortLabel);
  } else {
    share.textContent = 'Share';
  }
  share.addEventListener('click', onShare);
  row.append(share);
  return row;
}

export function createSelectedVenueCard({
  state,
  venue,
  game,
  mobile,
  distance,
  directionsHref,
  onShare,
  onPlanWatchParty,
  documentObject = document
}) {
  const parties = getWatchPartiesForVenueGame(state.snapshot, state.gameId, venue.venue_id);
  const attendance = createAttendance(state, game, venue, documentObject, { hero: mobile });
  const directory = isDirectoryView(state.snapshot, state.gameId);
  const card = documentObject.createElement('article');
  card.className = 'selected-card';
  card.dataset.venueId = venue.venue_id;

  const header = documentObject.createElement('div');
  header.className = 'selected-card__header';
  const heading = documentObject.createElement('div');
  heading.append(createBadges(venue, parties[0] || null, documentObject));
  const title = documentObject.createElement('h2');
  title.textContent = venue.name;
  heading.append(title);

  const location = documentObject.createElement('p');
  location.className = 'venue-location';
  const distanceCopy = formatVenueDistance(distance);
  const compactLocation = compactVenueLocation(venue);
  if (mobile) {
    const street = [venue?.address_line_1, venue?.address_line_2].filter(Boolean).join(', ');
    const locality = [venue?.city, venue?.region].filter(Boolean).join(', ');
    if (street) location.append(documentObject.createTextNode(street));
    if (street && locality) location.append(documentObject.createElement('br'));
    if (locality) {
      location.append(
        documentObject.createTextNode(locality),
        documentObject.createTextNode(' · '),
        createDirectionsLink(directionsHref, documentObject)
      );
    } else if (directionsHref) {
      if (street) location.append(documentObject.createElement('br'));
      location.append(createDirectionsLink(directionsHref, documentObject));
    }
  } else {
    location.textContent = [compactLocation, distanceCopy].filter(Boolean).join(' · ');
    location.append(documentObject.createTextNode(' '), createDirectionsLink(directionsHref, documentObject));
  }
  heading.append(location);

  if (mobile && (!directory || attendance.count.textContent.trim())) {
    if (directory) {
      heading.append(attendance.count);
    } else {
      // The existing account-attendance wrapper also houses CGB season activity.
      // Keeping the count as its direct child preserves attendance updates.
      const attendanceColumn = documentObject.createElement('div');
      attendanceColumn.className = 'selected-card__attendance-hero';
      attendanceColumn.append(attendance.count);
      heading.append(attendanceColumn);
    }
    if (attendance.history) heading.append(attendance.history);
  }

  header.append(heading);
  card.append(header);

  const contentTarget = mobile ? card : documentObject.createElement('div');
  if (!mobile) {
    contentTarget.className = 'selected-card__scroll-region';
    card.append(contentTarget);
  }

  if (parties.length) {
    parties.forEach((party, index) => contentTarget.append(createWatchPartyModule({
      party,
      index,
      total: parties.length,
      snapshot: state.snapshot,
      detail: false,
      documentObject
    })));
  } else if (siteMode(state.snapshot) !== 'directory') {
    contentTarget.append(createPlanWatchPartyAction(documentObject, onPlanWatchParty));
  }

  contentTarget.append(createSelectedActionRow({
    state,
    venue,
    hasWatchParty: parties.length > 0,
    onShare,
    documentObject
  }));

  if (!mobile && (!directory || attendance.count.textContent.trim())) {
    header.append(attendance.count);
    if (attendance.history) header.append(attendance.history);
  }

  markWatchPartyTrayRenderCurrent(card, {
    venueId: venue.venue_id,
    gameId: state.gameId,
    parties
  });
  return card;
}
