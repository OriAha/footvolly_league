'use strict';

// ---- Config -------------------------------------------------------------
const APP_ID = '6a9815ee144fbfc9006da8b0';
const API = `https://octopus-league-hub.base44.app/api/apps/${APP_ID}/entities`;
const OUR_TEAM_ID = '6ac7b37db830138dfc0f7106'; // חות'ים
const OUR_TEAM_NAME_RE = /חות/;
const OUR_LEAGUE_NAME = 'ליגה שנייה';
const FINISHED = 'הסתיים';
const CACHE_KEY = 'fl-cache-v1';
const AUTO_REFRESH_MS = 2 * 60 * 1000;
const APP_VERSION = 23;

// Same queries the league site itself makes for its public pages.
const SOURCES = {
  games: 'Game?sort=-updated_date&limit=500',
  teams: 'Team?sort=-updated_date&limit=300',
  leagues: 'League?sort=order&limit=20',
  settings: 'Settings?sort=-updated_date&limit=5',
};
const LEAGUE_KEY = 'fl-league';
const SITE = 'https://octopus-league-hub.base44.app';

// ---- State --------------------------------------------------------------
let data = null; // { games, teams, leagues, fetchedAt }
let ourTeam = null;
let loadError = null;

// ---- Data loading -------------------------------------------------------
async function fetchEntity(path) {
  const res = await fetch(`${API}/${path}`, { headers: { 'X-App-Id': APP_ID } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

// Keep only the fields the app shows (team records also hold registration/payment data).
function slimTeam(t) {
  return { id: t.id, name: t.name, league_id: t.league_id, league_name: t.league_name,
    players: Array.isArray(t.players) ? t.players : [], color: t.color || null,
    logo_url: t.logo_url || null, approval_status: t.approval_status };
}

// Only the scoring rules; the settings record also holds payment/registration data.
function slimSettings(s) {
  s = s || {};
  return { season_name: s.season_name || '', win_points: s.win_points ?? 2, loss_points: s.loss_points ?? 1,
    tiebreakers: s.tiebreakers || 'הפרש נקודות, מפגש ישיר' };
}

async function loadData() {
  const [games, teams, leagues, settings] = await Promise.all([
    fetchEntity(SOURCES.games), fetchEntity(SOURCES.teams), fetchEntity(SOURCES.leagues),
    fetchEntity(SOURCES.settings),
  ]);
  return { games, teams: teams.map(slimTeam), leagues, settings: slimSettings(settings[0]), fetchedAt: Date.now() };
}

function readCache() {
  try { return JSON.parse(localStorage.getItem(CACHE_KEY)); } catch { return null; }
}
function writeCache(d) {
  try { localStorage.setItem(CACHE_KEY, JSON.stringify(d)); } catch { /* storage unavailable */ }
}

function setData(d) {
  data = d;
  ourTeam = data.teams.find(t => t.id === OUR_TEAM_ID)
    || data.teams.find(t => OUR_TEAM_NAME_RE.test(t.name) && t.league_name === OUR_LEAGUE_NAME)
    || null;
}

let refreshing = false;
async function refresh() {
  if (refreshing) return;
  refreshing = true;
  document.body.classList.add('is-refreshing');
  try {
    if (route().tab === 'alerts') historyState.loaded = false;
    const [d] = await Promise.all([loadData(), loadNotes().catch(() => { /* keep cached notes */ })]);
    setData(d);
    writeCache(d);
    loadError = null;
  } catch (e) {
    loadError = e;
  } finally {
    refreshing = false;
    document.body.classList.remove('is-refreshing');
    // Don't re-render under someone typing a note (it would close the keyboard).
    const typing = document.activeElement && document.activeElement.matches('#app textarea');
    if (data && typing) updateFooter(); else render();
  }
}

// ---- Game helpers -------------------------------------------------------
const isFinished = g => g.status === FINISHED;
const sideOf = (g, teamId) => (g.team_a_id === teamId ? 'a' : g.team_b_id === teamId ? 'b' : null);
const other = s => (s === 'a' ? 'b' : 'a');
const teamName = (g, s) => g[`team_${s}_name`] || g[`team_${s}_placeholder`] || '—';
const teamIdOf = (g, s) => g[`team_${s}_id`] || null;

// Mirrors the league site's own winner logic.
function winnerSide(g) {
  if (!isFinished(g)) return null;
  if (g.winner_team_id) {
    if (g.winner_team_id === g.team_a_id) return 'a';
    if (g.winner_team_id === g.team_b_id) return 'b';
    return null;
  }
  const a = Number(g.score_a), b = Number(g.score_b);
  return a > b ? 'a' : b > a ? 'b' : null;
}

// 'W' | 'L' | 'T' | null from the given team's point of view.
function resultFor(g, teamId) {
  const s = sideOf(g, teamId);
  if (!s || !isFinished(g)) return null;
  const w = winnerSide(g);
  return w === null ? 'T' : w === s ? 'W' : 'L';
}

// Score text from the given side's point of view (that side's score first).
function scoreText(g, s) {
  if (g.is_technical_win) return 'ניצחון טכני';
  const o = other(s);
  const sets = Array.isArray(g.sets) ? g.sets.filter(x => x && x.a !== '' && x.a != null && x.b !== '' && x.b != null) : [];
  if (sets.length) return sets.map(x => `${x[s]}:${x[o]}`).join(' · ');
  if (g[`score_${s}`] != null && g[`score_${o}`] != null) return `${g[`score_${s}`]}:${g[`score_${o}`]}`;
  return g.sets_summary || '';
}

const timeOf = g => g.time || '';
const SLOT_MINUTES = 25;
// Over = result entered, or (no result yet) its slot has passed: an earlier day, or today and more
// than one slot after its official/estimated start. Lets "המשחק הבא" move on before results come in.
function isOver(g, now = new Date()) {
  if (isFinished(g)) return true;
  if (!g.date) return false;
  // Game dates/times are Israel time, whatever the phone's time zone.
  const [today, clock] = IL_CLOCK.format(now).split(' ');
  if (g.date !== today) return g.date < today;
  if (!timeOf(g)) return false;
  const [h, m] = timeOf(g).split(':').map(Number), [nh, nm] = clock.split(':').map(Number);
  return nh * 60 + nm >= h * 60 + m + SLOT_MINUTES;
}
const IL_CLOCK = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

const BRACKET_ORDER = { cr1: 1, cr2: 2, sf1: 3, sf2: 4, third: 5, final: 6 };
function gameSort(a, b) {
  return (a.date || '9999').localeCompare(b.date || '9999')
    || (timeOf(a) || '99:99').localeCompare(timeOf(b) || '99:99')
    || (BRACKET_ORDER[a.bracket_key] || 0) - (BRACKET_ORDER[b.bracket_key] || 0)
    || (a.round_number || 0) - (b.round_number || 0);
}

// ---- Playoffs -----------------------------------------------------------
// Crossovers (3v6, 4v5) on the last regular date, then the Final Four. Until the league fills in the
// teams, games carry placeholders ("מקום 3", "מנצחת הצלבה 1"); we resolve them from the live table
// and from finished playoff games, marked as "כרגע".
const isPlayoff = g => !!g && (g.is_final_four || ['crossover', 'semifinal', 'final', 'third'].includes(g.game_type));
const roundLabel = (n, g) => (isPlayoff(g) && g.bracket_label ? g.bracket_label : n >= 90 ? 'פיינל פור' : `מחזור ${n ?? '—'}`);

// → { team, projected } for side s of game g (team null when it can't be known yet).
function resolveSide(g, s, depth = 0) {
  const id = teamIdOf(g, s);
  if (id) return { team: teamById(id), projected: false };
  const ph = g[`team_${s}_placeholder`] || '', src = g[`source_${s}`] || '';
  const m = ph.match(/^מקום\s*(\d+)$/);
  if (m) {
    const table = standings(g.league_id);
    const row = table.some(r => r.played) ? table[Number(m[1]) - 1] : null;
    return { team: row ? row.team : null, projected: true };
  }
  const sm = src.match(/^(\w+)_(winner|loser)$/);
  if (sm && depth < 3) {
    const from = data.games.find(x => x.league_id === g.league_id && x.bracket_key === sm[1]);
    if (from && isFinished(from)) {
      const w = winnerSide(from);
      if (w) return resolveSide(from, sm[2] === 'winner' ? w : other(w), depth + 1);
    }
  }
  return { team: null, projected: true };
}
function playoffGames(leagueId) {
  return data.games.filter(g => g.league_id === leagueId && isPlayoff(g)).sort(gameSort);
}
// The playoff game this team is (projected to be) in: by id once set, else by resolved placeholder.
function projectedSide(g, teamId) {
  for (const s of ['a', 'b']) { const r = resolveSide(g, s); if (r.team && r.team.id === teamId) return s; }
  return null;
}

function gamesOf(teamId) {
  return data.games.filter(g => g.team_a_id === teamId || g.team_b_id === teamId).sort(gameSort);
}

function recordOf(teamId) {
  const r = { W: 0, L: 0, T: 0, played: 0 };
  for (const g of gamesOf(teamId)) {
    const res = resultFor(g, teamId);
    if (res) { r[res]++; r.played++; }
  }
  return r;
}

const teamById = id => data.teams.find(t => t.id === id) || null;
const isApproved = t => t.approval_status === 'אושרה';

// Mirrors the league site's standings: regular-season finished games only,
// sorted by league points then points difference, 2-way ties by head-to-head.
function standings(leagueId) {
  const { win_points: wp, loss_points: lp } = data.settings || slimSettings();
  const rows = data.teams.filter(t => t.league_id === leagueId && isApproved(t)).map(t => ({
    team: t, played: 0, wins: 0, losses: 0, pf: 0, pa: 0, diff: 0, pts: 0, tied: false,
  }));
  const byId = Object.fromEntries(rows.map(r => [r.team.id, r]));
  const h2h = {};
  for (const g of data.games) {
    if (!isFinished(g) || g.is_final_four || (g.game_type && g.game_type !== 'regular')) continue;
    const A = byId[g.team_a_id], B = byId[g.team_b_id];
    if (!A || !B) continue;
    const a = Number(g.score_a) || 0, b = Number(g.score_b) || 0;
    A.played++; B.played++; A.pf += a; A.pa += b; B.pf += b; B.pa += a;
    let w = null;
    if (g.winner_team_id && (g.winner_team_id === g.team_a_id || g.winner_team_id === g.team_b_id)) w = g.winner_team_id;
    else if (a > b) w = g.team_a_id;
    else if (b > a) w = g.team_b_id;
    if (!w) continue;
    const l = w === g.team_a_id ? g.team_b_id : g.team_a_id;
    byId[w].wins++; byId[w].pts += wp; byId[l].losses++; byId[l].pts += lp;
    (h2h[w] ||= {})[l] = (h2h[w][l] || 0) + 1;
  }
  rows.forEach(r => { r.diff = r.pf - r.pa; });
  rows.sort((x, y) => y.pts - x.pts || y.diff - x.diff || x.team.name.localeCompare(y.team.name, 'he'));
  const out = [];
  for (let i = 0; i < rows.length;) {
    let j = i;
    while (j < rows.length && rows[j].pts === rows[i].pts && rows[j].diff === rows[i].diff) j++;
    const grp = rows.slice(i, j);
    if (grp.length === 2) {
      const [x, y] = grp, xy = h2h[x.team.id]?.[y.team.id] || 0, yx = h2h[y.team.id]?.[x.team.id] || 0;
      if (yx > xy) grp.reverse(); else if (xy === yx && x.played) grp.forEach(r => { r.tied = true; });
    } else if (grp.length > 2 && grp[0].played) grp.forEach(r => { r.tied = true; });
    out.push(...grp);
    i = j;
  }
  out.forEach((r, i) => { r.rank = i + 1; });
  return out;
}

// Selected league for the league-wide tabs (defaults to ours).
function currentLeagueId() {
  let id = null;
  try { id = localStorage.getItem(LEAGUE_KEY); } catch { /* storage unavailable */ }
  if (id && data.leagues.some(l => l.id === id)) return id;
  return (ourTeam && ourTeam.league_id) || (data.leagues.find(l => l.name === OUR_LEAGUE_NAME) || data.leagues[0] || {}).id;
}
function setLeague(id) {
  try { localStorage.setItem(LEAGUE_KEY, id); } catch { /* storage unavailable */ }
  render();
}
window.setLeague = setLeague;

// ---- Formatting ---------------------------------------------------------
const WEEKDAY = new Intl.DateTimeFormat('he-IL', { weekday: 'long' });
function parseDate(d) {
  if (!d) return null;
  const [y, m, day] = d.split('-').map(Number);
  return new Date(y, m - 1, day);
}
function fmtDate(d) {
  const dt = parseDate(d);
  if (!dt) return 'תאריך ייקבע';
  return `${WEEKDAY.format(dt)} ${dt.getDate()}.${dt.getMonth() + 1}`;
}
function daysUntil(d) {
  const dt = parseDate(d);
  if (!dt) return null;
  const today = new Date(); today.setHours(0, 0, 0, 0);
  return Math.round((dt - today) / 86400000);
}
function relDay(n) {
  if (n === null) return '';
  if (n === 0) return 'היום!';
  if (n === 1) return 'מחר';
  if (n > 1) return `בעוד ${n} ימים`;
  return '';
}
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
const RESULT_LABEL = { W: 'ניצחון', L: 'הפסד', T: 'תיקו' };
function badge(res) {
  if (!res) return '';
  return `<span class="badge badge-${res}">${RESULT_LABEL[res]}</span>`;
}
function dot(team) {
  const c = team && /^#[0-9a-f]{3,8}$/i.test(team.color || '') ? team.color : 'var(--muted)';
  return `<span class="dot" style="background:${c}"></span>`;
}
function recordText(r) {
  if (!r.played) return 'טרם שיחקו';
  return `${r.W} נצ׳ · ${r.L} הפ׳${r.T ? ` · ${r.T} תיקו` : ''}`;
}
function playersParen(team) {
  return team && team.players.length ? ` <span class="players-paren">(${team.players.map(esc).join(', ')})</span>` : '';
}
function teamLink(id, name) {
  return id ? `<a class="team-link" href="#/team/${esc(id)}">${esc(name)}</a>` : `<span>${esc(name)}</span>`;
}
function whenText(g) {
  const bits = [];
  bits.push(g.time ? g.time : 'שעה תפורסם');
  if (g.court) bits.push(`מגרש ${esc(g.court)}`);
  return bits.join(' · ');
}

// ---- Views --------------------------------------------------------------
function viewHome() {
  if (!ourTeam) return `<div class="empty">לא נמצאה הקבוצה חות'ים בנתוני הליגה.</div>`;
  const games = gamesOf(ourTeam.id);
  const rec = recordOf(ourTeam.id);
  const next = games.find(g => !isOver(g));

  // Live table position, from the same standings as the טבלאות tab.
  const table = standings(ourTeam.league_id);
  // Opponents' live table position (shown once the league has results).
  const rankOf = id => { const r = table.find(x => x.team.id === id); return r && table.some(x => x.played) ? r.rank : null; };
  const row = table.find(r => r.team.id === ourTeam.id);
  const started = table.some(r => r.played);
  const rankBox = row ? `
      <a class="rank-box" href="#/standings" onclick="setLeague('${esc(ourTeam.league_id)}')">
        <div class="rank-main"><span class="rank-label">מקום בטבלה</span>
          <span class="rank-num">${started ? row.rank : '—'}</span><span class="rank-of">מתוך ${table.length}</span></div>
        <div class="rank-side">${started
          ? `<span><b>${row.pts}</b> נק׳</span><span dir="ltr">${row.diff > 0 ? '+' : ''}${row.diff}</span><small>הפרש</small>`
          : '<small>יתעדכן אחרי המחזור הראשון</small>'}</div>
        <span class="chev">‹</span>
      </a>` : '';

  let html = `
    <section class="hero">
      <div class="hero-team">${dot(ourTeam)}<h1>${esc(ourTeam.name)}</h1></div>
      <div class="players">${ourTeam.players.map(p => `<span class="chip">${esc(p)}</span>`).join('')}</div>
      ${rankBox}
      <div class="stats">
        <div><b>${games.length}</b><small>משחקים</small></div>
        <div><b class="c-W">${rec.W}</b><small>ניצחונות</small></div>
        <div><b class="c-L">${rec.L}</b><small>הפסדים</small></div>
        <div><b>${games.length - rec.played}</b><small>נותרו</small></div>
      </div>
    </section>`;

  if (next) {
    const s = sideOf(next, ourTeam.id), os = other(s);
    const oppId = teamIdOf(next, os), opp = teamById(oppId);
    html += `
      <a class="next-card" href="${oppId ? `#/team/${esc(oppId)}` : '#/'}">
        <div class="next-label">המשחק הבא · ${relDay(daysUntil(next.date)) || fmtDate(next.date)}</div>
        <div class="next-vs">נגד ${dot(opp)} <strong>${esc(teamName(next, os))}</strong></div>
        ${opp && opp.players.length ? `<div class="next-players">(${opp.players.map(esc).join(', ')})</div>` : ''}
        <div class="next-meta">${esc(roundLabel(next.round_number, next))} · ${fmtDate(next.date)} · ${whenText(next)}</div>
        ${opp ? `<div class="next-meta">${rankOf(opp.id) ? `מקום ${rankOf(opp.id)} בטבלה · ` : ''}מאזן היריבה: ${recordText(recordOf(opp.id))}</div>` : ''}
        <div class="next-cta">לחצו לפרטי היריבה ←</div>
      </a>`;
  }

  html += `<h2 class="section-title">לוח המשחקים שלנו</h2>`;
  if (!games.length) return html + `<div class="empty">עדיין לא פורסם לוח משחקים.</div>`;

  // Group by round/date.
  const groups = [];
  for (const g of games) {
    const key = `${g.round_number ?? ''}|${g.date ?? ''}`;
    let grp = groups[groups.length - 1];
    if (!grp || grp.key !== key) groups.push(grp = { key, round: g.round_number, date: g.date, games: [] });
    grp.games.push(g);
  }

  for (const grp of groups) {
    const dd = daysUntil(grp.date);
    html += `<div class="round">
      <div class="round-head"><span>${esc(roundLabel(grp.round, grp.games[0]))}</span><span>${fmtDate(grp.date)}${dd !== null && dd >= 0 && dd <= 7 ? ` · ${relDay(dd)}` : ''}</span></div>`;
    for (const g of grp.games) {
      const s = sideOf(g, ourTeam.id), os = other(s);
      const oppId = teamIdOf(g, os), opp = teamById(oppId);
      const res = resultFor(g, ourTeam.id);
      const oppRec = opp ? recordOf(opp.id) : null;
      html += `
        <a class="game ${res ? `game-${res}` : ''} ${next === g ? 'game-next' : ''}" href="${oppId ? `#/team/${esc(oppId)}` : '#/'}">
          <div class="game-main">
            <div class="game-opp">${dot(opp)}<span>נגד <strong>${esc(teamName(g, os))}</strong>${oppId && noteText(oppId) ? ' <span class="has-note" title="יש הערות">📝</span>' : ''}${playersParen(opp)}</span></div>
            <div class="game-meta">${whenText(g)}${opp && rankOf(opp.id) ? ` · <span class="opp-rank">מקום ${rankOf(opp.id)}</span>` : ''}${oppRec ? ` · מאזן ${oppRec.played ? `${oppRec.W}-${oppRec.L}` : '0-0'}` : ''}</div>
          </div>
          <div class="game-side">
            ${res ? `${badge(res)}<span class="score">${esc(scoreText(g, s))}</span>` : `<span class="chev">‹</span>`}
          </div>
        </a>`;
    }
    html += `</div>`;
  }
  return html + playoffBlock(table, started);
}

// Our road through the playoffs, from the live table, plus the whole bracket.
function playoffBlock(table, started) {
  const po = playoffGames(ourTeam.league_id);
  if (!po.length) return '';
  const row = table.find(r => r.team.id === ourTeam.id);
  const mine = po.filter(g => projectedSide(g, ourTeam.id));
  const confirmed = mine.filter(g => sideOf(g, ourTeam.id));
  let status;
  if (!started || !row) status = 'הפלייאוף ייקבע לפי הטבלה בסוף העונה.';
  else if (confirmed.length) status = 'עלינו לפלייאוף! 🎉';
  else if (mine.length) {
    // The next playoff game we're (projected to be) in; once all are played, the last one.
    const g = mine.find(x => !isFinished(x)) || mine[mine.length - 1];
    const s = projectedSide(g, ourTeam.id), opp = resolveSide(g, other(s));
    const vs = opp.team ? `<strong>${esc(opp.team.name)}</strong>` : esc(teamName(g, other(s)));
    status = isFinished(g)
      ? `${g.bracket_label ? esc(g.bracket_label) : 'פלייאוף'}: ${winnerSide(g) === s ? 'ניצחנו' : 'הפסדנו'} את ${vs} ${esc(scoreText(g, s))}`
      : `כרגע במקום ${row.rank}: ${g.bracket_label ? esc(g.bracket_label) : 'פלייאוף'} ב${fmtDate(g.date)} נגד ${vs}`;
  } else if (row.rank <= 2) status = `כרגע במקום ${row.rank}: עולים ישר לחצי הגמר`;
  else status = `כרגע במקום ${row.rank}, מחוץ לפלייאוף. מקומות 1–6 עולים.`;
  let html = `<h2 class="section-title">פלייאוף</h2>
    <div class="po-status">${status}<small>לפי הטבלה כרגע. יתעדכן עם כל תוצאה ועם פרסום הקבוצות באתר הליגה.</small></div>`;
  let date = '';
  for (const g of po) {
    if (g.date !== date) { if (date) html += `</div>`; html += `<div class="round"><div class="round-head"><span>${g.round_number >= 90 ? 'פיינל פור' : 'הצלבות'}</span><span>${fmtDate(g.date)}</span></div>`; date = g.date; }
    html += fixtureRow(g, !!projectedSide(g, ourTeam.id));
  }
  return html + `</div>`;
}

function viewTeam(id) {
  const team = teamById(id);
  if (!team) return `<div class="empty">הקבוצה לא נמצאה. <a href="#/">חזרה ללוח</a></div>`;
  const games = gamesOf(id);
  const played = games.filter(isFinished).reverse(); // newest first
  const upcoming = games.filter(g => !isFinished(g));
  const rec = recordOf(id);
  const isUs = ourTeam && id === ourTeam.id;
  const vsUs = ourTeam && !isUs ? games.filter(g => sideOf(g, ourTeam.id)) : [];
  const table = standings(team.league_id);
  const row = table.find(r => r.team.id === id);
  const rankBox = row ? `
      <a class="rank-box" href="#/standings" onclick="setLeague('${esc(team.league_id)}')">
        <div class="rank-main"><span class="rank-label">מקום בטבלה</span>
          <span class="rank-num">${table.some(r => r.played) ? row.rank : '—'}</span><span class="rank-of">מתוך ${table.length}</span></div>
        <div class="rank-side">${row.played
          ? `<span><b>${row.pts}</b> נק׳</span><span dir="ltr">${row.diff > 0 ? '+' : ''}${row.diff}</span><small>הפרש</small>`
          : '<small>עוד לא שיחקו</small>'}</div>
        <span class="chev">‹</span>
      </a>` : '';

  let html = `
    <section class="hero">
      <div class="hero-team">${dot(team)}<h1>${esc(team.name)}</h1></div>
      <div class="sub">${esc(team.league_name || '')}</div>
      <h3 class="mini-title">שחקנים</h3>
      <div class="players">${team.players.length ? team.players.map(p => `<span class="chip">${esc(p)}</span>`).join('') : '<span class="muted">לא פורסמו שחקנים</span>'}</div>
      ${rankBox}
      <div class="stats">
        <div><b>${rec.played}</b><small>שוחקו</small></div>
        <div><b class="c-W">${rec.W}</b><small>ניצחונות</small></div>
        <div><b class="c-L">${rec.L}</b><small>הפסדים</small></div>
        <div><b>${rec.played ? Math.round((rec.W / rec.played) * 100) + '%' : '—'}</b><small>אחוז ניצחון</small></div>
      </div>
      ${played.length ? `<div class="form">${played.slice(0, 5).map(g => { const r = resultFor(g, id); return `<span class="form-${r}" title="${RESULT_LABEL[r]}">${r === 'W' ? 'נ' : r === 'L' ? 'ה' : 'ת'}</span>`; }).join('')}<small>5 אחרונים</small></div>` : ''}
    </section>`;

  if (!isUs) {
    html += `<section class="note-view"><div class="note-view-head"><strong>📝 הערות</strong></div>${noteBox(id)}</section>`;
  }

  if (vsUs.length) {
    html += `<h2 class="section-title">המשחקים שלנו מולם</h2><div class="round">`;
    for (const g of vsUs) html += gameRow(g, ourTeam.id, true);
    html += `</div>`;
  }

  html += `<h2 class="section-title">תוצאות קודמות</h2>`;
  if (!played.length) {
    html += `<div class="empty">הקבוצה עדיין לא שיחקה העונה. התוצאות יופיעו כאן אוטומטית כשיתעדכנו באתר הליגה.</div>`;
  } else {
    html += `<div class="round">${played.map(g => gameRow(g, id)).join('')}</div>`;
  }

  if (upcoming.length) {
    html += `<details class="upcoming"><summary>המשחקים הבאים שלהם (${upcoming.length})</summary><div class="round">${upcoming.map(g => gameRow(g, id)).join('')}</div></details>`;
  }
  return html;
}

// A game row from `teamId`'s point of view: date, opponent, score, W/L.
// `ours` labels the row as our own game ("חות'ים נגד ...").
function gameRow(g, teamId, ours = false) {
  const s = sideOf(g, teamId), os = other(s);
  const oppId = teamIdOf(g, os), opp = teamById(oppId);
  const res = resultFor(g, teamId);
  const vsOurs = ourTeam && oppId === ourTeam.id;
  const label = ours
    ? `<strong>${esc(teamName(g, s))}</strong> נגד ${esc(teamName(g, os))}`
    : `נגד ${vsOurs ? `<strong>${esc(teamName(g, os))}</strong> <span class="us-tag">אנחנו</span>` : teamLink(oppId, teamName(g, os))}`;
  return `
    <div class="game ${res ? `game-${res}` : ''}">
      <div class="game-main">
        <div class="game-opp">${dot(ours ? ourTeam : opp)}<span>${label}</span></div>
        <div class="game-meta">מחזור ${g.round_number ?? '—'} · ${fmtDate(g.date)}${isFinished(g) ? '' : ` · ${whenText(g)}`}</div>
      </div>
      <div class="game-side">${res ? `${badge(res)}<span class="score">${esc(scoreText(g, s))}</span>` : ''}</div>
    </div>`;
}

function leaguePicker(selected) {
  return `<div class="seg" role="tablist">${data.leagues.map(l =>
    `<button role="tab" class="${l.id === selected ? 'on' : ''}" onclick="setLeague('${esc(l.id)}')">${esc(l.name)}</button>`).join('')}</div>`;
}

function viewStandings() {
  const lid = currentLeagueId();
  const rows = standings(lid);
  const st = data.settings || slimSettings();
  let html = `<h1 class="page-title">טבלאות</h1>${leaguePicker(lid)}`;
  if (!rows.length) return html + `<div class="empty">אין קבוצות בליגה הזו.</div>`;
  html += `<div class="table-card"><table class="standings">
    <thead><tr><th>#</th><th class="t-name">קבוצה</th><th>מש׳</th><th>נ׳</th><th>ה׳</th><th>הפרש</th><th>נק׳</th></tr></thead><tbody>`;
  for (const r of rows) {
    const us = ourTeam && r.team.id === ourTeam.id;
    html += `<tr class="${us ? 'us' : ''}" onclick="location.hash='#/team/${esc(r.team.id)}'">
      <td>${r.rank}${r.tied ? '*' : ''}</td>
      <td class="t-name"><div class="t-cell">${dot(r.team)}<span>${esc(r.team.name)}</span></div></td>
      <td>${r.played}</td><td class="c-W">${r.wins}</td><td class="c-L">${r.losses}</td>
      <td dir="ltr">${r.diff > 0 ? '+' : ''}${r.diff}</td><td><b>${r.pts}</b></td></tr>`;
  }
  html += `</tbody></table>
    <div class="legend">ניצחון = ${esc(st.win_points)} נק׳ ליגה · הפסד = ${esc(st.loss_points)} נק׳ ליגה · שוברי שוויון: ${esc(st.tiebreakers)}${rows.some(r => r.tied) ? ' · * שוויון שיוכרע ע״י הנהלת הליגה' : ''}</div>
  </div>`;
  return html;
}

function viewSchedule(roundParam) {
  const lid = currentLeagueId();
  const games = data.games.filter(g => g.league_id === lid).sort(gameSort);
  const rounds = [...new Set(games.map(g => g.round_number).filter(n => n != null))].sort((a, b) => a - b);
  // Default to the first round that still has unplayed games.
  const nextRound = (games.find(g => !isFinished(g)) || {}).round_number;
  const round = roundParam === 'all' ? 'all' : roundParam != null && rounds.includes(Number(roundParam)) ? Number(roundParam) : (nextRound ?? rounds[0] ?? 'all');
  let html = `<h1 class="page-title">לוח משחקים</h1>${leaguePicker(lid)}
    <div class="chips-scroll">${rounds.map(n => `<a class="pill ${round === n ? 'on' : ''}" href="#/schedule/${n}">${n >= 90 ? 'פיינל פור' : `מחזור ${n}`}</a>`).join('')}<a class="pill ${round === 'all' ? 'on' : ''}" href="#/schedule/all">הכל</a></div>`;
  const shown = round === 'all' ? games : games.filter(g => g.round_number === round);
  if (!shown.length) return html + `<div class="empty">אין משחקים להצגה.</div>`;

  const groups = [];
  for (const g of shown) {
    const key = `${g.round_number ?? ''}|${g.date ?? ''}`;
    let grp = groups[groups.length - 1];
    if (!grp || grp.key !== key) groups.push(grp = { key, round: g.round_number, date: g.date, games: [] });
    grp.games.push(g);
  }
  for (const grp of groups) {
    html += `<div class="round"><div class="round-head"><span>${grp.round >= 90 ? 'פיינל פור' : `מחזור ${grp.round ?? '—'}`}</span><span>${fmtDate(grp.date)}</span></div>`;
    for (const g of grp.games) html += fixtureRow(g, ourTeam && (sideOf(g, ourTeam.id) || (isPlayoff(g) && projectedSide(g, ourTeam.id))));
    html += `</div>`;
  }
  return html;
}

// One game as "team A · time/score · team B". Playoff games get their label, and placeholder
// sides show who holds that spot right now ("כרגע").
function fixtureRow(g, ours) {
  const w = winnerSide(g);
  const side = s => {
    const r = resolveSide(g, s), t = r.team, id = teamIdOf(g, s);
    const label = id ? `<a href="#/team/${esc(id)}">${esc(teamName(g, s))}</a>` : esc(teamName(g, s));
    const sub = !id && t
      ? `<small class="fx-players">כרגע: <a href="#/team/${esc(t.id)}">${esc(t.name)}</a></small>`
      : t && t.players.length ? `<small class="fx-players">(${t.players.map(esc).join(', ')})</small>` : '';
    return `<div class="fx-team ${w === s ? 'won' : w ? 'lost' : ''}"><div class="fx-name">${label}${sub}</div>${dot(t)}</div>`;
  };
  const mid = isFinished(g)
    ? `<div class="fx-score">${esc(scoreText(g, 'a'))}</div>`
    : `<div class="fx-time">${g.time ? esc(g.time) : '—'}${g.court ? `<small>מגרש ${esc(g.court)}</small>` : ''}</div>`;
  const tag = isPlayoff(g) && g.bracket_label ? `<div class="fx-tag">${esc(g.bracket_label)}</div>` : '';
  return `<div class="fixture ${ours ? 'fx-ours' : ''} ${tag ? 'fx-po' : ''}">${tag}${side('a')}${mid}${side('b').replace('fx-team', 'fx-team fx-b')}</div>`;
}

function viewTeams() {
  const lid = currentLeagueId();
  const teams = data.teams.filter(t => t.league_id === lid && isApproved(t)).sort((a, b) => a.name.localeCompare(b.name, 'he'));
  let html = `<h1 class="page-title">קבוצות</h1>${leaguePicker(lid)}`;
  if (!teams.length) return html + `<div class="empty">אין קבוצות בליגה הזו.</div>`;
  html += `<div class="team-grid">`;
  for (const t of teams) {
    const rec = recordOf(t.id), us = ourTeam && t.id === ourTeam.id;
    html += `<a class="team-card ${us ? 'us' : ''}" href="#/team/${esc(t.id)}">
      <div class="team-card-head">${dot(t)}<strong>${esc(t.name)}</strong>${us ? '<span class="us-tag">אנחנו</span>' : ''}</div>
      <div class="team-card-players">${t.players.map(esc).join(' · ') || '—'}</div>
      <div class="team-card-rec">${recordText(rec)}</div>
    </a>`;
  }
  return html + `</div>`;
}

// Back within the app if we navigated here; otherwise (opened by direct link) go home.
function goBack() {
  let navigated = false;
  try { navigated = !!sessionStorage.getItem('fl-nav'); } catch { /* storage unavailable */ }
  if (navigated) history.back(); else navigate('#/');
}
window.goBack = goBack;

// ---- Render / routing ---------------------------------------------------
// ---- Notes (one shared text box per team, anyone can edit) -------------
// Firebase Realtime Database: /notes/{teamId} = { text, ts }. Anyone reads and writes (see
// firebase-rules.json); edits autosave and the last save wins.
const FIREBASE = {
  // Public web config (not a secret); access is enforced by firebase-rules.json.
  apiKey: 'AIzaSyDdcOE-Mu9OrW6fFUgPO5t3mg_T7ZmWbW0',
  databaseURL: 'https://footvolly-ori-kamar-default-rtdb.europe-west1.firebasedatabase.app',
};
const NOTES_CACHE_KEY = 'fl-notes-cache-v3';
const OLD_LOCAL_NOTES_KEY = 'fl-notes-v1';
const NOTE_MAX = 3000;

let allNotes = (() => { try { return JSON.parse(localStorage.getItem(NOTES_CACHE_KEY)) || {}; } catch { return {}; } })();

function noteText(teamId) {
  const n = allNotes[teamId];
  if (!n || typeof n !== 'object') return '';
  if (typeof n.text === 'string') return n.text;
  // Older shape (a list of separate notes): show them joined.
  return Object.values(n).filter(x => x && typeof x.text === 'string')
    .sort((a, b) => (a.ts || 0) - (b.ts || 0)).map(x => x.text).join('\n');
}
function setAllNotes(n) {
  allNotes = n && typeof n === 'object' ? n : {};
  try { localStorage.setItem(NOTES_CACHE_KEY, JSON.stringify(allNotes)); } catch { /* storage unavailable */ }
}
async function loadNotes() {
  const res = await fetch(`${FIREBASE.databaseURL}/notes.json`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const remote = (await res.json()) || {};
  // Keep what this device is still saving, so a refresh doesn't undo it.
  for (const id of Object.keys(pendingNotes)) remote[id] = { text: pendingNotes[id], ts: Date.now() };
  setAllNotes(remote);
}
async function saveNote(teamId, text) {
  const url = `${FIREBASE.databaseURL}/notes/${teamId}.json`;
  const res = text.trim()
    ? await fetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: text.slice(0, NOTE_MAX), ts: Date.now() }) })
    : await fetch(url, { method: 'DELETE' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const next = { ...allNotes };
  if (text.trim()) next[teamId] = { text: text.slice(0, NOTE_MAX), ts: Date.now() }; else delete next[teamId];
  setAllNotes(next);
}

function noteBox(teamId) {
  return `<textarea class="note-text" data-team="${esc(teamId)}" maxlength="${NOTE_MAX}" rows="3"
      placeholder="כתבו כאן הערות על הקבוצה – כל מי שנכנס לאתר רואה ויכול לערוך">${esc(noteText(teamId))}</textarea>
    <div class="note-status" data-status="${esc(teamId)}"></div>`;
}

const noteTimers = {};
const pendingNotes = {};
function setNoteStatus(id, text) {
  document.querySelectorAll(`[data-status="${CSS.escape(id)}"]`).forEach(el => { el.textContent = text; });
}
async function flushNote(id) {
  clearTimeout(noteTimers[id]);
  if (!(id in pendingNotes)) return;
  const text = pendingNotes[id];
  setNoteStatus(id, 'שומר…');
  try {
    await saveNote(id, text);
    if (pendingNotes[id] === text) { delete pendingNotes[id]; setNoteStatus(id, 'נשמר ✓'); }
  } catch {
    setNoteStatus(id, 'השמירה נכשלה – ננסה שוב בשינוי הבא');
  }
}
function autoGrow(ta) { ta.style.height = 'auto'; ta.style.height = Math.max(ta.scrollHeight + 2, 76) + 'px'; }
document.addEventListener('input', e => {
  const ta = e.target.closest && e.target.closest('textarea.note-text');
  if (!ta) return;
  autoGrow(ta);
  const id = ta.dataset.team;
  pendingNotes[id] = ta.value;
  setNoteStatus(id, 'ממתין לשמירה…');
  clearTimeout(noteTimers[id]);
  noteTimers[id] = setTimeout(() => flushNote(id), 1000);
});
document.addEventListener('focusout', e => {
  const ta = e.target.closest && e.target.closest('textarea.note-text');
  if (ta) flushNote(ta.dataset.team);
});
window.addEventListener('pagehide', () => Object.keys(pendingNotes).forEach(flushNote));

// Notes written before sharing existed lived only on this device: add them to the shared box once.
async function migrateLocalNotes() {
  let old = null;
  try { old = JSON.parse(localStorage.getItem(OLD_LOCAL_NOTES_KEY)); } catch { /* ignore */ }
  if (!old) return;
  await loadNotes();
  for (const [teamId, n] of Object.entries(old)) {
    if (!n || !n.text || !n.text.trim()) continue;
    const cur = noteText(teamId);
    if (!cur.includes(n.text.trim())) await saveNote(teamId, cur ? `${cur}\n${n.text.trim()}` : n.text.trim());
  }
  try { localStorage.removeItem(OLD_LOCAL_NOTES_KEY); } catch { /* ignore */ }
  render();
}

// Our league's other teams, ordered by when we next meet them.
function notesTeams() {
  if (!ourTeam) return [];
  const nextVs = {};
  for (const g of gamesOf(ourTeam.id)) {
    const opp = teamIdOf(g, other(sideOf(g, ourTeam.id)));
    if (opp && !isFinished(g) && !nextVs[opp]) nextVs[opp] = g;
  }
  return data.teams
    .filter(t => t.league_id === ourTeam.league_id && t.id !== ourTeam.id && isApproved(t))
    .map(t => ({ team: t, next: nextVs[t.id] || null }))
    .sort((a, b) => (a.next ? 0 : 1) - (b.next ? 0 : 1) || (a.next && b.next ? gameSort(a.next, b.next) : 0)
      || a.team.name.localeCompare(b.team.name, 'he'));
}

function viewNotes() {
  const items = notesTeams();
  let html = `<h1 class="page-title">הערות על היריבות</h1>
    <p class="page-sub">כל מי שנכנס לאתר יכול לקרוא ולערוך. השינויים נשמרים אוטומטית לכולם.</p>`;
  if (!items.length) return html + `<div class="empty">אין קבוצות להצגה.</div>`;
  for (const { team, next } of items) {
    html += `<div class="note-card" id="note-${esc(team.id)}">
      <div class="note-head">${dot(team)}<a class="team-link" href="#/team/${esc(team.id)}">${esc(team.name)}</a>${playersParen(team)}</div>
      <div class="note-meta">${next ? `המשחק הבא מולם: ${fmtDate(next.date)}${next.time ? ` · ${esc(next.time)}` : ''}` : 'אין משחק קרוב מולם'}</div>
      ${noteBox(team.id)}
    </div>`;
  }
  return html;
}

// ---- Push notifications -----------------------------------------------
// The app subscribes this device and stores the subscription in Firebase (/subs/{id});
// .github/workflows/watch.yml checks the league site every few minutes and sends the pushes.
const SUB_KEY = 'fl-push-sub';
const SCOPES = [['ours', 'רק ליגה שנייה'], ['all', 'כל הליגות']];
let pushState = { checked: false, subscribed: false, busy: false, error: '' };

const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
function savedSub() { try { return JSON.parse(localStorage.getItem(SUB_KEY)) || null; } catch { return null; } }
function storeSub(v) { try { if (v) localStorage.setItem(SUB_KEY, JSON.stringify(v)); else localStorage.removeItem(SUB_KEY); } catch { /* storage unavailable */ } }

async function checkPush() {
  if (!pushSupported()) return;
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    pushState.subscribed = !!(sub && savedSub() && Notification.permission === 'granted');
  } catch { pushState.subscribed = false; }
  pushState.checked = true;
  if (route().tab === 'alerts') render();
}

function b64urlToBytes(s) {
  const b64 = (s + '='.repeat((4 - (s.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(b64), c => c.charCodeAt(0));
}
async function putSub(id, sub, scope) {
  const j = sub.toJSON();
  const res = await fetch(`${FIREBASE.databaseURL}/subs/${id}.json`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ endpoint: j.endpoint, keys: j.keys, scope, ts: Date.now() }),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
}

async function enableAlerts(scope) {
  pushState = { ...pushState, busy: true, error: '' };
  render();
  try {
    const perm = await Notification.requestPermission(); // must run straight from the tap on iPhone
    if (perm !== 'granted') throw new Error(perm === 'denied' ? 'denied' : 'dismissed');
    const keyRes = await fetch(`${FIREBASE.databaseURL}/public/vapidPublicKey.json`, { cache: 'no-store' });
    const key = keyRes.ok ? await keyRes.json() : null;
    if (!key) throw new Error('nokey');
    const reg = await navigator.serviceWorker.ready;
    const sub = (await reg.pushManager.getSubscription())
      || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64urlToBytes(key) });
    const id = (savedSub() || {}).id || (Date.now().toString(36) + crypto.getRandomValues(new Uint32Array(4)).join('')).slice(0, 32);
    await putSub(id, sub, scope);
    storeSub({ id, scope });
    pushState.subscribed = true;
  } catch (e) {
    pushState.error = {
      denied: 'ההתראות חסומות. אפשר לאשר אותן בהגדרות הטלפון ← התראות ← חות\'ים.',
      dismissed: 'לא אושרו התראות. נסו שוב ובחרו "אפשר".',
      nokey: 'שירות ההתראות עוד לא הופעל בצד השרת. נסו שוב מאוחר יותר.',
    }[e.message] || 'לא הצלחנו להפעיל התראות. בדקו את החיבור ונסו שוב.';
  }
  pushState.busy = false;
  render();
}
async function disableAlerts() {
  pushState.busy = true; render();
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (sub) await sub.unsubscribe();
    const saved = savedSub();
    if (saved) await fetch(`${FIREBASE.databaseURL}/subs/${saved.id}.json`, { method: 'DELETE' });
  } catch { /* already gone */ }
  storeSub(null);
  pushState = { ...pushState, subscribed: false, busy: false, error: '' };
  render();
}
async function setAlertScope(scope) {
  const saved = savedSub();
  if (!saved) return;
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (sub) await putSub(saved.id, sub, scope);
    storeSub({ ...saved, scope });
  } catch { pushState.error = 'לא הצלחנו לשמור את הבחירה'; }
  render();
}
async function testAlert() {
  const reg = await navigator.serviceWorker.ready;
  reg.showNotification("חות'ים · בדיקה", { body: 'ככה ייראו ההתראות על עדכונים מהליגה 🎉', icon: 'icon-192.png', lang: 'he', dir: 'rtl' });
}
window.enableAlerts = enableAlerts;
window.disableAlerts = disableAlerts;
window.setAlertScope = setAlertScope;
window.testAlert = testAlert;

function alertsControls() {
  let html = `<h1 class="page-title">התראות</h1>
    <p class="page-sub">התראה לטלפון בכל פעם שמתעדכן משהו באתר הליגה: שעות ותאריכים של משחקים, מגרשים, תוצאות, משחקים חדשים ושינויים בקבוצות. הבדיקה רצה כל כ-10 דקות.</p>`;
  if (isIOS() && !isStandalone()) {
    return html + `<div class="alert-card">
      <h3>באייפון צריך קודם להתקין את האפליקציה</h3>
      <ol class="steps">
        <li>בספארי, לחצו על כפתור <b>השיתוף</b> <span class="kbd">⬆️</span></li>
        <li>בחרו <b>"הוסף למסך הבית"</b> ואז <b>"הוסף"</b></li>
        <li>פתחו את האפליקציה <b>מהאייקון</b> במסך הבית (דגל תימן)</li>
        <li>חזרו לכאן ולחצו "הפעלת התראות"</li>
      </ol>
      <small class="muted">אפל מאפשרת התראות מאתרים רק לאפליקציה שהותקנה למסך הבית (iOS 16.4 ומעלה).</small>
    </div>`;
  }
  if (!pushSupported()) return html + `<div class="empty">הדפדפן הזה לא תומך בהתראות. נסו מספארי באייפון (אחרי התקנה למסך הבית) או מכרום.</div>`;
  if (!pushState.checked) return html + `<div class="loading">בודק…</div>`;
  const scope = (savedSub() || {}).scope || 'ours';
  const seg = `<div class="seg">${SCOPES.map(([id, label]) =>
    `<button class="${scope === id ? 'on' : ''}" onclick="${pushState.subscribed ? `setAlertScope('${id}')` : `this.parentNode.dataset.scope='${id}';[...this.parentNode.children].forEach(b=>b.classList.toggle('on',b===this))`}">${label}</button>`).join('')}</div>`;
  if (pushState.subscribed) {
    html += `<div class="alert-card on">
      <h3>✅ ההתראות פעילות במכשיר הזה</h3>
      <div class="mini-title">על מה לקבל התראות</div>${seg}
      <div class="alert-actions">
        <button class="btn btn-ghost" onclick="testAlert()">🔔 התראת בדיקה</button>
        <button class="btn btn-ghost" onclick="disableAlerts()" ${pushState.busy ? 'disabled' : ''}>כיבוי התראות</button>
      </div>
    </div>`;
  } else {
    html += `<div class="alert-card">
      <div class="mini-title">על מה לקבל התראות</div>${seg.replace('<div class="seg">', '<div class="seg" id="scope-pick" data-scope="ours">')}
      <button class="btn btn-big" ${pushState.busy ? 'disabled' : ''} onclick="enableAlerts(document.getElementById('scope-pick').dataset.scope)">${pushState.busy ? 'מפעיל…' : '🔔 הפעלת התראות'}</button>
    </div>`;
  }
  if (pushState.error) html += `<div class="warn">${esc(pushState.error)}</div>`;
  return html;
}

// ---- Notification history (written by the watcher to Firebase /public/history) ----
const HISTORY_FILTER_KEY = 'fl-history-filter';
let historyState = { loading: false, loaded: false, items: [], error: false };
async function loadHistory() {
  historyState.loading = true;
  try {
    const q = `orderBy=${encodeURIComponent('"$key"')}&limitToLast=100`;
    const res = await fetch(`${FIREBASE.databaseURL}/public/history.json?${q}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    historyState.items = Object.values((await res.json()) || {}).filter(x => x && x.ts).sort((a, b) => b.ts - a.ts);
    historyState.error = false;
  } catch { historyState.error = true; }
  historyState.loading = false;
  historyState.loaded = true;
  if (route().tab === 'alerts') render();
}
function historyFilter() { try { return localStorage.getItem(HISTORY_FILTER_KEY) || 'ours'; } catch { return 'ours'; } }
function setHistoryFilter(f) { try { localStorage.setItem(HISTORY_FILTER_KEY, f); } catch { /* storage unavailable */ } render(); }
window.setHistoryFilter = setHistoryFilter;

const HIST_DAY = new Intl.DateTimeFormat('he-IL', { weekday: 'long', day: 'numeric', month: 'numeric', timeZone: 'Asia/Jerusalem' });
const HIST_TIME = new Intl.DateTimeFormat('he-IL', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jerusalem' });

function historyBlock() {
  if (!historyState.loaded && !historyState.loading) loadHistory();
  const f = historyFilter();
  const ourLeague = ourTeam && ourTeam.league_id;
  let html = `<h2 class="section-title">היסטוריית עדכונים</h2>
    <div class="seg">${SCOPES.map(([id, label]) => `<button class="${f === id ? 'on' : ''}" onclick="setHistoryFilter('${id}')">${label}</button>`).join('')}</div>`;
  if (!historyState.loaded) return html + `<div class="loading">טוען…</div>`;
  if (historyState.error && !historyState.items.length) return html + `<div class="empty">לא הצלחנו לטעון את ההיסטוריה.</div>`;
  const entries = historyState.items
    .map(e => ({ ...e, changes: (e.changes || []).filter(c => f === 'all' || c.ours || c.league_id === ourLeague) }))
    .filter(e => e.changes.length);
  if (!entries.length) return html + `<div class="empty">עדיין אין עדכונים. כל שינוי שיזוהה באתר הליגה יופיע כאן.</div>`;
  let day = '';
  for (const e of entries) {
    const d = HIST_DAY.format(new Date(e.ts));
    if (d !== day) { if (day) html += `</div>`; html += `<div class="round"><div class="round-head"><span>${esc(d)}</span></div>`; day = d; }
    const ours = e.changes.filter(c => c.ours), rest = e.changes.filter(c => !c.ours);
    html += `<div class="hist-item">
      <div class="hist-time">${esc(HIST_TIME.format(new Date(e.ts)))}</div>
      <div class="hist-lines">${[...ours, ...rest].map(c => `<div class="${c.ours ? 'hist-ours' : ''}">${esc(c.text)}</div>`).join('')}</div>
    </div>`;
  }
  return html + `</div>`;
}

function viewAlerts() {
  return alertsControls() + historyBlock();
}

const TABS = [
  { id: 'home', href: '#/', label: 'בית', icon: '🏠' },
  { id: 'standings', href: '#/standings', label: 'טבלאות', icon: '🏆' },
  { id: 'schedule', href: '#/schedule', label: 'לוח משחקים', icon: '📅' },
  { id: 'teams', href: '#/teams', label: 'קבוצות', icon: '👥' },
  { id: 'notes', href: '#/notes', label: 'הערות', icon: '📝' },
  { id: 'alerts', href: '#/alerts', label: 'התראות', icon: '🔔' },
];

function route() {
  const h = location.hash;
  let m;
  if ((m = h.match(/^#\/team\/([\w-]+)/))) return { tab: null, html: () => viewTeam(m[1]) };
  if (h.startsWith('#/standings')) return { tab: 'standings', html: viewStandings };
  if ((m = h.match(/^#\/schedule(?:\/([\w]+))?/))) return { tab: 'schedule', html: () => viewSchedule(m[1]) };
  if (h.startsWith('#/teams')) return { tab: 'teams', html: viewTeams };
  if (h.startsWith('#/notes')) return { tab: 'notes', html: viewNotes };
  if (h.startsWith('#/alerts')) return { tab: 'alerts', html: viewAlerts };
  return { tab: 'home', html: viewHome };
}

function renderTabs(active) {
  document.getElementById('tabs').innerHTML =
    TABS.map(t =>
      `<a href="${t.href}" class="${t.id === active ? 'on' : ''}" onclick="setMenu(false)"><span class="tab-icon" aria-hidden="true">${t.icon}</span><span>${t.label}</span></a>`).join('')
    + `<div class="theme-pick"><span>מצב תצוגה</span><div class="seg">${THEMES.map(([id, label]) =>
      `<button class="${currentTheme() === id ? 'on' : ''}" onclick="setTheme('${id}')">${label}</button>`).join('')}</div></div>`;
}

// ---- Theme (auto = follow the phone) -----------------------------------
const THEME_KEY = 'fl-theme';
const THEMES = [['auto', 'אוטומטי'], ['light', '☀️ בהיר'], ['dark', '🌙 כהה']];
function currentTheme() {
  try { return localStorage.getItem(THEME_KEY) || 'auto'; } catch { return 'auto'; }
}
function applyTheme(t) {
  if (t === 'auto') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = t;
}
function setTheme(t) {
  try { if (t === 'auto') localStorage.removeItem(THEME_KEY); else localStorage.setItem(THEME_KEY, t); } catch { /* storage unavailable */ }
  applyTheme(t);
  renderTabs(route().tab);
}
window.setTheme = setTheme;

// The header (with the ☰/✕ toggle) stays above the open menu, so the same button always closes it.
function setMenu(open) {
  const btn = document.getElementById('menu-btn');
  document.documentElement.style.setProperty('--hdr', document.querySelector('.topbar').offsetHeight + 'px');
  document.body.classList.toggle('menu-open', open);
  btn.setAttribute('aria-expanded', String(open));
  btn.textContent = open ? '✕' : '☰';
}
window.setMenu = setMenu;

function render() {
  const app = document.getElementById('app');
  if (!data) {
    app.innerHTML = loadError
      ? `<div class="empty">לא הצלחנו לטעון את נתוני הליגה (${esc(loadError.message)}).<br><button class="btn" onclick="refresh()">נסו שוב</button></div>`
      : `<div class="loading">טוען נתונים מהליגה…</div>`;
    return;
  }
  const r = route();
  renderTabs(r.tab);
  // Team pages get a back button in the sticky header, so it is visible at any scroll position.
  document.getElementById('head-back').hidden = r.tab !== null;
  app.innerHTML = (loadError ? `<div class="warn">מוצגים נתונים שמורים – אין חיבור לאתר הליגה כרגע.</div>` : '')
    + r.html();
  app.querySelectorAll('textarea.note-text').forEach(autoGrow);
  updateFooter();
}

function updateFooter() {
  document.getElementById('updated').textContent =
    `גרסה ${APP_VERSION} · עודכן ${new Date(data.fetchedAt).toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' })}`;
}

// Navigation. In-app links switch pages with pushState instead of letting the browser follow the
// #hash itself: on iPhone the browser's own hash navigation left new pages scrolled down.
// New pages open at the top; back/forward (incl. "חזרה") returns to where you were.
if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
const scrollPos = {};
let lastY = 0;
let shownHash = location.hash || '#/';
window.addEventListener('scroll', () => { lastY = window.scrollY; }, { passive: true });
function scrollToY(y) {
  const go = () => { window.scrollTo(0, y); document.documentElement.scrollTop = y; document.body.scrollTop = y; };
  go();
  requestAnimationFrame(go);
  setTimeout(go, 50);
  setTimeout(go, 150);
}
function showPage(restore) {
  const h = location.hash || '#/';
  if (h === shownHash) return;
  scrollPos[shownHash] = lastY;
  shownHash = h;
  setMenu(false);
  render();
  const m = h.match(/^#\/notes\/([\w-]+)/), card = m && document.getElementById('note-' + m[1]);
  if (card) {
    scrollToY(Math.max(0, card.getBoundingClientRect().top + window.scrollY - document.querySelector('.topbar').offsetHeight - 12));
    const ta = card.querySelector('textarea');
    if (ta) {
      ta.focus({ preventScroll: true });
      ta.setSelectionRange(ta.value.length, ta.value.length);
    }
  } else scrollToY(restore ? scrollPos[h] || 0 : 0);
}
function navigate(href) {
  try { sessionStorage.setItem('fl-nav', '1'); } catch { /* storage unavailable */ }
  if ((location.hash || '#/') !== href) history.pushState(null, '', href);
  showPage(false);
}
document.addEventListener('click', e => {
  const a = e.target.closest('a[href^="#"]');
  if (!a || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey) return;
  e.preventDefault();
  setMenu(false);
  navigate(a.getAttribute('href'));
});
window.addEventListener('popstate', () => showPage(true));
// Fallback for hash changes that don't come through navigate() (e.g. typed URLs).
window.addEventListener('hashchange', () => showPage(false));
document.getElementById('refresh').addEventListener('click', refresh);
document.getElementById('menu-btn').addEventListener('click', () => setMenu(!document.body.classList.contains('menu-open')));
const scrim = document.getElementById('scrim');
scrim.addEventListener('click', () => setMenu(false));
scrim.addEventListener('touchend', e => { e.preventDefault(); setMenu(false); });
document.addEventListener('keydown', e => { if (e.key === 'Escape') setMenu(false); });
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && data && Date.now() - data.fetchedAt > AUTO_REFRESH_MS) refresh();
});
setInterval(() => { if (document.visibilityState === 'visible') refresh(); }, AUTO_REFRESH_MS);

migrateLocalNotes().catch(() => { /* try again next visit */ });
const cached = readCache();
if (cached && cached.games) { setData(cached); render(); }
refresh();

checkPush();
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
}
