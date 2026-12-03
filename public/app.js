const $ = id => document.getElementById(id);

const role = document.body.dataset.role;
const socket = io();

const sessionKey = `story-wars-${role}`;
const screen = $('screen');
const sounds = role === 'host'
  ? {
      story: new Audio('/audio/story.mp3'),
      double: new Audio('/audio/roo-roo-roo.mp3')
    }
  : null;

if (sounds) {
  sounds.story.preload = 'auto';
  sounds.double.preload = 'auto';
}

let state;
let renderKey;
let animatedRound;
let pending = false;
let copyFeedbackTimer;
let hostConfigHydrated = false;

let config = {
  mode: 'standard',
  theme: '0',
  custom: '',
  playerCount: 4,
  storyCount: 10,
  minStories: 3,
  doublePoints: 'half',
  couples: false
};

const escapeHTML = value =>
  String(value).replace(/[&<>"']/g, character => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[character]));

const customSelectHeart = '<svg class="custom-select-heart" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8l1.1 1.1L12 21l7.8-7.5 1.1-1.1a5.5 5.5 0 0 0-.1-7.8Z"/></svg>';

function customSelect(id, options, value) {
  const selectedValue = String(value);
  const selectedOption = options.find(option => String(option.value) === selectedValue);
  const optionContent = option => `
    ${option.icon === 'heart' && !option.iconAfter ? customSelectHeart : ''}
    <span class="custom-select-label">${escapeHTML(option.label)}</span>
    ${option.icon === 'heart' && option.iconAfter ? customSelectHeart : ''}
  `;

  return `
    <div class="custom-select" data-custom-select="${id}">
      <button
        id="${id}"
        class="custom-select-toggle"
        type="button"
        data-value="${escapeHTML(selectedValue)}"
        aria-haspopup="listbox"
        aria-expanded="false"
        aria-controls="${id}-menu"
        aria-labelledby="${id}-label ${id}-value"
      >
        <span id="${id}-value" class="custom-select-value">${optionContent(selectedOption || { label: selectedValue })}</span>
        <span class="custom-select-chevron" aria-hidden="true">
          <svg viewBox="0 0 24 24">
            <path d="m6 9 6 6 6-6"/>
          </svg>
        </span>
      </button>
      <div
        id="${id}-menu"
        class="theme-menu custom-select-menu"
        role="listbox"
        aria-labelledby="${id}-label"
        hidden
      >
        ${options.map(option => `
          <button
            class="custom-select-option"
            type="button"
            role="option"
            tabindex="-1"
            aria-selected="${String(option.value) === selectedValue}"
            data-value="${escapeHTML(option.value)}"
            data-icon="${option.icon === 'heart' ? 'heart' : ''}"
          >${optionContent(option)}</button>
        `).join('')}
      </div>
    </div>
  `;
}

function read(key) {
  try {
    return JSON.parse(localStorage.getItem(key));
  } catch {
    return null;
  }
}

function save(key, value) {
  localStorage.setItem(key, JSON.stringify(value));
}

function playSound(audio) {
  audio.pause();
  audio.currentTime = 0;

  return audio.play()
    .then(() => true)
    .catch(() => false);
}

function playNextStoryCue(doublePoints) {
  if (!sounds) return;

  sounds.double.pause();
  sounds.double.currentTime = 0;
  sounds.story.pause();
  sounds.story.currentTime = 0;

  if (!doublePoints) {
    playSound(sounds.story);
    return;
  }

  let storyPlayed = false;
  const playStory = () => {
    if (storyPlayed) return;
    storyPlayed = true;
    playSound(sounds.story);
  };

  sounds.double.addEventListener('ended', playStory, { once: true });
  playSound(sounds.double).then(started => {
    if (!started) {
      sounds.double.removeEventListener('ended', playStory);
      playStory();
    }
  });
}

async function copyText(value) {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(value);
      return true;
    } catch {
      // Fall back for browsers that deny clipboard access.
    }
  }

  const field = document.createElement('textarea');
  field.value = value;
  field.setAttribute('readonly', '');
  field.style.position = 'fixed';
  field.style.left = '-9999px';
  document.body.appendChild(field);
  field.select();

  let copied = false;

  try {
    copied = document.execCommand('copy');
  } catch {
    copied = false;
  }

  field.remove();
  return copied;
}

function showCopyFeedback(message) {
  const status = $('invite-status');

  if (!status) return;

  status.textContent = message;
  clearTimeout(copyFeedbackTimer);
  copyFeedbackTimer = setTimeout(() => {
    if (status.isConnected) status.textContent = '';
  }, 3000);
}

function draftKey() {
  return `story-draft-${state.code}-${state.gameId}`;
}

function name(id) {
  return (
    state.players.find(player => player.id === id)?.name ||
    state.participants.find(player => player.id === id)?.name ||
    'Unknown player'
  );
}

function configData() {
  return {
    ...config,
    playerCount: Number(config.playerCount),
    storyCount: Number(config.storyCount),
    minStories: Number(config.minStories)
  };
}

const IDENTIFYING_RELATIONSHIP_WORDS =
  /\b(?:brothers?|sisters?|siblings?|girlfriends?|boyfriends?|moms?|momm(?:y|ies)|mothers?|dads?|dadd(?:y|ies)|fathers?|aunts?|uncles?|cousins?|grandmas?|grandmothers?|grandpas?|grandfathers?|grandkids?|grandchild(?:ren)?|child(?:ren)?|nieces?|nephews?|sons?|daughters?|husbands?|(?:wife|wives)|spouses?|fianc(?:é|e)(?:e)?s?|step[\s-]?(?:moms?|mothers?|dads?|fathers?|brothers?|sisters?|siblings?)|half[\s-]?(?:brothers?|sisters?|siblings?)|(?:mothers?|fathers?|brothers?|sisters?|sons?|daughters?)[\s-]in-law|best friends?)(?:['’]s)?(?![a-z])/i;

function updateStoryPrivacyWarning() {
  document.querySelectorAll('[data-story-input]').forEach(input => {
    const warning = input.nextElementSibling;

    if (!warning?.matches('[data-story-privacy-warning]')) return;

    warning.hidden = !IDENTIFYING_RELATIONSHIP_WORDS.test(input.value);
  });
}

function wireSwipeSlider(slider, onLock) {
  let startX = 0;
  let startY = 0;
  let progress = 0;

  const isEnabled = () => slider.getAttribute('aria-disabled') === 'false';
  const resetSlider = () => {
    progress = 0;
    slider.style.setProperty('--swipe-progress', '0%');
    slider.style.setProperty('--swipe-x', '0px');
    slider.setAttribute('aria-valuenow', '0');
  };

  slider.onpointerdown = event => {
    if (!isEnabled() || !event.target.closest('.vote-slider-thumb')) return;
    startX = event.clientX;
    startY = event.clientY;
    slider.setPointerCapture(event.pointerId);
  };
  slider.onpointermove = event => {
    if (!slider.hasPointerCapture(event.pointerId)) return;
    const travel = Math.max(1, slider.clientWidth - 54);
    progress = Math.max(0, Math.min(1, (event.clientX - startX) / travel));
    slider.style.setProperty('--swipe-progress', `${progress * 100}%`);
    slider.style.setProperty('--swipe-x', `${progress * travel}px`);
    slider.setAttribute('aria-valuenow', String(Math.round(progress * 100)));
  };
  slider.onpointerup = event => {
    if (!slider.hasPointerCapture(event.pointerId)) return;
    slider.releasePointerCapture(event.pointerId);
    const completed = progress >= .88 && Math.abs(event.clientY - startY) < 70;
    resetSlider();
    if (completed && isEnabled()) onLock();
  };
  slider.onpointercancel = resetSlider;
  slider.onkeydown = event => {
    if (isEnabled() && (event.key === 'End' || event.key === 'ArrowRight')) {
      event.preventDefault();
      onLock();
    }
  };
}

const AVATARS = [
  '<path d="M9 10h30v27H9zM9 14l15 9 15-9M9 37l12-12m18 12L27 25"/>',
  '<path d="M8 15l8-8 8 7 8-7 8 8-4 22H12zM14 22l8 5m12-5-8 5m-7 7h10"/>',
  '<path d="M11 38 30 9l7 5-19 29-9 2zM25 17l7 5M7 45h34"/>',
  '<path d="M24 5C25 16 13 18 13 30a11 11 0 0 0 22 0c0-6-4-10-7-13 0 8-5 9-5 15a4 4 0 0 1-4-4c0-8 8-13 5-23z"/>',
  '<path d="M4 24s7-13 20-13 20 13 20 13-7 13-20 13S4 24 4 24z"/><circle cx="24" cy="24" r="6"/>',
  '<path d="M24 5v8m0 22v8M5 24h8m22 0h8M10.5 10.5l5.7 5.7m15.6 15.6 5.7 5.7m0-27-5.7 5.7m-15.6 15.6-5.7 5.7"/><circle cx="24" cy="24" r="12"/>',
  '<path d="M8 8h28v28H8z"/><circle cx="16" cy="16" r="2"/><circle cx="28" cy="16" r="2"/><circle cx="22" cy="22" r="2"/><circle cx="16" cy="28" r="2"/><circle cx="28" cy="28" r="2"/>',
  '<path d="M24 6 29 17l12 1-9 8 3 12-11-6-11 6 3-12-9-8 12-1z"/>'
];

function avatar(player) {
  const letters = Array.from(String(player.name || '').trim());
  let initialLength = 1;
  const participants = state?.participants || [];

  while (initialLength < letters.length) {
    const prefix = letters
      .slice(0, initialLength)
      .join('')
      .toLocaleLowerCase();
    const hasDuplicate = participants.some(participant =>
      participant.id !== player.id &&
      Array.from(String(participant.name || '').trim())
        .slice(0, initialLength)
        .join('')
        .toLocaleLowerCase() === prefix
    );

    if (!hasDuplicate) break;
    initialLength += 1;
  }

  const initial = letters.slice(0, initialLength).join('') || '?';
  const color = /^#[\da-f]{6}$/i.test(player.avatarColor)
    ? player.avatarColor
    : '#ff6b7b';

  return `
    <span class="avatar" style="--avatar-color:${color}" aria-hidden="true">
      ${escapeHTML(initial.toLocaleUpperCase())}
    </span>
  `;
}

function connectionIcon(player) {
  const connected = Boolean(player?.connected);
  const teamColor = /^#[\da-f]{6}$/i.test(player?.teamColor || '')
    ? player.teamColor
    : '';

  return `
    <span
      class="connection-icon ${connected ? 'is-online' : 'is-offline'} ${teamColor ? 'has-team-color' : ''}"
      ${teamColor ? `style="--team-color:${teamColor}"` : ''}
      role="img"
      aria-label="${connected ? 'Connected' : 'Disconnected'}"
      title="${connected ? 'Connected' : 'Disconnected'}"
    >
      <svg viewBox="0 0 24 24" aria-hidden="true">
        ${connected
          ? '<path d="m5 12.5 4.5 4.5L19 7.5"/>'
          : '<path d="m7 7 10 10M17 7 7 17"/>'}
      </svg>
    </span>
  `;
}

function teamColorStyle(player) {
  return /^#[\da-f]{6}$/i.test(player?.teamColor || '')
    ? `--team-color:${player.teamColor}`
    : '';
}

function questionMarkIcon() {
  return `
    <svg class="badge-question" viewBox="0 0 64 76" aria-hidden="true">
      <path d="M19 18c-7-3-10-9-8-15 4 5 8 7 13 8"/>
      <path d="M45 18c7-3 10-9 8-15-4 5-8 7-13 8"/>
      <path d="M13 33c0-13 8-22 19-22s19 9 19 22c0 10-7 14-13 20-3 3-4 5-4 9H29c0-8 3-12 8-17 5-5 8-8 8-13 0-7-5-12-13-12s-13 5-13 13H13zM28 68h9v7h-9z"/>
    </svg>
  `;
}

function typeStory(element, text) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;

  const words = text.match(/\S+\s*/g) || [text];
  const delay = Math.max(14, Math.min(42, 3200 / words.length));
  let index = 0;

  element.textContent = '';
  element.setAttribute('aria-label', text);

  const revealWord = () => {
    element.textContent += words[index++];

    if (index < words.length) {
      setTimeout(revealWord, delay);
    }
  };

  revealWord();
}

async function send(event, data = {}) {
  $('error').textContent = '';

  if (!socket.connected) {
    throw new Error('Disconnected. Waiting to reconnect…');
  }

  const result = await socket
    .timeout(8000)
    .emitWithAck(event, data);

  if (!result.ok) {
    throw new Error(result.error);
  }

  if (result.session) {
    save(sessionKey, result.session);
  }

  return result;
}

async function action(event, data) {
  if (pending) return;

  pending = true;

  try {
    await send(event, data);
  } catch (error) {
    $('error').textContent = error.message;
  } finally {
    pending = false;
  }
}

socket.on('connect', async () => {
  $('connection').textContent = 'Connected';

  const session = read(sessionKey);

  if (session) {
    try {
      await send('resume', {
        ...session,
        role
      });
    } catch (error) {
      // Keep credentials during temporary timeouts.
      if (
        error.message.includes('expired') ||
        error.message.includes('invalid')
      ) {
        localStorage.removeItem(sessionKey);
      }

      $('error').textContent = error.message;
    }
  }
});

socket.on('disconnect', reason => {
  $('connection').textContent =
    reason === 'io server disconnect'
      ? 'Seat opened in another tab. Close this tab.'
      : 'Disconnected — reconnecting…';
});

socket.on('connect_error', () => {
  $('connection').textContent =
    'Cannot connect — retrying…';
});

socket.on('closed', message => {
  localStorage.removeItem(sessionKey);

  state = null;
  renderKey = null;

  initial();

  $('notice').textContent = message;
});

socket.on('state', next => {
  if (role === 'host' && !hostConfigHydrated) {
    config.mode = next.rules.mode;
    config.playerCount = next.rules.playerCount || 4;
    config.storyCount = next.rules.storyCount;
    config.minStories = next.rules.minStories;
    config.doublePoints = next.rules.doublePoints;
    config.couples = next.rules.couples;
    const savedThemeIndex = next.themes.findIndex(
      theme => theme[0] === next.theme[0]
    );
    config.theme = savedThemeIndex < 0 ? '0' : String(savedThemeIndex);
    config.custom = savedThemeIndex < 0 ? next.theme[0] : '';
    hostConfigHydrated = true;
  }

  state = next;
  render();
});

function initial() {
  screen.innerHTML = role === 'host'
    ? `
      <section class="panel host-home-screen">
        <div class="brand home-brand" aria-label="Story Warz">
          <svg class="brand-mark" viewBox="0 0 64 76" aria-hidden="true">
            <path d="M19 18c-7-3-10-9-8-15 4 5 8 7 13 8"/>
            <path d="M45 18c7-3 10-9 8-15-4 5-8 7-13 8"/>
            <path d="M13 33c0-13 8-22 19-22s19 9 19 22c0 10-7 14-13 20-3 3-4 5-4 9H29c0-8 3-12 8-17 5-5 8-8 8-13 0-7-5-12-13-12s-13 5-13 13H13zM28 68h9v7h-9z"/>
          </svg>
          <span>STORY <b>WARZ</b></span>
        </div>

        <button id="create">Create room</button>
      </section>
    `
    : `
      <section class="panel">
        <h1 class="hero-title player-hero-title">Prepare for War.</h1>

        <form id="join-form">
          <label for="code">Room code</label>

          <input
            id="code"
            maxlength="4"
            pattern="[A-Za-z]{4}"
            autocapitalize="characters"
            autocomplete="off"
            required
          >

          <label for="name">Your name</label>

          <input
            id="name"
            maxlength="15"
            autocomplete="nickname"
            required
          >

          <button>Join room</button>
        </form>

        <p class="muted">
          Hosting on a computer?

          <a class="button quiet" href="/host">
            Host screen
          </a>
        </p>
      </section>
    `;

  if (role === 'host') {
    $('create').onclick = () => {
      config = {
        mode: 'standard',
        theme: '0',
        custom: '',
        playerCount: 4,
        storyCount: 10,
        minStories: 3,
        doublePoints: 'half',
        couples: false
      };
      hostConfigHydrated = false;
      action('create');
    };
  } else {
    const code =
      new URLSearchParams(location.search).get('room') || '';

    $('code').value = code.slice(0, 4).toUpperCase();

    $('join-form').onsubmit = event => {
      event.preventDefault();

      action('join', {
        code: $('code').value,
        name: $('name').value
      });
    };
  }
}

function roster() {
  return '<div id="roster" class="grid"></div>';
}

function teamSelection() {
  const teams = state.teams || [];
  const myTeam = teams.find(team => team.id === state.me.competitorId);
  const teamCountAfterLeaving = teams.length -
    (myTeam?.memberNames.length === 1 ? 1 : 0);
  const canCreateTeam = teamCountAfterLeaving < state.rules.playerCount;

  const teamOptions = teams.length
    ? teams.map(team => {
        const isMyTeam = team.id === state.me.competitorId;
        const isFull = team.memberNames.length >= 2;
        const members = team.memberNames.map(escapeHTML).join(' & ');

        return `
          <article class="team-option" style="${teamColorStyle(team)}">
            <div class="team-option-details">
              <strong class="team-label">${escapeHTML(team.name)}</strong>
              <span>${members} · ${team.memberNames.length}/2 players</span>
            </div>
            ${isMyTeam
              ? '<button type="button" data-team-action="leave">Leave team</button>'
              : isFull
                ? '<span class="team-full">Full</span>'
                : `<button type="button" data-team-action="join" data-team-id="${escapeHTML(team.id)}">Join team</button>`}
          </article>
        `;
      }).join('')
    : '<p class="team-empty">No teams have been created yet.</p>';

  return `
    <section class="team-picker" aria-labelledby="team-picker-heading">
      <h2 id="team-picker-heading">Choose your team</h2>
      <p class="muted">
        Create up to ${state.rules.playerCount} teams, or join a team with an open spot.
        You can switch or leave teams until the host starts the game.
      </p>
      <p class="team-count">${teams.length}/${state.rules.playerCount} teams created</p>
      <div class="team-options">${teamOptions}</div>
      ${canCreateTeam
        ? `
          <form id="team-create-form">
            <label for="team-name">Create a new team</label>
            <div class="team-create-controls">
              <input id="team-name" maxlength="20" required placeholder="Team name">
              <button type="submit">Create team</button>
            </div>
          </form>
        `
        : '<p class="team-limit">All configured team slots are in use. Join an existing team with an open spot or wait for a slot to open.</p>'}
    </section>
  `;
}

function leaderboard(finalScore = false) {
  return [...state.players]
    .sort((a, b) => b.score - a.score)
    .map((player, index) => `
      <div class="row score-row ${finalScore ? `final-rank rank-${Math.min(index + 1, 3)}` : ''}">
        ${finalScore ? `<span class="rank-badge">${index === 0 ? '1st' : `${index + 1}${index === 1 ? 'nd' : index === 2 ? 'rd' : 'th'}`}</span>` : ''}
        <span class="identity ${player.teamColor ? 'has-team-color' : ''}" style="${teamColorStyle(player)}">
          ${avatar(player)}
          ${connectionIcon(player)}
          <span class="user-name">${escapeHTML(player.name)}</span>
        </span>
        <b>${player.score} pts</b>
      </div>
    `)
    .join('');
}

function champion() {
  return [...state.players].sort((a, b) => b.score - a.score)[0];
}

function scorePanel(finalScore = false) {
  const scores = leaderboard(finalScore);
  const title = finalScore ? 'Final scores' : 'Scores';

  return role === 'host' || finalScore
    ? `
      <aside class="score-panel ${finalScore ? 'final-score-panel' : ''}">
        <div class="score-panel-heading">
          ${finalScore ? '<span class="champion-mark" aria-hidden="true">✦</span>' : ''}
          <h2>${title}</h2>
        </div>
        <div class="score-list">${scores}</div>
      </aside>
    `
    : `
      <details class="phone-score-menu ${finalScore ? 'final-score-menu' : ''}">
        <summary>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M4 19h16M6 16V9m6 7V5m6 11v-4"/>
          </svg>
          ${title}
        </summary>
        <div class="phone-score-popover">
          <h2>${title}</h2>
          <div class="score-list">${scores}</div>
        </div>
      </details>
    `;
}

function render() {
  const s = state;
  const r = s.round;
  const minimumPlayerCount = 3;
  const maximumPlayerCount = config.couples ? 10 : 15;
  updateRulesDialog();

  if ($('phone-controller-eyebrow')) {
    $('phone-controller-eyebrow').hidden = s.phase !== 'lobby';
  }

  if ($('end-game')) $('end-game').hidden = s.phase === 'lobby';

  $('notice').textContent = !s.hostConnected
    ? 'Host disconnected. Keep this page open while they reconnect.'
    : '';

  // Preserve forms and focus when only player statuses change.
  const key = [
    s.gameId,
    s.phase,
    r?.id,
    s.rules.mode,
    s.rules.playerCount,
    s.rules.couples,
    s.me?.competitorId,
    s.me?.ready,
    s.me?.voted,
    s.me?.needsTeam,
    s.me?.submitted,
    role === 'player' && r?.votes?.length ? 'final-votes' : '',
    s.rules.couples && s.phase === 'lobby'
      ? (s.teams || []).map(team =>
          `${team.id}:${team.name}:${team.memberNames.join(',')}`
        ).join('|')
      : ''
  ].join(':');

  if (key !== renderKey) {
    renderKey = key;

    const heading = role === 'host' && s.phase === 'lobby'
      ? ''
      : `
        <div class="room-heading">
          <p class="eyebrow">ROOM ${escapeHTML(s.code)}</p>
        </div>
      `;

    let content = '';

    if (s.phase === 'lobby') {
      content = role === 'host'
        ? `
          <div class="lobby-title-row">
            <h1 class="hero-title">
              <span class="hero-story">Story</span>
              <span class="hero-warz">Warz</span>
            </h1>
            <p class="eyebrow room-code-eyebrow">
              ROOM ${escapeHTML(s.code)}
            </p>
          </div>

          <div class="invite-block">
            <p class="invite-label">
              <span class="invite-pulse" aria-hidden="true"></span>
              Phones on host wifi!
            </p>
            <button
              id="invite"
              class="invite-link"
              type="button"
              aria-label="Copy phone link to clipboard"
            ></button>
            <p id="invite-status" class="invite-status" role="status" aria-live="polite"></p>
          </div>

          <button
            id="room-code"
            class="code"
            type="button"
            title="Copy room code"
            aria-label="Copy room code ${escapeHTML(s.code)}"
          >${escapeHTML(s.code)}</button>

          ${roster()}

          <form id="start-form" class="host-setup">
            <div class="host-tabs" role="tablist" aria-label="Game type">
              <button
                type="button"
                role="tab"
                aria-selected="${config.mode === 'standard'}"
                data-mode="standard"
              >Standard game</button>
              <button
                type="button"
                role="tab"
                aria-selected="${config.mode === 'custom'}"
                data-mode="custom"
              >Custom Game</button>
            </div>

            ${config.mode === 'standard'
              ? `
                <label for="theme-toggle">Story category</label>
                <div class="theme-picker">
                  <button
                    id="theme-toggle"
                    class="theme-toggle"
                    type="button"
                    aria-haspopup="listbox"
                    aria-expanded="false"
                    aria-controls="theme-menu"
                  >
                    <span id="theme-value">
                      ${escapeHTML(s.themes[Number(config.theme)]?.[0] || s.themes[0][0])}
                    </span>
                    <span class="theme-toggle-icon" aria-hidden="true">
                      <svg viewBox="0 0 24 24">
                        <path d="m7 10 5 5 5-5"/>
                        <path d="M8 6h8"/>
                      </svg>
                    </span>
                  </button>
                  <div
                    id="theme-menu"
                    class="theme-menu"
                    role="listbox"
                    aria-label="Story category"
                    hidden
                  >
                    ${s.themes.map((theme, index) => `
                      <button
                        class="theme-option"
                        type="button"
                        role="option"
                        aria-selected="${index === Number(config.theme)}"
                        data-theme="${index}"
                      >
                        ${escapeHTML(theme[0])}
                      </button>
                    `).join('')}
                  </div>
                </div>
                <label for="custom">Or enter a custom theme</label>
                <input id="custom" maxlength="80" placeholder="Optional">
              `
              : `
                <label for="custom">Your custom theme idea</label>
                <input
                  id="custom"
                  maxlength="80"
                  placeholder="What should everyone tell a true story about?"
                  required
                >

                <div class="custom-rules-grid">
                  <div>
                    <label id="player-count-label">
                      ${config.couples ? 'Number of teams' : 'Player count'}
                    </label>
                    ${customSelect(
                      'player-count',
                      Array.from(
                        { length: maximumPlayerCount - minimumPlayerCount + 1 },
                        (_, index) => {
                          const count = index + minimumPlayerCount;
                          return { value: count, label: String(count) };
                        }
                      ),
                      config.playerCount
                    )}
                    <small>${config.couples
                      ? 'Choose 3–10 teams, each with exactly two players.'
                      : 'Choose 3–15 individual players.'}</small>
                  </div>
                  <div>
                    <label id="story-count-label">Story game count</label>
                    ${customSelect(
                      'story-count',
                      Array.from({ length: 30 }, (_, index) => {
                        const count = index + 1;
                        return { value: count, label: String(count) };
                      }),
                      config.storyCount
                    )}
                  </div>
                  <div>
                    <label id="stories-per-player-label">Stories per ${config.couples ? 'team' : 'player'}</label>
                    ${customSelect(
                      'stories-per-player',
                      [[3, 5], [4, 6], [5, 7], [6, 8]].map(([minimum, maximum]) => ({
                        value: minimum,
                        label: `${minimum}–${maximum}`
                      })),
                      config.minStories
                    )}
                  </div>
                  <div>
                    <label id="double-points-label">Double points</label>
                    ${customSelect('double-points', [
                      { value: 'none', label: 'None' },
                      { value: 'half', label: 'Half game' },
                      { value: 'last', label: 'Last story only' }
                    ], config.doublePoints)}
                  </div>
                  <div>
                    <label id="couples-mode-label">Couples mode</label>
                    ${customSelect('couples-mode', [
                      { value: 'off', label: 'Off' },
                      { value: 'on', label: 'On', icon: 'heart', iconAfter: true }
                    ], config.couples ? 'on' : 'off')}
                  </div>
                </div>
                <p id="custom-rule-warning" class="muted" role="status"></p>
              `}

            <button id="start-game">Start writing</button>
          </form>

          <p class="muted">
            ${config.mode === 'standard'
              ? '3–8 connected players. With 3 players, each submits 4–5 stories; with 4–8, each submits 3–5. 10 stories; 1/2 Game Double Points.'
              : `Exactly ${config.playerCount} ${config.couples ? 'complete, connected teams' : 'connected players'} are needed to start. Each ${config.couples ? 'team' : 'player'} contributes ${config.minStories}–${Number(config.minStories) + 2} stories.`}
            The host plays by joining on a phone.
          </p>
        `
        : `
          <h1>
            You’re in, ${escapeHTML(name(s.me.id))}.
          </h1>

          <p>
            Waiting for the host to choose a theme
            and start.
          </p>

          ${s.rules.couples ? teamSelection() : ''}

          ${roster()}
        `;
    } else if (s.phase === 'writing') {
      content = `
        <h1>${escapeHTML(s.theme[0])}</h1>
        <p>${escapeHTML(s.theme[1])}</p>
      `;

      if (role === 'host') {
        content += `
          <p>
            ${s.rules.storyCount} stories will be played.
            Each ${s.rules.couples ? 'team' : 'player'} contributes ${s.rules.minStories}–${s.rules.maxStories} stories.
            Double points: ${s.rules.doublePoints === 'none'
              ? 'off'
              : s.rules.doublePoints === 'last'
                ? 'last story only'
                : 'second half of the game'}.
            Keep the author a secret.
          </p>

          ${roster()}

          <button id="begin">Start</button>
        `;
      } else if (s.me.ready) {
        content += `
          <h2>${s.rules.couples ? 'Team stories are ready!' : 'Stories locked in!'}</h2>

          <p>
            ${s.rules.couples
              ? 'Your shared team story pool is locked. Watch the shared screen while everyone finishes.'
              : 'Watch the shared screen while everyone finishes.'}
          </p>

          ${s.rules.couples
            ? `<div class="team-story-pool"><h3>Shared team story pool</h3>${s.me.teamStories.map((story, index) => `<p><b>${index + 1}.</b> ${escapeHTML(story)}</p>`).join('')}</div>`
            : ''}

          ${roster()}
        `;
      } else if (s.rules.couples && s.me.submitted) {
        content += `
          <h2>Your stories are in the shared pool.</h2>
          <p>Your teammate can add stories to complete the team's ${s.rules.minStories}–${s.rules.maxStories} story pool.</p>
          <div class="team-story-pool">
            <h3>Shared team story pool (${s.me.teamStories.length}/${s.rules.maxStories})</h3>
            ${s.me.teamStories.map((story, index) => `<p><b>${index + 1}.</b> ${escapeHTML(story)}</p>`).join('')}
          </div>
          ${roster()}
        `;
      } else {
        const minimumSubmission = s.rules.couples
          ? Math.max(1, s.rules.minStories - s.me.teamStories.length)
          : s.rules.minStories;
        const maxSubmission = s.rules.couples
          ? s.rules.maxStories - s.me.teamStories.length
          : s.rules.maxStories;

        content += `
          <p>
            Write ${minimumSubmission}–${maxSubmission} true stories.
            Your ${s.rules.couples ? 'team' : 'player'} pool must contain ${s.rules.minStories}–${s.rules.maxStories} stories total.
            Maximum 500 characters each.
          </p>

          <form id="stories-form">
            ${Array.from({ length: maxSubmission }, (_, index) => `
              <label for="story-${index}">
                Story ${index + 1}
                ${index >= minimumSubmission ? '(optional)' : ''}
              </label>

              <textarea
                id="story-${index}"
                data-story-input
                maxlength="500"
                ${index < minimumSubmission ? 'required' : ''}
              ></textarea>

              <p class="privacy-warning" data-story-privacy-warning role="status" aria-live="polite" hidden>
                This story mentions a specific family or relationship that could identify you. Consider a vaguer term like “family member,” “parent,” “significant other,” or “loved one.”
              </p>
            `).join('')}

            <p class="muted">Complete the required stories, then swipe right to lock them in.</p>
            <div id="story-slider" class="vote-slider" role="slider" aria-label="Swipe right to lock in your stories" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" aria-disabled="true" tabindex="-1">
              <span id="story-slider-label">Complete required stories to begin</span>
              <span class="vote-slider-thumb" aria-hidden="true">&rsaquo;&rsaquo;</span>
            </div>
          </form>

          ${s.rules.couples && s.me.teamStories.length
            ? `<div class="team-story-pool"><h3>Shared team story pool (${s.me.teamStories.length}/${s.rules.maxStories})</h3>${s.me.teamStories.map((story, index) => `<p><b>${index + 1}.</b> ${escapeHTML(story)}</p>`).join('')}</div>`
            : ''}
        `;
      }
    } else if (s.phase === 'guessing') {
      content = `
        <div class="round-meta">
          <span class="round-number">
          Story ${r.number} of ${r.total}
          </span>
          ${r.multiplier === 2
            ? `<span class="badge">${questionMarkIcon()}<strong>DOUBLE POINTS</strong>${questionMarkIcon()}</span>`
            : ''}
        </div>

        ${role === 'host' && r.multiplier === 2
          ? '<button id="double-points-sound" class="quiet double-points-sound" type="button">Play Double Points Sound</button>'
          : ''}

        <h1>Who wrote this?</h1>

        <p class="story" id="story-text">${escapeHTML(r.text)}</p>

        <p id="progress" aria-live="polite"></p>
      `;

      if (role === 'host') {
        content += `
          <button id="speak" class="quiet">
            Read aloud
          </button>
          <section class="live-votes" aria-live="polite">
            <h2>Votes as they come in</h2>
            <ul id="live-votes"></ul>
          </section>
        `;
      } else {
        if (s.me.voted) {
          content += '<h2 class="vote-locked" role="status">Guess locked in!</h2>';
        } else {
          content += `
            <p>Tap a name to select it, then swipe right on the confirmation bar to lock in your vote. Swiping on a name will not submit it.</p>

            <div class="grid vote-grid">
              ${s.players.filter(player => player.id !== s.me.competitorId).map(player => `
                <button class="vote-choice" data-vote="${player.id}" aria-pressed="false">
                  <span>${escapeHTML(player.name)}</span>
                </button>
              `).join('')}
            </div>
            <div id="vote-slider" class="vote-slider" role="slider" aria-label="Swipe right to lock in your selected vote" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" aria-disabled="true" tabindex="-1">
              <span id="vote-slider-label">Tap a name to begin</span>
              <span class="vote-slider-thumb" aria-hidden="true">&rsaquo;&rsaquo;</span>
            </div>
          `;
        }

        if (r.votes?.length) {
          content += `
            <section class="live-votes final-votes" aria-live="polite">
              <h2>All votes are in</h2>
              <ul id="live-votes"></ul>
            </section>
          `;
        }
      }
    } else if (s.phase === 'reveal') {
      content = `
        ${role === 'player' ? scorePanel() : ''}
        <div class="results-layout">
          <div class="results-main">
            ${role === 'host' && r.multiplier === 2
              ? '<button id="double-points-sound" class="quiet double-points-sound" type="button">Play Double Points Sound</button>'
              : ''}
            <p class="eyebrow">THE AUTHOR WAS…</p>
            <h1>${escapeHTML(name(r.authorId))}!</h1>
            <p class="story">${escapeHTML(r.text)}</p>

            <div class="round-results">
              ${r.results.map(result => {
                const player = s.players.find(item => item.id === result.playerId);
                const detail = result.author
                  ? `Fooled ${result.fooled} player(s)`
                  : result.guess
                    ? `Guessed ${escapeHTML(name(result.guess))}`
                    : 'No guess';

                return `
                  <div class="result-row ${result.author ? 'is-author' : ''}">
                    <span class="identity result-player ${player?.teamColor ? 'has-team-color' : ''}" style="${teamColorStyle(player)}">
                      ${avatar(player)}
                      ${connectionIcon(player)}
                      <strong class="user-name">${escapeHTML(name(result.playerId))}</strong>
                    </span>
                    <span class="result-detail">${detail}</span>
                    <b>+${result.points}</b>
                  </div>
                `;
              }).join('')}
            </div>

            <p class="storytime-note">
              Storytime! Let the author tell the full backstory.
            </p>

            ${role === 'host'
              ? '<button id="next">Next story</button>'
              : '<p class="muted">Waiting for the host…</p>'}
          </div>
          ${role === 'host' ? scorePanel() : ''}
        </div>
      `;
    } else if (s.phase === 'finished') {
      content = `
        ${role === 'player' ? scorePanel(true) : ''}
        <div class="results-layout finished-layout">
          <div class="results-main">
            <p class="eyebrow">THE FINAL STANDINGS</p>
            <div class="champion-reveal">
              <span class="champion-crown" aria-hidden="true">&#10022;</span>
              <p class="eyebrow">STORY WARZ CHAMPION</p>
              <h1>${escapeHTML(champion()?.name || 'Champion')}</h1>
              <p class="champion-score">${champion()?.score || 0} points</p>
            </div>
            ${role === 'host'
              ? '<button id="story-archive">Look through every story</button>'
              : '<p>Waiting for the host to start another game.</p>'}
          </div>
          ${role === 'host' ? scorePanel(true) : ''}
        </div>
      `;
    }

    if (s.phase === 'archive') {
      content = `
        <div class="archive-heading">
          <p class="eyebrow">THE WHOLE STORY</p>
          <h1>Story vault</h1>
          <p>Every story submitted this game, with its author and whether it made the game deck.</p>
        </div>
        <div class="story-archive">
          ${(s.storyArchive || []).map(story => `
            <article class="archive-story ${story.used ? 'was-played' : 'not-played'}">
              <div class="archive-story-meta">
                <span class="archive-status">${story.used ? 'Played in game' : 'Not played'}</span>
                <span class="archive-author">${escapeHTML(name(story.authorId))}</span>
              </div>
              <p>${escapeHTML(story.text)}</p>
            </article>
          `).join('')}
        </div>
        ${role === 'host' ? '<button id="home">Home</button>' : '<p class="muted">The host will start another game when everyone is ready.</p>'}
      `;
    }

    screen.innerHTML = `
      <section class="panel">
        ${heading}
        ${content}
      </section>
    `;

    wire();

    if (s.phase === 'guessing' && animatedRound !== r.id) {
      animatedRound = r.id;
      typeStory($('story-text'), r.text);
    }
  }

  if ($('roster')) {
    $('roster').innerHTML = s.participants.map(player => `
      <div class="person ${role === 'host' && !player.connected ? 'has-remove' : ''}">
        <span class="identity ${player.teamColor ? 'has-team-color' : ''}" style="${teamColorStyle(player)}">
          ${avatar(player)}
          ${connectionIcon(player)}
          <span class="user-name">${escapeHTML(player.name)}</span>
        </span>

        <small>
          ${s.rules.couples && player.teamName
            ? `<span class="ready-label team-label" style="${teamColorStyle(player)}">Team: ${escapeHTML(player.teamName)}</span>`
            : s.rules.couples
              ? '<span class="ready-label">Choose a team</span>'
              : ''}
          <span class="connection-label ${player.connected ? 'is-online' : 'is-offline'}">
            ${player.connected ? 'Online' : 'Reconnecting'}
          </span>

          ${
            s.phase === 'writing'
              ? player.ready
                ? `<span class="ready-label">${s.rules.couples ? 'Team pool ready' : `${player.storyCount} stories ready`}</span>`
                : `<span class="ready-label">${s.rules.couples ? 'Team writing' : 'Writing'}</span>`
              : ''
          }
        </small>

        ${
          role === 'host' &&
          s.phase === 'lobby' &&
          !player.connected
            ? `
              <button
                class="quiet"
                data-remove="${player.id}"
                aria-label="Remove ${escapeHTML(player.name)}"
                title="Remove ${escapeHTML(player.name)}"
              >
                ×
              </button>
            `
            : ''
        }
      </div>
    `).join('');
  }

  document
    .querySelectorAll('[data-remove]')
    .forEach(button => {
      button.onclick = () => action('remove', {
        playerId: button.dataset.remove
      });
    });

  if ($('begin')) {
    $('begin').disabled = !s.players.every(
      player => player.ready
    );
  }

  if ($('start-game')) {
    updateHostStartButton();
  }

  if ($('custom-rule-warning')) {
    const minimumStories = Number(config.playerCount) * Number(config.minStories);
    const storyCountFits = Number(config.storyCount) <= minimumStories;

    $('custom-rule-warning').textContent = storyCountFits
      ? `${config.storyCount} stories fit the minimum ${minimumStories} stories available across ${config.playerCount} ${config.couples ? 'teams' : 'players'}.`
      : `Too many game stories: the minimum submissions provide ${minimumStories}, but the game needs ${config.storyCount}.`;
    $('custom-rule-warning').classList.toggle('is-invalid', !storyCountFits);
  }

  if ($('live-votes')) {
    const votes = s.round.votes || [];
    $('live-votes').innerHTML = votes.length
      ? votes.map(vote => `
          <li class="live-vote-token" style="${teamColorStyle({ teamColor: vote.voterColor })}">
            <div class="live-vote-user">
              ${avatar({
                id: vote.voterId,
                name: vote.voterName,
                avatarColor: vote.voterColor
              })}
              <strong class="live-vote-name">${escapeHTML(vote.voterName)}</strong>
            </div>
            ${s.rules.couples && vote.voterTeam
              ? `<span class="live-vote-team" style="${teamColorStyle({ teamColor: vote.voterTeamColor })}">Team: ${escapeHTML(vote.voterTeam)}</span>`
              : ''}
            <div class="live-vote-choice">
              <span>Voted for</span>
              <strong style="${teamColorStyle({ teamColor: vote.targetColor })}">${escapeHTML(vote.targetName)}</strong>
            </div>
          </li>
        `).join('')
      : '<li>Waiting for the first vote…</li>';
  }

  updateProgress();
}

function updateRulesDialog() {
  if (role !== 'host' || !state?.rules) return;

  const { rules } = state;
  const couples = rules.couples;
  const unit = couples ? 'team' : 'player';
  const doublePointsText = rules.doublePoints === 'none'
    ? 'Double points are off.'
    : rules.doublePoints === 'last'
      ? 'Only the last story doubles all points.'
      : rules.mode === 'standard'
        ? '1/2 Game Double Points: stories 6–10 score double.'
        : `The second half of the ${rules.storyCount}-story game doubles all points.`;

  $('rules-players').textContent = rules.mode === 'standard'
    ? '3–8 players each write completely true stories about the theme. With 3 players, each writes 4–5 stories; with 4–8 players, each writes 3–5.'
    : couples
      ? `${rules.playerCount} teams, with exactly two players per team. Each team submits ${rules.minStories}–${rules.maxStories} completely true stories about the theme.`
      : `${rules.playerCount} players each submit ${rules.minStories}–${rules.maxStories} completely true stories about the theme.`;
  $('rules-rounds').textContent = rules.mode === 'standard'
    ? '10 stories are chosen at random. Guess who wrote each one. Every player votes, including the author, who casts a bluff vote. Nobody can vote for themselves.'
    : `${rules.storyCount} stories are chosen at random. Guess which ${unit} wrote each one. Each ${unit} votes once; an author team casts one bluff vote. Nobody can vote for their own ${unit}.`;
  $('rules-scoring').textContent = `A correct guess earns 2 points. The author${couples ? ' team' : ''} earns 1 point for each other ${unit} fooled by the story. Bluff votes keep the round moving but do not affect the score.`;
  $('rules-double-points').textContent = `${doublePointsText} After each reveal, let the author tell the full story before the host continues.`;
}

function updateHostStartButton() {
  const button = $('start-game');

  if (!button || !state) return;

  const expected = config.mode === 'standard'
    ? state.players.length >= 3 && state.players.length <= 8
    : state.players.length === Number(config.playerCount);
  const teamsReady = !config.couples ||
    state.players.every(player => player.memberNames.length === 2);
  const storyCountFits = config.mode !== 'custom' ||
    Number(config.storyCount) <= Number(config.playerCount) * Number(config.minStories);
  const themeReady = config.mode !== 'custom' || config.custom.trim().length > 0;

  button.disabled =
    !expected ||
    !teamsReady ||
    !storyCountFits ||
    !themeReady ||
    state.participants.some(player => !player.connected);
}

function wire() {
  if ($('invite')) {
    const localHost = ['localhost', '127.0.0.1', '::1']
      .includes(location.hostname);
    const origin = localHost
      ? state.phoneOrigin || location.origin
      : location.origin;
    const inviteUrl = `${origin}/`;
    $('invite').textContent = inviteUrl;
    $('invite').onclick = async () => {
      const copied = await copyText(inviteUrl);
      showCopyFeedback(copied
        ? 'Phone link copied to clipboard'
        : 'Could not copy automatically. Select the address to copy it.');
      $('invite').setAttribute(
        'aria-label',
        copied ? 'Phone link copied to clipboard' : 'Copy phone link to clipboard'
      );
    };
  }

  if ($('room-code')) {
    $('room-code').onclick = async () => {
      const copied = await copyText(state.code);
      showCopyFeedback(copied
        ? 'Room code copied to clipboard'
        : 'Could not copy the room code automatically.');
    };
  }

  if ($('start-form')) {
    $('custom').value = config.custom;

    document.querySelectorAll('[data-mode]').forEach(button => {
      button.onclick = () => {
        config.mode = button.dataset.mode;
        if (config.mode === 'custom' && config.custom === '') {
          $('custom').setAttribute('required', '');
        }
        renderKey = null;
        render();
        action('configure', configData());
      };
    });

    const toggle = $('theme-toggle');
    const menu = $('theme-menu');
    const themeOptions = menu
      ? [...menu.querySelectorAll('[data-theme]')]
      : [];

    const closeThemeMenu = restoreFocus => {
      if (!menu || !toggle) return;
      menu.hidden = true;
      toggle.setAttribute('aria-expanded', 'false');
      if (restoreFocus) toggle.focus();
    };

    const openThemeMenu = focusSelected => {
      if (!menu || !toggle) return;
      menu.hidden = false;
      toggle.setAttribute('aria-expanded', 'true');

      if (focusSelected) {
        (themeOptions.find(option => option.getAttribute('aria-selected') === 'true') || themeOptions[0]).focus();
      }
    };

    if (toggle && menu) {
      toggle.onclick = () => {
        if (menu.hidden) openThemeMenu(false);
        else closeThemeMenu(false);
      };

      toggle.onkeydown = event => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          openThemeMenu(true);
        }
      };
    }

    themeOptions.forEach((option, index) => {
      option.onclick = () => {
        config.theme = option.dataset.theme;
        $('theme-value').textContent = option.textContent.trim();

        themeOptions.forEach(item => {
          const selected = item === option;
          item.setAttribute('aria-selected', String(selected));
        });

        closeThemeMenu(false);
        toggle.focus();
        action('configure', configData());
      };

      option.onkeydown = event => {
        if (event.key === 'Escape') {
          event.preventDefault();
          closeThemeMenu(true);
        } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          const direction = event.key === 'ArrowDown' ? 1 : -1;
          themeOptions[(index + direction + themeOptions.length) % themeOptions.length].focus();
        } else if (event.key === 'Home' || event.key === 'End') {
          event.preventDefault();
          themeOptions[event.key === 'Home' ? 0 : themeOptions.length - 1].focus();
        }
      };
    });

    document.onclick = event => {
      if (menu && !event.target.closest('.theme-picker')) {
        closeThemeMenu(false);
      }
      customSelects.forEach(root => {
        if (!root.contains(event.target)) closeCustomSelect(root);
      });
    };

    $('custom').oninput = () => {
      config.custom = $('custom').value;
    };

    $('custom').onchange = () => action('configure', configData());

    const customSelects = [...document.querySelectorAll('.custom-select')];
    const closeCustomSelect = (root, restoreFocus = false) => {
      const toggle = root.querySelector('.custom-select-toggle');
      const menu = root.querySelector('.custom-select-menu');
      if (!toggle || !menu) return;

      menu.hidden = true;
      toggle.setAttribute('aria-expanded', 'false');
      root.classList.remove('is-open');
      if (restoreFocus) toggle.focus();
    };

    const openCustomSelect = root => {
      const toggle = root.querySelector('.custom-select-toggle');
      const menu = root.querySelector('.custom-select-menu');
      if (!toggle || !menu) return;

      menu.hidden = false;
      toggle.setAttribute('aria-expanded', 'true');
      root.classList.add('is-open');
      (menu.querySelector('[aria-selected="true"]') || menu.querySelector('[role="option"]'))?.focus();
    };

    customSelects.forEach(root => {
      const id = root.dataset.customSelect;
      const toggle = root.querySelector('.custom-select-toggle');
      const menu = root.querySelector('.custom-select-menu');
      const options = [...menu.querySelectorAll('[role="option"]')];

      toggle.onclick = () => {
        if (menu.hidden) openCustomSelect(root);
        else closeCustomSelect(root);
      };

      toggle.onkeydown = event => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          openCustomSelect(root);
        }
      };

      root.onfocusout = event => {
        if (!root.contains(event.relatedTarget)) closeCustomSelect(root);
      };

      options.forEach((option, index) => {
        option.onclick = () => {
          const value = option.dataset.value;
          const label = option.querySelector('.custom-select-label').textContent.trim();
          options.forEach(item => {
            item.setAttribute('aria-selected', String(item === option));
          });
          toggle.dataset.value = value;
          $(`${id}-value`).innerHTML = `${option.dataset.icon === 'heart' ? customSelectHeart : ''}<span class="custom-select-label">${escapeHTML(label)}</span>`;
          closeCustomSelect(root);

          if (id === 'player-count') config.playerCount = Number(value);
          else if (id === 'story-count') config.storyCount = Number(value);
          else if (id === 'stories-per-player') config.minStories = Number(value);
          else if (id === 'double-points') config.doublePoints = value;
          else if (id === 'couples-mode') {
            config.couples = value === 'on';
            const minimumCount = 3;
            const maximumCount = config.couples ? 10 : 15;
            config.playerCount = Math.max(
              minimumCount,
              Math.min(maximumCount, Number(config.playerCount) || 4)
            );
            renderKey = null;
            render();
            action('configure', configData());
            return;
          }

          toggle.focus();
          action('configure', configData());
          updateProgress();
        };

        option.onkeydown = event => {
          if (event.key === 'Escape') {
            event.preventDefault();
            closeCustomSelect(root, true);
          } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            const direction = event.key === 'ArrowDown' ? 1 : -1;
            options[(index + direction + options.length) % options.length].focus();
          } else if (event.key === 'Home' || event.key === 'End') {
            event.preventDefault();
            options[event.key === 'Home' ? 0 : options.length - 1].focus();
          }
        };
      });
    });

    $('start-form').onsubmit = event => {
      event.preventDefault();

      action('start', configData());
    };
  }

  if ($('team-create-form')) {
    $('team-create-form').onsubmit = event => {
      event.preventDefault();
      action('team', {
        action: 'create',
        teamName: $('team-name').value
      });
    };
  }

  document.querySelectorAll('[data-team-action]').forEach(button => {
    button.onclick = () => action('team', {
      action: button.dataset.teamAction,
      teamId: button.dataset.teamId
    });
  });

  if ($('stories-form')) {
    const draft = read(draftKey()) || [];
    const storyInputs = [...document.querySelectorAll('[data-story-input]')];

    storyInputs.forEach((input, index) => {
      input.value = draft[index] || '';
    });

    const values = () =>
      storyInputs.map(input => input.value);
    const storySlider = $('story-slider');
    const updateStorySlider = () => {
      const ready = storyInputs
        .filter(input => input.required)
        .every(input => input.value.trim().length > 0);

      storySlider.setAttribute('aria-disabled', String(!ready));
      storySlider.tabIndex = ready ? 0 : -1;
      $('story-slider-label').textContent = ready
        ? 'Swipe right to lock in your stories'
        : 'Complete required stories to begin';
    };

    $('stories-form').oninput = () => {
      save(draftKey(), values());
      updateStoryPrivacyWarning();
      updateStorySlider();
    };

    updateStoryPrivacyWarning();
    updateStorySlider();
    wireSwipeSlider(storySlider, () => $('stories-form').requestSubmit());

    $('stories-form').onsubmit = event => {
      event.preventDefault();

      action('stories', {
        stories: values()
          .map(text => text.trim())
          .filter(Boolean)
      });
    };
  }

  if ($('begin')) {
    $('begin').onclick = () => {
      playNextStoryCue(false);
      action('begin');
    };
  }

  if ($('double-points-sound')) {
    $('double-points-sound').onclick = () => playSound(sounds.double);
  }

  if ($('next')) {
    $('next').onclick = () => {
      const nextNumber = state.round.number + 1;
      const rules = state.rules;
      const startsDoublePoints = rules.doublePoints === 'half'
        ? nextNumber > Math.floor(state.round.total / 2)
        : rules.doublePoints === 'last'
          ? nextNumber === state.round.total
          : false;
      playNextStoryCue(startsDoublePoints);

      action('next', {
        roundId: state.round.id
      });
    };
  }

  if ($('home')) {
    $('home').onclick = () => action('end');
  }

  if ($('story-archive')) {
    $('story-archive').onclick = () => action('archive');
  }

  if ($('end-game')) {
    $('end-game').onclick = () => action('end');
  }

  let selectedVote = null;
  const voteChoices = [...document.querySelectorAll('[data-vote]')];
  const lockVote = () => {
    if (selectedVote) action('vote', {
      authorId: selectedVote,
      roundId: state.round.id
    });
  };

  voteChoices.forEach(button => {
    button.onclick = () => {
      selectedVote = button.dataset.vote;
      voteChoices.forEach(choice => {
        const selected = choice === button;
        choice.classList.toggle('is-selected', selected);
        choice.setAttribute('aria-pressed', String(selected));
      });
      const slider = $('vote-slider');
      slider.setAttribute('aria-disabled', 'false');
      slider.setAttribute('aria-label', `Swipe right to lock in your vote for ${button.textContent.trim()}`);
      slider.tabIndex = 0;
      $('vote-slider-label').textContent = `Swipe right to lock in: ${button.textContent.trim()}`;
    };

  });

  const voteSlider = $('vote-slider');
  if (voteSlider) wireSwipeSlider(voteSlider, lockVote);

  if ($('speak')) {
    $('speak').onclick = () => {
      if (!('speechSynthesis' in window)) {
        $('error').textContent =
          'Speech is unavailable in this browser.';

        return;
      }

      speechSynthesis.cancel();

      speechSynthesis.speak(
        new SpeechSynthesisUtterance(state.round.text)
      );
    };
  }
}

function updateProgress() {
  updateHostStartButton();

  if (state?.round) {
    const round = state.round;
    if ($('progress')) {
      $('progress').textContent =
        `${round.voteCount}/${round.requiredVotes} votes in`;
    }

    const countdown = $('countdown-overlay');

    if (countdown) {
      const seconds = Number.isInteger(round.revealCountdown)
        ? round.revealCountdown
        : 0;
      countdown.hidden = seconds < 1;
      $('countdown-number').textContent = String(seconds);
    }
  } else if ($('countdown-overlay')) {
    $('countdown-overlay').hidden = true;
  }
}

if ($('rules')) {
  $('rules').onclick = () => {
    $('rules-dialog').showModal();
  };
}

if ($('close-rules')) {
  $('close-rules').onclick = () => {
    $('rules-dialog').close();
  };
}

initial();
