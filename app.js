'use strict';

// ---------- Стан ----------
const $ = (id) => document.getElementById(id);
const LS_SETTINGS = 'quiz-settings-v1';
const LS_STATS = 'quiz-stats-v1';

let catalog = null;
let player = null;
let playerReady = false;
let readyWaiters = [];

const game = {
  settings: null,
  playlist: null,
  pool: [],
  questions: [],
  idx: 0,
  answered: false,
  monitor: null,
  playToken: 0,
};

// ---------- Утиліти ----------
const shuffle = (arr) => {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};
const label = (it) => (it.part ? `${it.work}: ${it.part}` : it.work);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (sec) => {
  sec = Math.floor(sec);
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s).padStart(2, '0');
};
const ytLink = (videoId, t) => `https://www.youtube.com/watch?v=${videoId}&t=${Math.floor(t)}s`;
const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const save = (k, v) => localStorage.setItem(k, JSON.stringify(v));

// ---------- YouTube ----------
window.onYouTubeIframeAPIReady = () => {
  player = new YT.Player('player', {
    width: 200, height: 200,
    playerVars: { controls: 0, disablekb: 1, playsinline: 1, rel: 0, fs: 0, iv_load_policy: 3, modestbranding: 1 },
    events: {
      onReady: () => { playerReady = true; readyWaiters.forEach((f) => f()); readyWaiters = []; },
      onError: (e) => onPlayerError(e.data),
    },
  });
};
const whenReady = () => new Promise((res) => (playerReady ? res() : readyWaiters.push(res)));

function stopMonitor() {
  if (game.monitor) clearInterval(game.monitor);
  game.monitor = null;
}

function stopAudio() {
  game.playToken++;
  stopMonitor();
  if (playerReady) { try { player.pauseVideo(); } catch { /* ignore */ } }
}

function randomStart(src, n) {
  const len = src.end - src.start;
  if (len >= n + 30) return src.start + 15 + Math.random() * (len - n - 30);
  return src.start + Math.random() * Math.max(0, len - n);
}

async function playFragment(q) {
  const n = game.settings.seconds;
  const token = ++game.playToken;
  stopMonitor();
  setStatus('Завантаження…', 0);
  await whenReady();
  if (token !== game.playToken) return;
  player.setVolume(100);
  player.loadVideoById({ videoId: q.source.videoId, startSeconds: q.start });

  let acc = 0, last = null, waited = 0, fading = false;
  game.monitor = setInterval(() => {
    if (token !== game.playToken) return stopMonitor();
    const state = player.getPlayerState();
    const t = player.getCurrentTime();
    const inRange = t >= q.start - 1 && t <= q.start + n + 60;
    if (state === YT.PlayerState.PLAYING && inRange) {
      if (last !== null) {
        const d = t - last;
        if (d > 0 && d < 1.5) acc += d;
      }
      last = t;
      waited = 0;
      setStatus(fading ? 'Фрагмент завершено' : '♪ Звучить…', Math.min(1, acc / n));
    } else {
      last = null;
      waited += 0.1;
      if (state === YT.PlayerState.PLAYING && !inRange) setStatus('Зачекайте (реклама або буферизація)…', acc / n);
      if (waited > 20 && acc === 0) { stopMonitor(); onPlayerError('timeout'); return; }
    }
    if (acc >= n && !fading) {
      fading = true;
      let v = 100;
      const fade = setInterval(() => {
        if (token !== game.playToken) { clearInterval(fade); return; }
        v -= 20;
        player.setVolume(Math.max(v, 0));
        if (v <= 0) {
          clearInterval(fade);
          player.pauseVideo();
          player.setVolume(100);
          stopMonitor();
          setStatus('Фрагмент завершено', 1);
        }
      }, 100);
    }
  }, 100);
}

function setStatus(text, frac) {
  $('status').textContent = text;
  $('meter-fill').style.width = Math.round(frac * 100) + '%';
}

function onPlayerError(code) {
  const q = game.questions[game.idx];
  if (!q || game.answered) return;
  console.warn('Відео недоступне:', q.source.videoId, code);
  // інше джерело того ж твору
  const others = q.item.sources.filter((s) => s !== q.source && !s.broken);
  q.source.broken = true;
  if (others.length) {
    q.source = others[0];
    q.start = randomStart(q.source, game.settings.seconds);
    playFragment(q);
    return;
  }
  // замінити питання іншим твором
  const used = new Set(game.questions.map((x) => x.item.id));
  const spare = shuffle(game.pool).find((it) => !used.has(it.id) && it.sources.some((s) => !s.broken));
  if (spare) {
    game.questions[game.idx] = makeQuestion(spare);
    renderQuestion();
  } else {
    setStatus('Не вдалося відтворити запис. Оберіть відповідь навмання або натисніть «завершити».', 0);
  }
}

// ---------- Налаштування ----------
function defaults() {
  return { playlist: catalog.playlists[0].id, composers: null, seconds: 15, count: '10', options: 4, difficulty: 'normal', mode: 'train' };
}

function readSettings() {
  const composers = [...document.querySelectorAll('#composers input')].filter((c) => c.checked).map((c) => c.value);
  return {
    playlist: $('playlist').value,
    composers,
    seconds: Number($('seconds').value),
    count: $('count').value,
    options: Number($('options').value),
    difficulty: $('difficulty').value,
    mode: $('mode').value,
  };
}

function currentPlaylist() {
  return catalog.playlists.find((p) => p.id === $('playlist').value) || catalog.playlists[0];
}

function renderComposers(selected) {
  const pl = currentPlaylist();
  const names = [...new Set(pl.items.map((i) => i.composer))];
  const counts = Object.fromEntries(names.map((n) => [n, pl.items.filter((i) => i.composer === n).length]));
  $('composers').innerHTML = names.map((n) => {
    const on = !selected || selected.includes(n);
    return `<label class="chip ${on ? 'on' : ''}"><input type="checkbox" value="${esc(n)}" ${on ? 'checked' : ''}> ${esc(n)} <small>${counts[n]}</small></label>`;
  }).join('');
  updatePoolInfo();
}

function updatePoolInfo() {
  document.querySelectorAll('#composers .chip').forEach((ch) => ch.classList.toggle('on', ch.querySelector('input').checked));
  const s = readSettings();
  const n = currentPlaylist().items.filter((i) => s.composers.includes(i.composer)).length;
  $('pool-info').textContent = n ? `У вікторині: ${n} творів і частин.` : 'Оберіть хоча б одного композитора.';
  $('start').disabled = n < 2;
  $('mode-hint').textContent = s.mode === 'exam'
    ? 'Іспит: фрагмент звучить один раз, правильні відповіді — лише в кінці.'
    : 'Тренування: можна переслухати фрагмент, після кожної відповіді видно, що це було.';
  save(LS_SETTINGS, s);
}

function applySettings(s) {
  $('playlist').value = s.playlist;
  if (!$('playlist').value) $('playlist').value = catalog.playlists[0].id;
  $('seconds').value = s.seconds;
  $('seconds-val').textContent = s.seconds;
  $('count').value = s.count;
  $('options').value = s.options;
  $('difficulty').value = s.difficulty;
  $('mode').value = s.mode;
  renderComposers(s.composers && s.composers.length ? s.composers : null);
}

function renderHardest() {
  const stats = load(LS_STATS, {});
  const all = catalog.playlists.flatMap((p) => p.items);
  const rows = all
    .filter((it) => stats[it.id] && stats[it.id].seen >= 2)
    .map((it) => ({ it, r: stats[it.id].ok / stats[it.id].seen, s: stats[it.id] }))
    .filter((x) => x.r < 1)
    .sort((a, b) => a.r - b.r || b.s.seen - a.s.seen)
    .slice(0, 5);
  $('hardest').hidden = rows.length === 0;
  $('hardest-list').innerHTML = rows.map((x) => `<li>${esc(label(x.it))} <small class="hint">— ${esc(x.it.composer)}, впізнано ${x.s.ok} з ${x.s.seen}</small></li>`).join('');
}

// ---------- Гра ----------
function makeQuestion(item) {
  const sources = item.sources.filter((s) => !s.broken);
  const source = sources[Math.floor(Math.random() * sources.length)] || item.sources[0];
  const q = { item, source, start: randomStart(source, game.settings.seconds), chosen: null };
  q.options = buildOptions(item);
  return q;
}

function buildOptions(item) {
  const k = game.settings.options;
  const seen = new Set([label(item)]);
  const pick = [];
  const take = (list) => {
    for (const it of list) {
      if (pick.length >= k - 1) break;
      const l = label(it);
      if (!seen.has(l)) { seen.add(l); pick.push(it); }
    }
  };
  const others = game.pool.filter((it) => it.id !== item.id);
  if (game.settings.difficulty === 'hard') take(shuffle(others.filter((it) => it.composer === item.composer)));
  take(shuffle(others));
  take(shuffle(game.playlist.items.filter((it) => it.id !== item.id)));
  return shuffle([item, ...pick]);
}

function startGame(itemsOverride) {
  game.settings = readSettings();
  game.playlist = currentPlaylist();
  game.pool = game.playlist.items.filter((i) => game.settings.composers.includes(i.composer));
  let order;
  if (itemsOverride) {
    order = shuffle(itemsOverride);
  } else {
    const n = game.settings.count === 'all' ? game.pool.length : Number(game.settings.count);
    order = [];
    while (order.length < n) {
      let batch = shuffle(game.pool);
      if (order.length && batch[0].id === order[order.length - 1].id) batch.push(batch.shift());
      order.push(...batch);
    }
    order = order.slice(0, n);
  }
  game.questions = order.map(makeQuestion);
  game.idx = 0;
  show('question');
  renderQuestion();
}

function renderQuestion() {
  const q = game.questions[game.idx];
  const total = game.questions.length;
  const exam = game.settings.mode === 'exam';
  game.answered = false;
  $('progress').textContent = `Питання ${game.idx + 1} з ${total}`;
  const ok = game.questions.filter((x) => x.chosen && x.chosen.id === x.item.id).length;
  $('score').textContent = exam ? 'Режим іспиту' : `Правильно: ${ok}`;
  $('bar-fill').style.width = Math.round((game.idx / total) * 100) + '%';
  $('listen-actions').hidden = exam;
  $('feedback').hidden = true;
  $('next').hidden = true;
  $('answers').innerHTML = q.options.map((it, i) =>
    `<button class="answer" data-i="${i}"><b>${i + 1}.</b> ${esc(label(it))}<small>${esc(it.composer)}</small></button>`).join('');
  playFragment(q);
}

function answer(i) {
  if (game.answered) return;
  const q = game.questions[game.idx];
  const exam = game.settings.mode === 'exam';
  game.answered = true;
  q.chosen = q.options[i];
  const right = q.chosen.id === q.item.id;

  const stats = load(LS_STATS, {});
  const st = stats[q.item.id] || { seen: 0, ok: 0 };
  st.seen++; if (right) st.ok++;
  stats[q.item.id] = st;
  save(LS_STATS, stats);

  const buttons = [...document.querySelectorAll('#answers .answer')];
  buttons.forEach((b) => (b.disabled = true));
  if (exam) {
    stopAudio();
    buttons[i].classList.add('chosen');
    buttons[i].disabled = false;
  } else {
    buttons.forEach((b, j) => {
      if (q.options[j].id === q.item.id) { b.classList.add('correct'); b.disabled = false; }
      else if (j === i) { b.classList.add('wrong'); b.disabled = false; }
    });
    const fb = $('feedback');
    fb.hidden = false;
    fb.className = 'feedback ' + (right ? 'good' : 'bad');
    fb.innerHTML = `<b>${right ? 'Правильно!' : 'Ні.'}</b> Це ${esc(q.item.composer)} — ${esc(label(q.item))}.<br>` +
      `<small>Запис: «${esc(q.source.ytTitle)}», фрагмент з ${fmt(q.start)}. ` +
      `<a href="${ytLink(q.source.videoId, q.start)}" target="_blank" rel="noopener">Слухати на YouTube з цього місця</a></small>`;
    const ok = game.questions.filter((x) => x.chosen && x.chosen.id === x.item.id).length;
    $('score').textContent = `Правильно: ${ok}`;
  }
  $('next').hidden = false;
  $('next').textContent = game.idx + 1 < game.questions.length ? 'Далі →' : 'Результати';
  $('next').focus();
}

function next() {
  stopAudio();
  if (game.idx + 1 < game.questions.length) {
    game.idx++;
    renderQuestion();
  } else {
    finish();
  }
}

function finish() {
  stopAudio();
  const done = game.questions.filter((q) => q.chosen);
  const ok = done.filter((q) => q.chosen.id === q.item.id).length;
  const pct = done.length ? Math.round((ok / done.length) * 100) : 0;
  $('result-title').textContent = `${ok} з ${done.length} (${pct}%)`;
  $('result-sub').textContent = pct >= 90 ? 'Чудово!' : pct >= 70 ? 'Добре. Повторіть помилки.' : 'Варто ще потренуватися.';
  $('retry-wrong').disabled = ok === done.length;
  $('review').innerHTML = done.map((q, i) => {
    const right = q.chosen.id === q.item.id;
    return `<tr><td>${i + 1}</td><td>${esc(label(q.item))}<br><small class="hint">${esc(q.item.composer)}</small></td>` +
      `<td class="${right ? 'ok' : 'no'}">${right ? '✓' : '✗ ' + esc(label(q.chosen))}</td>` +
      `<td><a href="${ytLink(q.source.videoId, q.start)}" target="_blank" rel="noopener">${fmt(q.start)}</a></td></tr>`;
  }).join('');
  game.lastWrong = done.filter((q) => q.chosen.id !== q.item.id).map((q) => q.item);
  show('results');
}

function show(name) {
  ['setup', 'question', 'results'].forEach((s) => ($('screen-' + s).hidden = s !== name));
  if (name === 'setup') renderHardest();
  window.scrollTo(0, 0);
}

// ---------- Події ----------
function bind() {
  $('playlist').addEventListener('change', () => renderComposers(null));
  $('composers').addEventListener('change', updatePoolInfo);
  $('comp-all').onclick = () => { document.querySelectorAll('#composers input').forEach((c) => (c.checked = true)); updatePoolInfo(); };
  $('comp-none').onclick = () => { document.querySelectorAll('#composers input').forEach((c) => (c.checked = false)); updatePoolInfo(); };
  $('seconds').addEventListener('input', () => { $('seconds-val').textContent = $('seconds').value; updatePoolInfo(); });
  ['count', 'options', 'difficulty', 'mode'].forEach((id) => $(id).addEventListener('change', updatePoolInfo));
  $('start').onclick = () => startGame();
  $('answers').addEventListener('click', (e) => {
    const b = e.target.closest('.answer');
    if (b) answer(Number(b.dataset.i));
  });
  $('replay').onclick = () => playFragment(game.questions[game.idx]);
  $('another').onclick = () => {
    const q = game.questions[game.idx];
    q.start = randomStart(q.source, game.settings.seconds);
    playFragment(q);
  };
  $('next').onclick = next;
  $('quit').onclick = finish;
  $('again').onclick = () => startGame();
  $('retry-wrong').onclick = () => startGame(game.lastWrong);
  $('to-setup').onclick = () => show('setup');
  $('reset-stats').onclick = () => { localStorage.removeItem(LS_STATS); renderHardest(); };
  document.addEventListener('keydown', (e) => {
    if ($('screen-question').hidden) return;
    const n = Number(e.key);
    if (n >= 1 && n <= game.questions[game.idx].options.length) answer(n - 1);
    if (e.key === 'Enter' && !$('next').hidden) next();
  });
}

async function init() {
  catalog = await fetch('catalog.json').then((r) => r.json());
  $('playlist').innerHTML = catalog.playlists.map((p) => `<option value="${esc(p.id)}">${esc(p.title)}</option>`).join('');
  bind();
  applySettings({ ...defaults(), ...load(LS_SETTINGS, {}) });
  renderHardest();
}

init().catch((e) => {
  document.querySelector('main').insertAdjacentHTML('beforeend', `<p class="hint">Не вдалося завантажити каталог: ${esc(e.message)}</p>`);
});
