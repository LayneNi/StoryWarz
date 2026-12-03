const express = require('express');
const http = require('node:http');
const path = require('node:path');
const { randomBytes, randomInt, randomUUID } = require('node:crypto');
const { networkInterfaces } = require('node:os');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);

const io = new Server(server, {
  maxHttpBufferSize: 16000
});

const rooms = new Map();
const AVATAR_COLORS = [
  '#ff8792',
  '#ffc65f',
  '#7be4ad',
  '#73c9ff',
  '#d5a0ff',
  '#ffa66e',
  '#f2a4ca',
  '#a9d975',
  '#70d4c2',
  '#f08cce',
  '#b5c5ff',
  '#ff9f43',
  '#9bd7ff',
  '#d6e36a',
  '#c48cff',
  '#f5a78b',
  '#65d9a1',
  '#f0d26c',
  '#8fa4ed',
  '#e88e91'
];
const TEAM_COLORS = [
  '#62b6ff',
  '#55dc91',
  '#f4d35e',
  '#ff9f43',
  '#c792ff',
  '#ff77a8',
  '#4fd1c5',
  '#e87567',
  '#a6d86e',
  '#8fa4ed'
];
const port = Number(process.env.PORT) || 3000;
const STORY_ROUNDS = 10;
const DOUBLE_POINTS_START = STORY_ROUNDS / 2;
const MIN_PLAYERS = 3;
const MIN_STORIES = 3;
const MAX_STORIES = 5;
const CUSTOM_STORY_RANGES = [[3, 5], [4, 6], [5, 7], [6, 8]];
const REVEAL_VOTE_PAUSE_MS = 3000;

const THEMES = [
  ['Summer', 'Beach trips, heatwaves, summer jobs, or outdoor adventures.'],
  [
    'Alcohol & Nights Out',
    'Wild nights, party mishaps, or morning-after realizations.'
  ],
  ['School Days', 'Teachers, tests, and school or college memories.'],
  ['The Cold & Winter', 'Snowstorms, winter driving, or freezing adventures.'],
  [
    'Seasonal & Holidays',
    'Holiday chaos, family dinners, or New Year’s Eve.'
  ],
  [
    'Travel & Road Trips',
    'Missed flights, bad hotels, or road trip adventures.'
  ],
  [
    'Jobs & Work',
    'Awkward bosses, crazy customers, or workplace disasters.'
  ],
  [
    'Childhood & Family',
    'Siblings, parents, and memories of growing up.'
  ],
  ['Injuries & Close Calls', 'Stitches, broken bones, or lucky escapes.'],
  ['Food & Dining', 'Restaurant disasters or terrible cooking experiments.'],
  [
    'Sports & Competition',
    'Big wins, embarrassing losses, or pressure-filled moments.'
  ],
  [
    'Pets & Animals',
    'Pet antics, animal encounters, or unexpectedly wild moments.'
  ],
  [
    'Friends & Roommates',
    'Friendship mishaps, roommate habits, or plans gone sideways.'
  ],
  [
    'Technology & Internet',
    'Tech fails, online mix-ups, or messages sent to the wrong person.'
  ],
  [
    'Shopping & Money',
    'Bargains, impulse buys, lost wallets, or checkout surprises.'
  ],
  [
    'Public Moments',
    'Stage fright, karaoke, speeches, or accidental attention.'
  ],
  [
    'Neighbors & Community',
    'Unexpected favors, local characters, or community events.'
  ],
  [
    'Hobbies & Creative Projects',
    'Crafting mishaps, new hobbies, or projects that took over.'
  ]
];

const token = () => randomBytes(24).toString('hex');

const fail = message => {
  throw new Error(message);
};

app.get('/host', (_, res) => {
  res.sendFile(path.join(__dirname, 'public/host.html'));
});

app.use(express.static(path.join(__dirname, 'public')));

function roomCode() {
  let code;

  do {
    code = Array.from(
      { length: 4 },
      () => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'[randomInt(26)]
    ).join('');
  } while (rooms.has(code));

  return code;
}

function current(room) {
  return room.deck[room.index];
}

function multiplier(room) {
  const { doublePoints } = room.rules;

  if (doublePoints === 'none') return 1;
  if (doublePoints === 'last') {
    return room.index === room.deck.length - 1 ? 2 : 1;
  }

  const midpoint = room.rules.mode === 'standard'
    ? DOUBLE_POINTS_START
    : Math.floor(room.deck.length / 2);

  return room.index >= midpoint ? 2 : 1;
}

function competitors(room) {
  const grouped = new Map();

  for (const person of room.players) {
    const id = room.rules.couples ? person.teamId : person.id;

    if (!id) continue;

    if (!grouped.has(id)) {
      grouped.set(id, {
        id,
        name: room.rules.couples ? person.teamName : person.name,
        members: [],
        stories: [],
        score: 0
      });
    }

    const group = grouped.get(id);
    group.members.push(person);
    group.stories.push(...person.stories);
  }

  return [...grouped.values()].map(group => ({
    ...group,
    connected: group.members.every(person => Boolean(person.socket)),
    memberNames: group.members.map(person => person.name),
    score: Math.max(...group.members.map(person => person.score)),
    teamColor: room.rules.couples
      ? group.members[0]?.teamColor || null
      : group.members[0]?.avatarColor || null,
    avatarColor: room.rules.couples
      ? group.members[0]?.teamColor || group.members[0]?.avatarColor
      : group.members[0]?.avatarColor
  }));
}

function configuredCapacity(room) {
  if (room.rules.mode === 'standard') return 8;
  return room.rules.playerCount * (room.rules.couples ? 2 : 1);
}

function configuredCompetitorCount(room) {
  return room.rules.mode === 'standard'
    ? null
    : room.rules.playerCount;
}

function standardMinimumStories(playerCount) {
  return playerCount === MIN_PLAYERS ? MIN_STORIES + 1 : MIN_STORIES;
}

function normalizeRules(data) {
  const mode = data.mode === 'custom' ? 'custom' : 'standard';

  if (mode === 'standard') {
    return {
      mode,
      playerCount: null,
      storyCount: STORY_ROUNDS,
      minStories: MIN_STORIES,
      maxStories: MAX_STORIES,
      doublePoints: 'half',
      couples: false
    };
  }

  const couples = data.couples === true;
  const playerCount = Number(data.playerCount);
  const storyCount = Number(data.storyCount);
  const minStories = Number(data.minStories);
  const range = CUSTOM_STORY_RANGES.find(
    ([minimum]) => minimum === minStories
  );
  const doublePoints = ['none', 'half', 'last'].includes(data.doublePoints)
    ? data.doublePoints
    : null;
  const maxPlayers = couples ? 10 : 15;
  const minPlayers = MIN_PLAYERS;

  if (
    !Number.isInteger(playerCount) ||
    playerCount < minPlayers ||
    playerCount > maxPlayers
  ) {
    fail(`Choose ${minPlayers}–${maxPlayers} ${couples ? 'teams' : 'players'}.`);
  }

  if (!range) {
    fail('Choose a valid stories-per-player range.');
  }

  if (!Number.isInteger(storyCount) || storyCount < 1 || storyCount > 30) {
    fail('Choose a story game count from 1–30.');
  }

  if (storyCount > playerCount * minStories) {
    fail(
      `The story count cannot exceed ${playerCount * minStories} with ${playerCount} players and at least ${minStories} stories each.`
    );
  }

  if (!doublePoints) {
    fail('Choose a valid double-points option.');
  }

  return {
    mode,
    playerCount,
    storyCount,
    minStories,
    maxStories: range[1],
    doublePoints,
    couples
  };
}

function applyRules(room, data) {
  const rules = normalizeRules(data);
  const customTheme = typeof data.custom === 'string'
    ? data.custom.trim()
    : '';

  if (
    rules.mode === 'custom' &&
    room.players.length > rules.playerCount * (rules.couples ? 2 : 1)
  ) {
    fail('There are already more players connected than this game allows.');
  }

  const wasCouples = room.rules.couples;
  room.rules = rules;

  if (wasCouples !== rules.couples) {
    for (const person of room.players) {
      person.teamId = rules.couples ? null : person.id;
      person.teamName = rules.couples ? '' : person.name;
      person.teamColor = null;
    }
  }

  room.theme = room.rules.mode === 'custom'
    ? [
        customTheme || 'Custom theme',
        `Share completely true stories about ${customTheme || 'this theme'}.`
      ]
    : customTheme
      ? [
          customTheme,
          `Share completely true stories about ${customTheme}.`
        ]
      : THEMES[Number(data.theme)] || THEMES[0];
}

function active(socket) {
  const room = rooms.get(socket.data.code);

  if (!room) {
    fail('Room expired. Create or join another room.');
  }

  return room;
}

function host(socket) {
  const room = active(socket);

  if (room.hostSocket !== socket.id) {
    fail('Only the host can do that.');
  }

  return room;
}

function player(socket) {
  const room = active(socket);

  const person = room.players.find(
    p => p.id === socket.data.playerId && p.socket === socket.id
  );

  if (!person) {
    fail('Join as a player first.');
  }

  return [room, person];
}

function phoneOrigin() {
  const interfaces = Object.entries(networkInterfaces()).flatMap(
    ([name, addresses]) => (addresses || []).map(address => ({
      name,
      ...address
    }))
  );
  const ipv4 = interfaces.filter(
    address => address.family === 'IPv4' && !address.internal
  );
  const address =
    ipv4.find(item => /wi-?fi|wireless|ethernet/i.test(item.name)) || ipv4[0];

  return address
    ? `http://${address.address}:${port}`
    : `http://localhost:${port}`;
}

// Build a separate view for each device.
// Unrevealed authors and other players' votes stay on the server.
function view(room, person) {
  const story = current(room);
  const revealing = room.phase === 'reveal';
  const groups = competitors(room);
  const groupsById = new Map(groups.map(group => [group.id, group]));
  const personTeamId = person
    ? room.rules.couples ? person.teamId : person.id
    : null;
  const myGroup = personTeamId
    ? groups.find(group => group.id === personTeamId)
    : null;
  const rules = { ...room.rules };
  if (rules.mode === 'standard' && room.phase === 'lobby') {
    rules.minStories = standardMinimumStories(groups.length);
  }

  return {
    code: room.code,
    phase: room.phase,
    gameId: room.gameId,
    hostConnected: Boolean(room.hostSocket),
    phoneOrigin: phoneOrigin(),
    themes: THEMES,
    theme: room.theme,
    rules,
    teams: room.rules.couples && room.phase === 'lobby'
      ? groups.map(group => ({
          id: group.id,
          name: group.name,
          memberNames: group.memberNames,
          teamColor: group.teamColor,
          connected: group.connected
        }))
      : [],

    players: groups.map(group => ({
      id: group.id,
      name: group.name,
      memberNames: group.memberNames,
      avatarColor: group.avatarColor,
      teamColor: group.teamColor,
      score: group.score,
      connected: group.connected,
      storyCount: group.stories.length,
      ready: group.stories.length >= room.rules.minStories,
      voted: Object.hasOwn(room.votes, group.id)
    })),

    participants: room.players.map(p => ({
      id: p.id,
      name: p.name,
      avatarColor: room.rules.couples
        ? p.teamColor || p.avatarColor
        : p.avatarColor,
      connected: Boolean(p.socket),
      teamName: p.teamName,
      teamColor: p.teamColor || p.avatarColor,
      storyCount: p.stories.length,
      ready: Boolean(groupsById.get(room.rules.couples ? p.teamId : p.id)
        ?.stories.length >= room.rules.minStories)
    })),

    me: person
      ? {
          id: person.id,
          competitorId: personTeamId,
          needsTeam: room.rules.couples && !person.teamId,
          ready: Boolean(myGroup?.stories.length >= room.rules.minStories),
          voted: Boolean(personTeamId && Object.hasOwn(room.votes, personTeamId)),
          submitted: person.stories.length > 0,
          teamStories: room.rules.couples
            ? myGroup?.stories || []
            : [],
        }
      : null,

    round: ['guessing', 'reveal'].includes(room.phase)
      ? {
          id: room.roundId,
          number: room.index + 1,
          total: room.deck.length,
          text: story.text,
          multiplier: multiplier(room),
          voteCount: Object.keys(room.votes).length,
          requiredVotes: groups.length,
          revealCountdown: room.revealCountdown,

          ...(room.phase === 'guessing' &&
            (!person || (
              Object.keys(room.votes).length === groups.length &&
              room.revealCountdown === null
            ))
            ? {
                votes: Object.entries(room.votes).map(([voterId, vote]) => {
                  const voter = room.players.find(candidate => candidate.id === vote.voterId);
                  const voterGroup = groups.find(group => group.id === voterId);
                  const target = groups.find(group => group.id === vote.authorId);

                  return {
                    voterId: voter?.id || '',
                    voterName: voter?.name || 'Unknown player',
                    voterTeam: room.rules.couples ? voterGroup?.name || '' : '',
                    voterColor: voter?.avatarColor || null,
                    voterTeamColor: voterGroup?.teamColor || null,
                    targetName: target?.name || 'Unknown player',
                    targetColor: target?.teamColor || null
                  };
                })
              }
            : {}),

          ...(revealing
            ? {
                authorId: story.authorId,
                results: room.results
              }
            : {})
        }
      : null,
    storyArchive: room.phase === 'archive' ? room.storyArchive : undefined
  };
}

function broadcast(room) {
  if (room.hostSocket) {
    io.to(room.hostSocket).emit('state', view(room));
  }

  for (const p of room.players) {
    if (p.socket) {
      io.to(p.socket).emit('state', view(room, p));
    }
  }
}

function reveal(room) {
  if (room.phase !== 'guessing') return;

  clearRevealTimers(room);
  room.revealCountdown = null;

  const story = current(room);
  const candidates = competitors(room);
  const author = candidates.find(candidate => candidate.id === story.authorId);

  room.results = [];

  let fooled = 0;

  for (const candidate of candidates) {
    const guess = room.votes[candidate.id]?.authorId;

    if (candidate.id === author.id) {
      room.results.push({
        playerId: candidate.id,
        author: true,
        guess: guess || null,
        fooled: 0,
        points: 0
      });
      continue;
    }

    const correct = guess === author.id;
    const points = correct ? 2 * multiplier(room) : 0;

    if (guess && !correct) {
      fooled++;
    }

    for (const member of candidate.members) member.score += points;

    room.results.push({
      playerId: candidate.id,
      guess: guess || null,
      points
    });
  }

  const points = fooled * multiplier(room);

  for (const member of author.members) member.score += points;

  const authorResult = room.results.find(result => result.author);
  authorResult.fooled = fooled;
  authorResult.points = points;

  room.phase = 'reveal';

  broadcast(room);
}

function nextStory(room) {
  clearRevealTimers(room);
  room.index++;
  room.votes = {};
  room.revealCountdown = null;

  if (room.index >= room.deck.length) {
    room.phase = 'finished';
  } else {
    room.phase = 'guessing';
    room.roundId = randomUUID();
  }

  broadcast(room);
}

function startRevealCountdown(room) {
  room.revealCountdown = null;
  broadcast(room);

  room.revealDelayTimer = setTimeout(() => {
    room.revealDelayTimer = null;

    if (room.phase !== 'guessing') return;

    room.revealCountdown = 5;
    broadcast(room);

    room.revealTimer = setInterval(() => {
      if (room.phase !== 'guessing') {
        clearRevealTimers(room);
        return;
      }

      room.revealCountdown--;

      if (room.revealCountdown <= 0) {
        clearRevealTimers(room);
        reveal(room);
      } else {
        broadcast(room);
      }
    }, 1000);
  }, REVEAL_VOTE_PAUSE_MS);
}

function clearRevealTimers(room) {
  if (room.revealDelayTimer) clearTimeout(room.revealDelayTimer);
  if (room.revealTimer) clearInterval(room.revealTimer);

  room.revealDelayTimer = null;
  room.revealTimer = null;
}

function resetToLobby(room) {
  clearRevealTimers(room);
  room.revealCountdown = null;
  room.phase = 'lobby';
  room.gameId = randomUUID();
  room.theme = THEMES[0];
  room.deck = [];
  room.storyArchive = [];
  room.index = -1;
  room.roundId = null;
  room.votes = {};
  room.results = [];
  room.touched = Date.now();

  room.players.forEach(p => {
    p.score = 0;
    p.stories = [];
    if (!room.rules.couples) {
      p.teamId = p.id;
      p.teamName = p.name;
    }
  });
}

function bind(socket, room, person) {
  const oldId = person ? person.socket : room.hostSocket;

  // Reconnecting replaces the previous connection for this seat.
  if (oldId && oldId !== socket.id) {
    io.sockets.sockets.get(oldId)?.disconnect(true);
  }

  socket.data.code = room.code;
  socket.data.playerId = person?.id;

  if (person) {
    person.socket = socket.id;
  } else {
    room.hostSocket = socket.id;
    room.hostGoneAt = null;
  }

  room.touched = Date.now();
}

io.on('connection', socket => {
  let windowStart = Date.now();
  let requests = 0;

  function on(event, handler) {
    socket.on(event, (data, ack) => {
      if (typeof ack !== 'function') return;

      try {
        if (Date.now() - windowStart > 10000) {
          windowStart = Date.now();
          requests = 0;
        }

        if (++requests > 50) {
          fail('Too many requests. Wait a few seconds.');
        }

        const result = handler(data || {});

        ack({ ok: true, ...result });
      } catch (error) {
        ack({
          ok: false,
          error: error.message
        });
      }
    });
  }

  on('create', () => {
    if (socket.data.code) {
      fail('This tab already has a room.');
    }

    if (rooms.size >= 500) {
      fail('Server is full. Try again later.');
    }

    const code = roomCode();

    const room = {
      code,
      hostToken: token(),
      hostSocket: null,
      hostGoneAt: null,
      players: [],
      phase: 'lobby',
      theme: THEMES[0],
      rules: {
        mode: 'standard',
        playerCount: null,
        storyCount: STORY_ROUNDS,
        minStories: MIN_STORIES,
        maxStories: MAX_STORIES,
        doublePoints: 'half',
        couples: false
      },
      deck: [],
      storyArchive: [],
      index: -1,
      votes: {},
      revealCountdown: null,
      revealDelayTimer: null,
      revealTimer: null,
      touched: Date.now(),
      gameId: randomUUID()
    };

    rooms.set(code, room);
    bind(socket, room);
    broadcast(room);

    return {
      session: {
        code,
        token: room.hostToken
      }
    };
  });

  on('resume', data => {
    if (socket.data.code) {
      fail('Already connected to a room.');
    }

    const room = rooms.get(String(data.code).toUpperCase());

    if (!room) {
      fail('Room expired. Create or join another room.');
    }

    if (data.role === 'host' && data.token === room.hostToken) {
      bind(socket, room);
    } else {
      const p = room.players.find(p => p.token === data.token);

      if (data.role !== 'player' || !p) {
        fail('Saved seat is invalid.');
      }

      bind(socket, room, p);
    }

    broadcast(room);

    return {};
  });

  on('join', data => {
    if (socket.data.code) {
      fail('This tab has already joined.');
    }

    const room = rooms.get(
      String(data.code).trim().toUpperCase()
    );

    if (!room) {
      fail('Room not found. Check the code.');
    }

    if (room.phase !== 'lobby') {
      fail('This game has started. Join the next game.');
    }

    if (room.players.length >= configuredCapacity(room)) {
      fail(`Room is full (${configuredCapacity(room)} players).`);
    }

    const name =
      typeof data.name === 'string' ? data.name.trim() : '';

    if (!name || name.length > 15) {
      fail('Enter a name with 1–15 characters.');
    }

    if (
      room.players.some(
        p => p.name.toLowerCase() === name.toLowerCase()
      )
    ) {
      fail('That name is already taken.');
    }

    const availableAvatarColors = AVATAR_COLORS.filter(
      color => !room.players.some(player => player.avatarColor === color)
    );

    const p = {
      id: randomUUID(),
      token: token(),
      name,
      score: 0,
      avatarColor: availableAvatarColors[
        randomInt(availableAvatarColors.length)
      ],
      stories: [],
      teamId: null,
      teamName: room.rules.couples ? '' : name,
      teamColor: null,
      socket: null
    };

    room.players.push(p);

    bind(socket, room, p);
    broadcast(room);

    return {
      session: {
        code: room.code,
        token: p.token
      }
    };
  });

  on('configure', data => {
    const room = host(socket);

    if (room.phase !== 'lobby') {
      fail('Game rules can only be changed in the lobby.');
    }

    applyRules(room, data);
    broadcast(room);

    return {};
  });

  on('team', data => {
    const [room, person] = player(socket);

    if (
      room.phase !== 'lobby' ||
      room.rules.mode !== 'custom' ||
      !room.rules.couples
    ) {
      fail('Teams are only available for Custom Game couples mode.');
    }

    const groups = competitors(room);
    const currentTeam = groups.find(group => group.id === person.teamId);
    const teamAction = typeof data.action === 'string'
      ? data.action
      : 'join-or-create';
    const leaveCurrentTeam = () => {
      person.teamId = null;
      person.teamName = '';
      person.teamColor = null;
    };
    const joinTeam = team => {
      if (!team) fail('That team is no longer available.');
      if (team.id === person.teamId) return;
      if (team.members.length >= 2) {
        fail('That team already has two players.');
      }

      leaveCurrentTeam();
      person.teamId = team.id;
      person.teamName = team.name;
      person.teamColor = team.teamColor;
    };

    if (teamAction === 'leave') {
      if (person.teamId) {
        leaveCurrentTeam();
        broadcast(room);
      }
      return {};
    }

    if (teamAction === 'join') {
      joinTeam(groups.find(group => group.id === data.teamId));
      broadcast(room);
      return {};
    }

    if (!['create', 'join-or-create'].includes(teamAction)) {
      fail('Choose to create, join, or leave a team.');
    }

    const teamName = typeof data.teamName === 'string'
      ? data.teamName.trim()
      : '';

    if (!teamName || teamName.length > 20) {
      fail('Enter a team name with 1–20 characters.');
    }

    const existing = groups.find(
      team => team.name.toLowerCase() === teamName.toLowerCase()
    );

    if (teamAction === 'join-or-create' && existing) {
      joinTeam(existing);
      broadcast(room);
      return {};
    }

    if (existing) {
      fail('That team name is already in use.');
    }

    const teamsAfterLeaving = groups.length -
      (currentTeam?.members.length === 1 ? 1 : 0);

    if (teamsAfterLeaving >= room.rules.playerCount) {
      fail('All team slots are in use. Join an existing team with an open spot or wait for a slot to open.');
    }

    leaveCurrentTeam();
    const usedTeamColors = new Set(
      competitors(room).map(team => team.teamColor)
    );
    const teamColor = TEAM_COLORS.find(color => !usedTeamColors.has(color));

    if (!teamColor) {
      fail('No team colors are available.');
    }

    person.teamId = randomUUID();
    person.teamName = teamName;
    person.teamColor = teamColor;

    broadcast(room);

    return {};
  });

  on('start', data => {
    const room = host(socket);

    if (room.phase !== 'lobby') {
      fail('Game already started.');
    }

    if (data.mode === 'custom' && !String(data.custom || '').trim()) {
      fail('Enter a custom theme idea.');
    }

    applyRules(room, data);

    const groups = competitors(room);
    const expectedCount = configuredCompetitorCount(room);
    const validCount = room.rules.mode === 'standard'
      ? groups.length >= MIN_PLAYERS && groups.length <= 8
      : groups.length === expectedCount;

    if (!validCount || room.players.some(p => !p.socket)) {
      fail(room.rules.mode === 'standard'
        ? 'Need 3–8 connected players.'
        : `Need exactly ${expectedCount} connected ${room.rules.couples ? 'teams' : 'players'}.`);
    }

    if (room.rules.couples && groups.some(group => group.members.length !== 2)) {
      fail('Every team needs exactly two players.');
    }

    if (groups.some(group => !group.connected)) {
      fail('All players must be connected before the game starts.');
    }

    if (room.rules.mode === 'standard') {
      room.rules.minStories = standardMinimumStories(groups.length);
    }

    if (room.theme[0].length > 80) {
      fail('Custom theme must be 80 characters or fewer.');
    }

    room.phase = 'writing';

    broadcast(room);

    return {};
  });

  on('remove', data => {
    const room = host(socket);

    if (room.phase !== 'lobby') {
      fail('Players can only be removed in the lobby.');
    }

    const p = room.players.find(p => p.id === data.playerId);

    if (!p || p.socket) {
      fail('Only disconnected players can be removed.');
    }

    room.players = room.players.filter(
      p => p.id !== data.playerId
    );

    broadcast(room);

    return {};
  });

  on('stories', data => {
    const [room, p] = player(socket);
    const competitorId = room.rules.couples ? p.teamId : p.id;

    if (room.phase !== 'writing' || p.stories.length || !competitorId) {
      fail('Stories are already locked.');
    }

    const minimumSubmission = room.rules.couples ? 1 : room.rules.minStories;
    const maxForPlayer = room.rules.maxStories;

    if (
      !Array.isArray(data.stories) ||
      data.stories.length < minimumSubmission ||
      data.stories.length > maxForPlayer ||
      data.stories.some(
        s =>
          typeof s !== 'string' ||
          !s.trim() ||
          s.trim().length > 500
      )
    ) {
      fail(`Submit ${minimumSubmission}–${maxForPlayer} stories, each 1–500 characters.`);
    }

    const alreadyInPool = competitors(room)
      .find(group => group.id === competitorId)?.stories.length || 0;

    if (alreadyInPool + data.stories.length > room.rules.maxStories) {
      fail(`Your team's shared pool can contain at most ${room.rules.maxStories} stories.`);
    }

    if (
      room.rules.couples &&
      alreadyInPool < room.rules.minStories &&
      alreadyInPool + data.stories.length < room.rules.minStories
    ) {
      fail(`Your team needs at least ${room.rules.minStories} stories in its shared pool.`);
    }

    p.stories = data.stories.map(s => s.trim());

    broadcast(room);

    return {};
  });

  on('begin', () => {
    const room = host(socket);
    const groups = competitors(room);

    if (
      room.phase !== 'writing' ||
      groups.some(group => (
        group.stories.length < room.rules.minStories ||
        group.stories.length > room.rules.maxStories
      ))
    ) {
      fail('Wait for every player or team to submit its required stories.');
    }

    const deck = groups.flatMap(group =>
      group.stories.map(text => ({
        id: randomUUID(),
        text,
        authorId: group.id
      }))
    );

    for (let i = deck.length - 1; i > 0; i--) {
      const j = randomInt(i + 1);
      [deck[i], deck[j]] = [deck[j], deck[i]];
    }

    room.deck = deck.slice(0, room.rules.storyCount);
    const played = new Set(room.deck.map(story => story.id));
    room.storyArchive = deck.map(({ id, text, authorId }) => ({
      text,
      authorId,
      used: played.has(id)
    }));

    nextStory(room);

    return {};
  });

  on('vote', data => {
    const [room, p] = player(socket);
    const voterId = room.rules.couples ? p.teamId : p.id;

    if (
      room.phase !== 'guessing' ||
      data.roundId !== room.roundId ||
      !voterId
    ) {
      fail('That story has ended.');
    }

    if (Object.hasOwn(room.votes, voterId)) {
      fail('Your vote is already locked.');
    }

    if (
      !competitors(room).some(
        candidate => candidate.id === data.authorId
      )
    ) {
      fail('Invalid player.');
    }

    if (data.authorId === voterId) {
      fail('You cannot vote for yourself.');
    }

    room.votes[voterId] = {
      authorId: data.authorId,
      voterId: p.id
    };

    if (
      Object.keys(room.votes).length === competitors(room).length
    ) {
      startRevealCountdown(room);
    } else {
      broadcast(room);
    }

    return {};
  });

  on('next', data => {
    const room = host(socket);

    if (
      room.phase !== 'reveal' ||
      data.roundId !== room.roundId
    ) {
      fail('Wait for the reveal.');
    }

    nextStory(room);

    return {};
  });

  on('archive', () => {
    const room = host(socket);

    if (room.phase !== 'finished') {
      fail('Finish this game first.');
    }

    room.phase = 'archive';
    broadcast(room);

    return {};
  });

  on('end', () => {
    const room = host(socket);

    clearRevealTimers(room);

    const code = room.code;
    const socketIds = [room.hostSocket, ...room.players.map(p => p.socket)]
      .filter(Boolean);

    for (const id of socketIds) {
      const participant = io.sockets.sockets.get(id);

      if (participant) {
        participant.data = {};
        io.to(id).emit(
          'closed',
          'The host ended the game. Create or join a room to play again.'
        );
      }
    }

    rooms.delete(code);

    return {};
  });

  on('replay', () => {
    const room = host(socket);

    if (room.phase !== 'finished') {
      fail('Finish this game first.');
    }

    resetToLobby(room);

    broadcast(room);

    return {};
  });

  socket.on('disconnect', () => {
    const room = rooms.get(socket.data.code);

    if (!room) return;

    if (room.hostSocket === socket.id) {
      room.hostSocket = null;
      room.hostGoneAt = Date.now();
    }

    const p = room.players.find(p => p.socket === socket.id);

    if (p) {
      p.socket = null;
    }

    broadcast(room);
  });
});

// Allow ten minutes for a lost host to return.
// Also expire rooms after twelve hours.
setInterval(() => {
  for (const [code, room] of rooms) {
    const hostExpired =
      room.hostGoneAt &&
      Date.now() - room.hostGoneAt > 600000;

    const roomExpired =
      Date.now() - room.touched > 43200000;

    if (hostExpired || roomExpired) {
      clearRevealTimers(room);

      const ids = [
        room.hostSocket,
        ...room.players.map(p => p.socket)
      ].filter(Boolean);

      ids.forEach(id => {
        const socket = io.sockets.sockets.get(id);

        if (socket) {
          socket.data = {};
        }

        io.to(id).emit(
          'closed',
          'Room expired. Create or join a new room.'
        );
      });

      rooms.delete(code);
    }
  }
}, 30000).unref();

server.listen(port, '0.0.0.0', () => {
  console.log(`Host: http://localhost:${port}/host`);

  for (const addresses of Object.values(networkInterfaces())) {
    for (const address of addresses || []) {
      if (
        address.family === 'IPv4' &&
        !address.internal
      ) {
        console.log(
          `Phones on your Wi-Fi: http://${address.address}:${port}`
        );
      }
    }
  }
});
