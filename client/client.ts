import * as G from '../shared/game.ts';
import type { ClientMsg, ServerMsg, StateMsg } from '../shared/protocol.ts';
import type { Board3D } from './board3d.ts';
import { throwDice2D, clearDice2D } from './dice.ts';
import { playIntro } from './intro.ts';
import * as Sound from './sound.ts';
import { startIcons } from './icons.ts';
import { startFancySelects } from './select.ts';

const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s)!;
const $in = (s: string) => $<HTMLInputElement>(s);
const $btn = (s: string) => $<HTMLButtonElement>(s);
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string) => {
  const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e;
};
const store = {
  get<T>(k: string, d: T): T { try { return JSON.parse(localStorage.getItem(k) ?? 'null') ?? d; } catch { return d; } },
  set(k: string, v: unknown) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* 저장 불가 환경(시크릿 등)은 무시 */ } },
};
import { COLORS, WEAPON_ICON, ROOM_TINTS, cardEl, factCard, floorTex, TEX_CELLS, loadTexManifest, asset } from './art.ts';
import { drawMapPreview, mapSummary, onTexReady } from './preview.ts';

let token = store.get<string | null>('wd_token', null);
if (!token) { token = Array.from(crypto.getRandomValues(new Uint8Array(12)), b => b.toString(16).padStart(2, '0')).join(''); store.set('wd_token', token); }
const TOKEN = token;
/** 피드백 받는 곳(구글 폼 등). 비어 있으면 링크를 숨김 */
export const FEEDBACK_URL = 'https://naver.me/xzHBWAvk';
for (const a of document.querySelectorAll<HTMLAnchorElement>('a.feedback')) { a.hidden = !FEEDBACK_URL; a.href = FEEDBACK_URL; }

let S: StateMsg | null = null, ws: WebSocket | null = null, deadline = 0, total = G.TURN_MS, everConnected = false;
const ss = { get: (k: string) => { try { return sessionStorage.getItem(k); } catch { return null; } }, set: (k: string, v: string | null) => { try { v == null ? sessionStorage.removeItem(k) : sessionStorage.setItem(k, v); } catch { /* 저장 불가 */ } } };
// 주소창에는 참여 코드를 남기지 않음(화면 공유·스크린숏·방문 기록에 노출 방지). 초대 링크로 왔으면 읽고 바로 지움
let code = new URLSearchParams(location.search).get('room') ?? ss.get('wd_room');
if (location.search) history.replaceState(null, '', location.pathname);
const setRoom = (c: string | null) => { code = c; ss.set('wd_room', c); };
// 초대 링크(?room=)로 열었고 닉네임이 저장돼 있으면 바로 입장 → 응답 전까지 대기실 스켈레톤
let linkJoining = !!code && !!store.get('wd_name', '').trim(), codeJoining = false;

// ---------- 연결 ----------
function connect() {
  const sock = (ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host));
  sock.onopen = () => {
    everConnected = true; for (const id of ['#create', '#join', '#practice']) { $btn(id).disabled = false; $(id).classList.remove('sk'); } $('#wake').hidden = true;
    if (code && $in('#name').value) { rejoining = !!S; join(code); } // 방에 있던 중 다시 붙는 경우
  };
  sock.onmessage = e => {
    const m = JSON.parse(e.data) as ServerMsg;
    stopLoading(); linkJoining = false; const wasCode = codeJoining; codeJoining = false;
    if (m.t === 'kicked') { S = null; setRoom(null); render(); return toast('방장이 이 방에서 내보냈어요'); }
    if (m.t === 'error') {
      // 방이 사라짐(서버 재시작·정리): 게임 화면이 멈춘 채 남지 않게 첫 화면으로
      if (m.gone && S) { const why = rejoining ? '서버가 다시 시작되어 진행 중이던 판이 사라졌어요. 새 방을 만들어 주세요' : m.msg; rejoining = false; S = null; setRoom(null); render(); return toast(why); }
      rejoining = false;
      if (!S) { setRoom(null); render(); }
      return wasCode ? codeErr(m.msg) : toast(m.msg);
    }
    S = m; setRoom(m.code); creating = false; rejoining = false;
    deadline = m.left == null ? 0 : Date.now() + m.left;
    total = m.game?.phase === 'refute' ? G.REFUTE_MS : G.TURN_MS;
    render();
  };
  sock.onclose = () => {
    if (ws !== sock) return; // 이미 새 연결로 바꿈
    if (!everConnected) $('#wake').hidden = false;
    netBar(!!S);
    clearTimeout(retryT); retryT = setTimeout(connect, fastRetry ? 0 : 1500); fastRetry = false;
  };
  sock.addEventListener('open', () => netBar(false));
  sock.addEventListener('message', () => { clearTimeout(probeT); netBar(false); });
}
let rejoining = false, retryT: ReturnType<typeof setTimeout> | undefined, probeT: ReturnType<typeof setTimeout> | undefined, fastRetry = false;
const netBar = (on: boolean) => { $('#netbar').hidden = !on; };
/** 아이폰은 사파리를 내렸다 오면 연결이 조용히 끊겨 있곤 함 → 돌아오는 순간 확인. 방에 있으면 재입장 요청을 보내 2.5초 안에 답이 없으면 새로 연결 */
function checkConn() {
  if (document.hidden) return;
  if (!ws || ws.readyState >= 2) { clearTimeout(retryT); netBar(!!S); connect(); return; }
  if (ws.readyState !== 1 || !S || !code) return;
  join(code);
  clearTimeout(probeT);
  probeT = setTimeout(() => { netBar(true); fastRetry = true; const old = ws; ws = null; old?.close(); connect(); }, 2500);
}
document.addEventListener('visibilitychange', checkConn);
addEventListener('pageshow', e => { if ((e as PageTransitionEvent).persisted) checkConn(); });
addEventListener('online', checkConn);
const send = (m: ClientMsg) => { if (ws?.readyState === 1) ws.send(JSON.stringify(m)); else { toast('서버와 연결이 끊겼어요 — 다시 연결하는 중'); checkConn(); } };
const act = (a: G.Action) => send({ t: 'act', action: a });
const myName = () => { const n = $in('#name').value.trim(); store.set('wd_name', n); return n; };
// 닉네임 없이 방 만들기·입장을 누르면 칸 아래 인라인 오류 + 흔들림, 입력하면 사라짐
const nameErr = (on: boolean) => {
  const i = $in('#name'); $('#name_err').hidden = !on; i.setAttribute('aria-invalid', String(on));
  i.classList.remove('invalid'); if (on) { void i.offsetWidth; i.classList.add('invalid'); i.focus(); }
};
$in('#name').addEventListener('input', () => { if ($in('#name').value.trim()) nameErr(false); });
// 참여 코드: 5자리가 아니거나 서버가 거절(없는 방·시작된 방 등)하면 드로어를 열고 칸 아래 인라인 오류
const setCodeDrawer = (open: boolean, focus = false) => {
  const dr = $('#codeDrawer'), btn = $('#toggleCodeBtn'), arr = $('#codeBtnArr'), sub = $('#codeBtnSub');
  dr.classList.toggle('open', open);
  btn.setAttribute('aria-expanded', String(open));
  arr.textContent = open ? '↓' : '→';
  sub.textContent = open ? '아래에 5자리 코드를 입력하세요' : '초대받은 5자리 방 코드 입력';
  if (open && focus) setTimeout(() => $in('#code').focus(), 80);
};
$('#toggleCodeBtn').onclick = () => {
  const open = !$('#codeDrawer').classList.contains('open');
  setCodeDrawer(open, open);
};
const codeErr = (msg: string) => {
  if (msg) setCodeDrawer(true);
  const i = $in('#code'), e = $('#code_err'); e.textContent = msg; e.hidden = !msg; i.setAttribute('aria-invalid', String(!!msg));
  i.classList.remove('invalid'); if (msg) { void i.offsetWidth; i.classList.add('invalid'); i.focus(); }
};
$in('#code').addEventListener('input', () => codeErr(''));
const theme = () => $<HTMLSelectElement>('#theme').value as G.ThemeKey;
function join(c: string) { send({ t: 'join', code: c, name: myName(), token: TOKEN }); }

let toastT: ReturnType<typeof setTimeout> | undefined;
function toast(msg: string) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), 2200); }

// ---------- 로비 ----------
for (const sel of [$<HTMLSelectElement>('#theme'), $<HTMLSelectElement>('#theme2')])
  for (const k of G.OPEN_THEMES) sel.append(new Option(G.THEMES[k].name, k));
$in('#name').value = store.get('wd_name', '');
if (code) { $in('#code').value = code; setCodeDrawer(true); }
// ---------- 로딩 버튼: 누르면 돌아가는 표시 + 다시 못 누름, 서버 응답(방 정보·오류)이 오면 풀림 ----------
let loadingBtn: HTMLButtonElement | null = null, loadingT: ReturnType<typeof setTimeout> | undefined;
function startLoading(b: HTMLButtonElement) {
  loadingBtn = b; b.classList.add('loading'); b.disabled = true;
  clearTimeout(loadingT); loadingT = setTimeout(() => { stopLoading(); toast('응답이 늦어요 — 다시 시도해 주세요'); }, 15000);
}
function stopLoading() { clearTimeout(loadingT); if (loadingBtn) { loadingBtn.classList.remove('loading'); loadingBtn.disabled = false; loadingBtn = null; } }

// ---------- 방 만들기 화면 ----------
let creating = false;
// 최대 인원: 한 칸에 셀렉트·텍스트 필드·스테퍼를 합침
//  한 번 누르면 목록(셀렉트처럼) · 빠르게 두 번 또는 꾹 누르면 직접 입력 · ▲▼ 또는 화살표 키로 한 명씩
const maxTxt = $in('#c_max_txt'), maxList = $('#c_max_list');
let maxPlayers = 6;
function setMax(n: number) {
  maxPlayers = Math.min(G.MAX_PLAYERS, Math.max(3, Math.round(n) || maxPlayers));
  queueMicrotask(refreshCreatePreview);
  maxTxt.value = String(maxPlayers);
  for (const b of document.querySelectorAll<HTMLButtonElement>('#c_max .spin button')) b.setAttribute('aria-disabled', String(maxPlayers + +b.dataset.d! < 3 || maxPlayers + +b.dataset.d! > G.MAX_PLAYERS));
  for (const li of maxList.children) li.setAttribute('aria-selected', String((li as HTMLElement).dataset.v === String(maxPlayers)));
}
for (let n = 3; n <= G.MAX_PLAYERS; n++) {
  const li = el('li', '', `${n}명`); li.dataset.v = String(n); li.setAttribute('role', 'option');
  li.onclick = () => { showMaxError(''); setMax(n); listOpen(false); };
  maxList.append(li);
}
const listOpen = (on: boolean) => { maxList.hidden = !on; maxTxt.setAttribute('aria-expanded', String(on)); };
// 직접 입력 검사: 숫자가 아니거나 3~8명을 벗어나면 칸 아래 인라인 오류
const maxError = (v: string) => !v ? '' : !/^\d+$/.test(v) ? '숫자만 입력해 주세요.'
  : +v < 3 || +v > G.MAX_PLAYERS ? `3~${G.MAX_PLAYERS}명 사이로 입력해 주세요.` : '';
// 오류가 새로 뜨거나 바뀔 때마다 흔들림(입력 중 같은 오류가 이어지면 다시 흔들지 않음, force면 무조건)
const showMaxError = (msg: string, force = false) => {
  const e = $('#c_max_err'), c = $('#c_max'), changed = e.hidden || e.textContent !== msg;
  e.textContent = msg; e.hidden = !msg;
  c.classList.toggle('invalid', !!msg); maxTxt.setAttribute('aria-invalid', String(!!msg));
  c.classList.remove('shake'); if (msg && (changed || force)) { void c.offsetWidth; c.classList.add('shake'); }
};
maxTxt.addEventListener('input', () => showMaxError(maxError(maxTxt.value.trim())));
// ▲▼·화살표 키: 범위 끝에서 더 누르면 인라인 오류(2.5초 뒤 사라짐)
let stepErrT: ReturnType<typeof setTimeout> | undefined;
const stepMax = (d: number) => {
  const n = maxPlayers + d;
  clearTimeout(stepErrT);
  if (n < 3 || n > G.MAX_PLAYERS) {
    showMaxError(n < 3 ? '최소 3명부터 가능해요.' : `최대 ${G.MAX_PLAYERS}명까지 가능해요.`, true);
    stepErrT = setTimeout(() => { if (maxTxt.readOnly) showMaxError(''); }, 2500);
    return;
  }
  showMaxError(''); setMax(n);
};
const editMode = (on: boolean) => {
  if (!on && maxError(maxTxt.value.trim())) maxTxt.value = String(maxPlayers); // 잘못된 값으로 나가면 이전 값으로
  maxTxt.readOnly = !on; $('#c_max').classList.toggle('editing', on);
  if (on) { listOpen(false); maxTxt.focus(); maxTxt.select(); } else { showMaxError(''); setMax(parseInt(maxTxt.value, 10)); }
};
setMax(6);
let tapT: ReturnType<typeof setTimeout> | undefined, lastTap = 0;
// 꾹 누르기(0.5초) → 직접 입력. 누르는 동안 손가락이 움직이면 취소
let holdT: ReturnType<typeof setTimeout> | undefined, held = false, holdAt: [number, number] = [0, 0];
maxTxt.addEventListener('pointerdown', e => {
  if (!maxTxt.readOnly) return;
  held = false; holdAt = [e.clientX, e.clientY]; clearTimeout(holdT);
  holdT = setTimeout(() => { held = true; clearTimeout(tapT); lastTap = 0; editMode(true); }, 500);
});
maxTxt.addEventListener('pointermove', e => { if (Math.hypot(e.clientX - holdAt[0], e.clientY - holdAt[1]) > 8) clearTimeout(holdT); });
for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) maxTxt.addEventListener(ev, () => clearTimeout(holdT));
maxTxt.addEventListener('contextmenu', e => { if (maxTxt.readOnly || held) e.preventDefault(); }); // 길게 누를 때 메뉴 막기
maxTxt.addEventListener('click', () => {
  if (held) { held = false; return; }  // 꾹 누르기 뒤에 따라오는 click은 무시
  if (!maxTxt.readOnly) return; // 입력 중엔 커서 이동만
  const now = Date.now();
  if (now - lastTap < 320) { clearTimeout(tapT); lastTap = 0; editMode(true); return; } // 두 번 → 직접 입력
  lastTap = now;
  tapT = setTimeout(() => listOpen(maxList.hidden === true), 320);                                  // 한 번 → 목록 열고 닫기
});
maxTxt.addEventListener('blur', () => { if (!maxTxt.readOnly) editMode(false); });
maxTxt.addEventListener('keydown', e => {
  if (e.key === 'Enter') { e.preventDefault(); if (!maxTxt.readOnly) { const er = maxError(maxTxt.value.trim()); if (!er) editMode(false); else showMaxError(er, true); } else listOpen(maxList.hidden === true); }
  else if (e.key === 'Escape') { listOpen(false); if (!maxTxt.readOnly) { maxTxt.value = String(maxPlayers); editMode(false); } }
  else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); stepMax(e.key === 'ArrowUp' ? 1 : -1); }
});
for (const b of document.querySelectorAll<HTMLButtonElement>('#c_max .spin button')) b.onclick = () => { stepMax(+b.dataset.d!); listOpen(false); };
addEventListener('pointerdown', e => { if (!(e.target as HTMLElement).closest('#c_max')) listOpen(false); });

const THEME_STORY: Record<G.ThemeKey, string> = {
  mansion: '폭풍우가 몰아치는 외딴 저택. 9개의 밀실과 대각선 비밀 통로 2쌍, 보너스칸 10곳에서 얻는 능력 카드로 사건 봉투 속 진실을 밝혀내세요.',
  atlantis: '깊은 바닷속 가라앉은 신전. 산호 회랑과 수중 통로가 교차하는 미스터리 무대입니다.',
  station: '외부와 단절된 궤도 연구 기지. 해치와 에어록 사이에서 범인을 추적합니다.',
};
function syncStageTog() {
  const st = $('#c_stage'), btn = $('#c_stage_tog');
  const isStruct = st.classList.contains('struct');
  btn.textContent = isStruct ? '🖼️ 맵 그림 보기' : '🗺️ 방 배치 보기';
  btn.setAttribute('aria-pressed', String(isStruct));
}
function setCreateStep(step: 1 | 2) {
  const box = $('#createbox');
  box.dataset.cstep = String(step);
  $('#c_step_badge').textContent = `${step} / 2 단계`;
  for (const b of box.querySelectorAll<HTMLElement>('.cwiz-steps [data-cstep]')) {
    const on = b.dataset.cstep === String(step);
    b.classList.toggle('on', on);
    b.setAttribute('aria-selected', String(on));
  }
  const t = theme();
  $('#c_picked_name').textContent = `${G.THEMES[t].icon} ${G.THEMES[t].name}`;
  if (step === 1) requestAnimationFrame(refreshCreatePreview);
}
function refreshCreatePreview() {
  const t = theme();
  document.body.dataset.gtheme = t;
  drawMapPreview($<HTMLCanvasElement>('#c_prev'), t, maxPlayers);
  setThumb($('#c_stage'), t);
  for (const b of document.querySelectorAll<HTMLElement>('#c_themes .tcard')) { const on = b.dataset.k === t; b.classList.toggle('on', on); b.setAttribute('aria-checked', String(on)); }
  $('#c_info').replaceChildren(...mapSummary(t, maxPlayers));
  $('#c_brief_title').textContent = `${G.THEMES[t].name} · 맵 개요`;
  $('#c_brief_desc').textContent = THEME_STORY[t];
  $('#c_picked_name').textContent = `${G.THEMES[t].icon} ${G.THEMES[t].name}`;
  syncStageTog();
}
$('#theme').addEventListener('change', refreshCreatePreview);
/** 맵 썸네일: thumb 그림(없으면 첫 방 그림). 둘 다 없으면 바로 구조 */
function setThumb(st: HTMLElement, t: G.ThemeKey) {
  const u = asset(t, 'thumb') ?? asset(t, 'r0'), img = st.querySelector('img')!;
  st.classList.toggle('nothumb', !u); if (u && !img.src.endsWith(u)) img.src = u;
  st.querySelector('figcaption b')!.textContent = `${G.THEMES[t].icon} ${G.THEMES[t].name}`;
}
// 맵 미리보기(방 만들기·대기실): 길게 누르면 썸네일 ↔ 구조(2D 판)로 확대 전환. 키보드는 Enter·Space
for (const st of [$('#c_stage'), $('#w_stage')]) {
  let t: ReturnType<typeof setTimeout> | undefined, x0 = 0, y0 = 0;
  const flip = () => {
    const on = st.classList.toggle('struct');
    st.setAttribute('aria-pressed', String(on));
    st.setAttribute('aria-label', on ? '방 배치 — 길게 누르면 그림' : '맵 썸네일 — 길게 누르면 맵 구조');
    if (st.id === 'c_stage') syncStageTog();
  };
  const cancel = () => { clearTimeout(t); st.classList.remove('pressing'); };
  st.addEventListener('pointerdown', e => { x0 = e.clientX; y0 = e.clientY; st.classList.add('pressing'); t = setTimeout(() => { cancel(); navigator.vibrate?.(20); flip(); }, 450); });
  for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) st.addEventListener(ev, cancel);
  st.addEventListener('pointermove', e => { if (Math.hypot(e.clientX - x0, e.clientY - y0) > 10) cancel(); });
  st.addEventListener('contextmenu', e => e.preventDefault());
  st.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); flip(); } });
}
$('#c_stage_tog').onclick = () => {
  const st = $('#c_stage'), on = st.classList.toggle('struct');
  st.setAttribute('aria-pressed', String(on));
  syncStageTog();
};
for (const b of document.querySelectorAll<HTMLElement>('.cwiz-steps [data-cstep]')) {
  b.onclick = () => setCreateStep(+b.dataset.cstep! as 1 | 2);
}
$('#c_next').onclick = () => setCreateStep(2);
$('#c_prevstep').onclick = () => setCreateStep(1);
$('#c_edit_map').onclick = () => setCreateStep(1);
// 맵 카드(넓은 화면): 셀렉트와 같은 값을 쓴다
const THEME_DESC: Record<G.ThemeKey, string> = { mansion: '촛불 아래 고딕 미스터리', atlantis: '가라앉은 신전의 비밀', station: '고립된 궤도 연구 기지' };
for (const [k, t] of Object.entries(G.THEMES) as [G.ThemeKey, G.Theme][]) {
  const b = el('button', 'tcard'); b.type = 'button'; b.dataset.k = k; b.setAttribute('role', 'radio');
  b.append(el('i', '', t.icon), el('b', '', t.name), el('small', '', THEME_DESC[k]));
  if (!G.OPEN_THEMES.includes(k)) { b.disabled = true; b.querySelector('small')!.textContent = '준비 중'; }
  b.onclick = () => { $<HTMLSelectElement>('#theme').value = k; refreshCreatePreview(); };
  $('#c_themes').append(b);
}
// 창 크기가 바뀌면 미리보기 다시 그림
new ResizeObserver(() => { if (!$('#createbox').hidden) refreshCreatePreview(); }).observe($('#c_prev'));
new ResizeObserver(() => { const c = $('#w_prev'); if (!$('#wait').hidden) { c.dataset.k = ''; if (S) renderWait(S); } }).observe($('#w_prev'));
const roomOpts = () => ({ roles: true, bluff: $in('#c_bluff').checked, tempo: $<HTMLSelectElement>('#c_tempo').value as G.Tempo, mode: $<HTMLSelectElement>('#c_mode').value as G.Mode });
/** 플레이어 말의 이름: 클래식 = 맡은 용의자, 오리지널 = 고른 탐정 */
const pieceName = (o: { mode?: G.Mode } | undefined, theme: G.ThemeKey, v: number) => (G.isOriginal(o) ? G.DETECTIVES[theme][v].name : G.THEMES[theme].s[v]);
const pieceLetter = (o: { mode?: G.Mode } | undefined, theme: G.ThemeKey, v: number) => pieceName(o, theme, v).split(' ').pop()![0];
// 방 제목: 방 만들기 창을 열 때마다 다음 추리물 제목이 기본값으로 보이고, 비워 두면 그 제목으로 방을 만든다. 누르면 빈 칸에서 바로 입력.
const TITLES = ['자정의 마지막 손님', '사라진 유언장', '잠긴 서재의 비밀', '폭풍우 치는 밤', '누가 불을 껐는가', '거짓말쟁이의 만찬',
  '열세 번째 초대장', '멈춰 버린 괘종시계', '깨진 찻잔의 증언', '안개 속 발자국', '독이 든 와인 한 잔', '마지막 기차의 승객'];
let titleIdx = Math.floor(Math.random() * TITLES.length);
const titleIn = $in('#c_title');
const autoTitle = () => TITLES[titleIdx % TITLES.length];
$('#c_reroll').onclick = () => {
  titleIdx++; titleIn.value = ''; titleIn.placeholder = autoTitle();
  const btn = $('#c_reroll');
  btn.classList.remove('rolling'); void btn.offsetWidth; btn.classList.add('rolling');
};
titleIn.addEventListener('focus', () => { titleIn.placeholder = ''; });
titleIn.addEventListener('blur', () => { if (!titleIn.value) titleIn.placeholder = autoTitle(); });
/** iOS Safari 등에서 input 포커스를 둔 채 화면이 숨겨지면 키보드/액세서리 바(^ v ✓)가 남는 현상 방지 */
function dismissKeyboard() {
  const a = document.activeElement as HTMLElement | null;
  if (a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) a.blur();
}
$in('#name').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); $in('#name').blur(); } });
$('#create').onclick = () => {
  if (!myName()) return nameErr(true);
  dismissKeyboard();
  titleIdx++; titleIn.value = ''; titleIn.placeholder = autoTitle();
  creating = true; $('#c_stage').classList.remove('struct'); setCreateStep(1); render(); refreshCreatePreview();
};
$('#c_cancel').onclick = () => { dismissKeyboard(); creating = false; render(); };
$('#c_make').onclick = () => {
  if (maxError(maxTxt.value.trim())) return maxTxt.focus();
  dismissKeyboard();
  startLoading($btn('#c_make'));
  const msg = { t: 'create', theme: theme(), name: myName(), token: TOKEN, opts: roomOpts(), title: titleIn.value.trim() || autoTitle(), maxPlayers } as const;
  setTimeout(() => send(msg), 600); // 로딩 표시가 보이도록 최소 0.6초(응답이 빠르면 깜빡이고 끝나 버림)
};
$('#practice').onclick = () => {
  if (!myName()) $in('#name').value = '탐정';
  dismissKeyboard();
  startLoading($btn('#practice'));
  send({ t: 'create', theme: theme(), name: myName(), token: TOKEN, opts: roomOpts(), title: '연습 사건', maxPlayers: 3 });
  send({ t: 'start' }); // 남는 2자리는 봇이 자동으로
};
$('#join').onclick = () => {
  const c = $in('#code').value.trim().toUpperCase();
  if (!myName()) return nameErr(true);
  if (c.length !== 5) return codeErr(c ? '참여 코드는 5자리예요.' : '참여 코드를 입력해 주세요.');
  dismissKeyboard();
  codeJoining = true; startLoading($btn('#join'));
  join(c);
};
$('#code').onkeydown = e => { if (e.key === 'Enter') $('#join').click(); };
// 참여 코드 가리기(방송·화면 공유용): 처음엔 가린 상태, 이 기기에서만 바꾼 대로 다음 방에도 유지. 가려도 코드 복사는 그대로
let codeHidden = store.get('wd_hidecode', true);
const paintHide = () => { const b = $('#hidecode'); b.textContent = codeHidden ? '보이기' : '가리기'; b.setAttribute('aria-pressed', String(codeHidden)); };
const toggleHide = () => { codeHidden = !codeHidden; store.set('wd_hidecode', codeHidden); paintHide(); render(); };
$('#hidecode').onclick = toggleHide;
$('#hcodebtn').onclick = toggleHide;
paintHide();
// 복사가 막힌 환경이면 화면에 대신 띄우되, 코드를 가린 중(방송)에는 띄우지 않음. 예전 초대 링크(?room=)로 들어오는 길은 그대로
// https가 아닌 주소(로컬망·Tailscale 테스트)에선 clipboard API가 없어서 숨긴 입력칸 + execCommand로 한 번 더 시도
const legacyCopy = (text: string) => {
  const t = document.createElement('textarea'); t.value = text; t.readOnly = true;
  Object.assign(t.style, { position: 'fixed', top: '0', left: '0', opacity: '0', pointerEvents: 'none' });
  document.body.append(t); t.select(); t.setSelectionRange(0, text.length);
  try { return document.execCommand('copy'); } catch { return false; } finally { t.remove(); }
};
const copyText = async (text: string, done: string) => {
  try { await navigator.clipboard.writeText(text); return toast(done); } catch { /* 아래 예전 방식으로 */ }
  if (legacyCopy(text)) return toast(done);
  toast(codeHidden ? '복사할 수 없는 환경이에요. 코드를 잠깐 보이게 한 뒤 직접 알려 주세요' : text);
};
// 참여 코드 복사(가린 채로 채팅·DM에 붙여 넣기용) — 대기실·게임 중 헤더(PC) 둘 다
for (const id of ['#copycode', '#hcopy']) $(id).onclick = () => { if (S) copyText(S.code, '참여 코드를 복사했어요'); };
$('#theme2').onchange = e => send({ t: 'theme', theme: (e.target as HTMLSelectElement).value as G.ThemeKey });
$('#optbluff').onchange = e => send({ t: 'opt', bluff: (e.target as HTMLInputElement).checked });
$('#opttempo').onchange = e => send({ t: 'opt', tempo: (e.target as HTMLSelectElement).value as G.Tempo });
$('#optmode').onchange = e => send({ t: 'opt', mode: (e.target as HTMLSelectElement).value as G.Mode });
$('#start').onclick = () => send({ t: 'start' });
for (const b of document.querySelectorAll<HTMLButtonElement>('#wmax button')) b.onclick = () => { if (S) send({ t: 'maxp', n: S.maxPlayers + +b.dataset.d! }); };
$('#readybtn').onclick = () => { const me = S?.seats[S.you]; send({ t: 'ready', on: !me?.ready }); };
$('#leave').onclick = () => {
  if (S?.game && S.game.phase !== 'over' && !S.game.players[S.game.me]?.out && !confirm('지금 나가면 탈락하고, 가진 카드는 모두에게 공개돼요. 나갈까요?')) return;
  send({ t: 'leave' });
  S = null; setRoom(null); ws?.close(); render();
};

// ---------- 대기실: 방 설정·맵 드로어(폰·세로 화면) ----------
const drawer = (open: boolean) => { $('#wdrawer').classList.toggle('open', open); $('#wdrawer_bg').hidden = !open; };
$('#wdrawer_open').onclick = () => drawer(true);
$('#wdrawer_close').onclick = $('#wdrawer_bg').onclick = () => drawer(false);
document.addEventListener('keydown', e => { if (e.key === 'Escape' && $('#wdrawer').classList.contains('open')) drawer(false); });
{ // 손잡이를 아래로 끌면 닫힘
  let y0 = -1; const h = $('#wdrawer .dhead');
  h.onpointerdown = e => { y0 = e.clientY; };
  h.onpointerup = e => { if (y0 >= 0 && e.clientY - y0 > 50) drawer(false); y0 = -1; };
}
// ---------- 대기실: 방장이 참가자를 길게 누르면(PC는 오른쪽 클릭도) 내보내기·방장 넘기기 ----------
{
  const menu = $<HTMLDialogElement>('#seatmenu'); let target: { i: number; name: string; bot: boolean } | null = null;
  const open = (li: HTMLElement) => {
    const i = +li.dataset.i!, x = S?.seats[i]; if (!x || !S?.host) return;
    target = { i, name: x.name, bot: x.bot };
    $('#seatmenu_name').textContent = x.name;
    menu.querySelector<HTMLButtonElement>('[data-a=host]')!.hidden = x.bot;
    menu.showModal();
  };
  let t: ReturnType<typeof setTimeout> | undefined, x0 = 0, y0 = 0;
  const ul = $('#seats');
  ul.addEventListener('pointerdown', e => {
    const li = (e.target as HTMLElement).closest<HTMLElement>('li.manage'); if (!li) return;
    x0 = e.clientX; y0 = e.clientY; li.classList.add('pressing');
    t = setTimeout(() => { li.classList.remove('pressing'); navigator.vibrate?.(30); open(li); }, 550);
  });
  const cancel = () => { clearTimeout(t); ul.querySelector('.pressing')?.classList.remove('pressing'); };
  ul.addEventListener('pointerup', cancel); ul.addEventListener('pointerleave', cancel); ul.addEventListener('pointercancel', cancel);
  ul.addEventListener('pointermove', e => { if (Math.hypot(e.clientX - x0, e.clientY - y0) > 10) cancel(); }); // 스크롤이면 취소
  ul.addEventListener('contextmenu', e => { const li = (e.target as HTMLElement).closest<HTMLElement>('li.manage'); if (li) { e.preventDefault(); cancel(); open(li); } });
  menu.onclick = e => {
    const a = (e.target as HTMLElement).closest<HTMLButtonElement>('button')?.dataset.a;
    if (e.target === menu) return menu.close(); // 바깥 누르면 닫기
    if (a === undefined) return;
    menu.close(); if (!a || !target) return;
    if (a === 'kick' && !target.bot && !confirm(`${target.name} 님을 내보낼까요? 이 방에는 다시 들어올 수 없어요.`)) return;
    if (a === 'host' && !confirm(`${target.name} 님에게 방장을 넘길까요?`)) return;
    send({ t: a as 'kick' | 'host', i: target.i, name: target.name });
  };
}

// ---------- 렌더 ----------
type Screen = 'lobby' | 'skel' | 'createbox' | 'wait' | 'pickstage' | 'game';
let curScreen: Screen | null = null;
function show(id: Screen) {
  if (curScreen !== id) dismissKeyboard();
  for (const s of ['lobby', 'skel', 'createbox', 'wait', 'pickstage', 'game']) $('#' + s).hidden = s !== id;
  if (curScreen !== id) { const n = $('#' + id); n.classList.remove('enter'); void n.offsetWidth; n.classList.add('enter'); curScreen = id; }
  $('#turnbox').hidden = id !== 'game';
  $('#leave').hidden = id === 'lobby' || id === 'createbox' || id === 'skel';
  if (id === 'game') { syncTierDom(); requestAnimationFrame(syncM3Base); }
  if (id !== 'wait') { $('#wdrawer').classList.remove('open'); $('#wdrawer_bg').hidden = true; $<HTMLDialogElement>('#seatmenu').close(); }
}

function render() {
  const g = S?.game;
  document.body.dataset.gtheme = g?.theme ?? S?.theme ?? theme();
  $('#htitle').textContent = S ? S.title : '';
  const hb = $btn('#hcodebtn'); hb.hidden = $('#hcopy').hidden = !S; // 헤더 코드: 누르면 가리기/보이기(대기실 버튼과 같은 설정)
  if (S) { hb.textContent = codeHidden ? '•'.repeat(S.code.length) : S.code; hb.setAttribute('aria-pressed', String(codeHidden)); hb.setAttribute('aria-label', codeHidden ? '참여 코드 보이기' : '참여 코드 가리기'); }
  if (!S) return show(creating ? 'createbox' : linkJoining ? 'skel' : 'lobby');
  if (S.stage === 'pick') { show('pickstage'); return renderPick(S); }
  if (!g) { show('wait'); return renderWait(S); }
  show('game');
  maybeIntro(g);
  watchRoll(g);
  renderMemo(g); renderView(g); renderPanel(g); renderDialogs(g); autoSuggest(g); revealCards(g);
  notifyMe(g); autoFocus(g);
}

// 내가 할 차례가 새로 오면 알림. 첫 화면(입장 직후)에는 울리지 않고, 다른 화면을 보다 돌아왔을 때 이미 내 차례면 울림
let alertKey: string | null = null;
function notifyMe(g: G.View) {
  const me = g.players[g.me];
  const kind = g.phase === 'over' || me.out && g.phase !== 'refute' ? null
    : g.phase === 'refute' && g.sug?.refuter === g.me ? 'refute'
    : g.turn === g.me && g.phase === 'roll' ? 'turn' : null;
  const key = kind ? `${kind}:${g.seed}:${g.turnNo}:${g.sug?.p ?? ''}` : '';
  document.title = kind === 'refute' ? `🃏 ${isOrig(g) ? '반증' : '반박'}할 차례 · 후더닛` : kind === 'turn' || (g.turn === g.me && g.phase !== 'over' && g.phase !== 'refute') ? '▶ 내 차례 · 후더닛' : '후더닛';
  if (introOn) return; // 시작 연출이 끝나고 다시 그릴 때 울림
  const first = alertKey === null; if (key === alertKey) return; alertKey = key;
  if (!kind || first) return;
  Sound.chime(kind);
  navigator.vibrate?.(kind === 'refute' ? [60, 80, 60] : 80);
  const h = $('header'); h.classList.remove('ping', 'ping-ref'); void h.offsetWidth; h.classList.add(kind === 'refute' ? 'ping-ref' : 'ping');
  toast(kind === 'refute' ? (isOrig(g) ? '🃏 반증할 차례예요 — 확인한 사실 하나를 보여 주세요' : '🃏 반박할 차례예요 — 보여 줄 카드를 고르세요') : '▶ 내 차례예요');
}

// 나에게 새로 보인 카드(반박·능력)를 화면 가운데에 잠깐 크게 보여 준다. 입장·재접속 때 이미 지난 것은 생략.
let revealSeen = new Set<string>(), revealSeed: number | null = null, revealT: ReturnType<typeof setTimeout> | undefined;
function revealCards(g: G.View) {
  const fresh: { title: string; card: G.Card }[] = [];
  for (const e of g.log) {
    let title = '', card: G.Card | undefined;
    if (e.t === 'shown' && e.to === g.me) { card = e.card; title = `🃏 ${nm(g, e.p)}의 ${isOrig(g) ? '반증' : '카드'}`; }
    else if (e.t === 'intel' && e.to === g.me) {
      card = e.card;
      title = e.kind === 'tap' ? `🎧 도청: ${nm(g, e.a!)} → ${nm(g, e.b!)}`
        : e.kind === 'archive' ? `🗂️ 기록 열람: ${nm(g, e.a!)} → ${nm(g, e.b!)}`
        : e.kind === 'interrogate' ? `🕵️ 심문: ${nm(g, e.from ?? -1)}의 카드`
        : e.from == null ? '🔦 수색: 아무도 없음 → 봉투 속 카드!' : `🔦 수색: ${nm(g, e.from)}의 카드`;
    }
    if (!card) continue;
    const key = `${e.t}:${card}:${title}`;
    if (!revealSeen.has(key)) { revealSeen.add(key); fresh.push({ title, card }); }
  }
  if (revealSeed !== g.seed) { revealSeed = g.seed; return; } // 첫 화면: 지난 것은 기록만 (Set은 카드+제목 키라 판이 바뀌어도 안전)
  const last = fresh.at(-1); if (!last) return;
  const box = $('#reveal'); box.innerHTML = '';
  box.append(el('p', 'rt', last.title), cardEl(g.theme, last.card, 'big'));
  box.hidden = false; box.classList.remove('show'); void box.offsetWidth; box.classList.add('show');
  clearTimeout(revealT); revealT = setTimeout(() => (box.hidden = true), 3000);
}

// 게임 시작 연출: 서버가 연출 시간(intro)을 주는 동안 한 번만. 재접속·새로고침 땐 생략.
let introDone = new Set<number>();
let introOn = false, introClose: (() => void) | null = null;
function maybeIntro(g: G.View) {
  if (introOn && S?.introSkipped) { introClose?.(); return; } // 방장이 건너뜀 → 모두 함께
  if (introDone.has(g.seed) || !S || S.intro < 1500 || S.introSkipped) { introDone.add(g.seed); return; }
  introDone.add(g.seed); introOn = true;
  introClose = playIntro(g, () => { introOn = false; introClose = null; if (S?.game) render(); }, !!S.host, () => send({ t: 'skipIntro' }));
}

// 내 차례에 방에 막 들어가면 추리 창을 한 번 자동으로 열어 준다(취소 가능)
let suggestedKey = '';
function autoSuggest(g: G.View) {
  const me = g.players[g.me], key = `${g.seed}:${g.turnNo}`;
  if (g.turn !== g.me || g.phase !== 'act' || !me.canSuggest || !G.inRoom(me.pos) || me.pos === G.centerPos(g.map)) return;
  if (suggestedKey === key || dlg.open) return;
  suggestedKey = key; openPick('suggest');
}

// ---------- 주사위 ----------
// 새 굴림(로그의 roll 항목)이 오면 판 위로 떨어뜨리고, 멈출 때까지 이동 칸 표시를 미룬다.
// 입장·재접속 직후 이미 지난 굴림은 다시 연출하지 않는다.
let seenRoll: string | null = null, seenSeed: number | null = null, diceBusy = false, myPower: number | null = null;
function watchRoll(g: G.View) {
  let last: Extract<G.LogEntry, { t: 'roll' }> | undefined;
  for (const e of g.log) if (e.t === 'roll') last = e;
  const key = last ? `${g.seed}:${last.k}` : null;
  if (seenSeed !== g.seed) { seenSeed = g.seed; seenRoll = key; return; }
  if (!last || key === seenRoll) return;
  seenRoll = key;
  const power = last.p === g.me && myPower != null ? myPower : 0.5;
  myPower = null; diceBusy = true;
  const run = view === '3d' ? (b3 ? b3.throwDice(last.d, power) : Promise.resolve()) : throwDice2D($('#board'), last.d, power);
  Promise.race([run, new Promise<void>(r => setTimeout(r, 5000))]) // 연출이 어떤 이유로든 안 끝나도 5초 뒤엔 이동할 수 있게
    .finally(() => { diceBusy = false; if (S?.game) { renderView(S.game); renderPanel(S.game); autoFocus(S.game); } });
}
const myMoves = (g: G.View) => (diceBusy ? new Set<G.Pos>() : G.moves(g, g.me));

// 폰: 위 판은 보기·확대만(이동은 아래 방향키·✓ 이동), 카드 부채 = 화면 전체에 공개 카드 + 내 카드, 추리 노트 = 판까지 덮게 크게
const mxOn = () => matchMedia('(max-aspect-ratio:23/20) and (max-width:639px)').matches;

// ---------- 2D / 3D 보기 ----------
let view = store.get<'2d' | '3d'>('wd_view', '2d'), b3: Board3D | null = null, b3loading: Promise<Board3D | null> | null = null;
function renderView(g: G.View) {
  const is3 = view === '3d';
  $('#b2vp').hidden = is3; $('#board3d').hidden = !is3;
  const mm = $('#maxmove'), moving = g.turn === g.me && g.phase === 'move' && g.roll != null && !diceBusy;
  mm.hidden = !moving; if (moving) mm.textContent = `🎲 최대 ${g.roll}칸 이동`;
  for (const b of document.querySelectorAll<HTMLElement>('#viewtog [data-v]')) b.classList.toggle('on', b.dataset.v === view);
  const orow = $('#openrow'); orow.hidden = !g.open.length; $('#ocstrip').hidden = !g.open.length;
  if (g.open.length && orow.dataset.seed !== `${g.seed}:${g.open.length}`) { // 나간 사람 카드가 더해지면 다시 그림
    orow.dataset.seed = `${g.seed}:${g.open.length}`; const cards = orow.querySelector('.cards')!; cards.innerHTML = '';
    for (const c of g.open) cards.append(factCard(g.theme, g.opts, c, 'small', true));
    $('#ocstrip').replaceChildren(el('b', '', '🔓 공개'), ...g.open.map(c => el('span', `k-${c[0]}`, cn(g, c)))); // 폰: 조작 화면 맨 위 이름 띠
  }
  if (!is3) { b3?.stop(); return renderBoard(g); }
  void clearDice2D();
  if (!b3) $('#board3d').classList.add('sk3d');
  b3loading ??= import('./board3d.ts')
    .then(m => (b3 = m.createBoard3D($('#board3d'), COLORS, p => act({ t: 'move', to: p }), showTip, tapCell)))
    .catch(e => { console.error(e); toast('3D를 불러오지 못했어요 — 2D로 보여 드려요'); view = '2d'; b3loading = null; render(); return null; });
  b3loading.then(b => { $('#board3d').classList.remove('sk3d'); const cur = S?.game; if (!b || view !== '3d' || !cur) return; b.update(cur, myMoves(cur)); b.start(); });
}
for (const b of document.querySelectorAll<HTMLElement>('#viewtog [data-v]'))
  b.onclick = () => { view = b.dataset.v === '3d' ? '3d' : '2d'; store.set('wd_view', view); if (S?.game) { renderView(S.game); renderMv(S.game); } };
$('#reset3d').onclick = () => (view === '3d' ? b3?.resetView() : pz.reset());

// ---------- 2D 보드 자유 시점: 레터박스 없는 전체 캔버스 · PC/모바일 통합 60fps 부드러운 확대·이동 ----------
let tokDragOn = false; // 내 말을 끄는 중이면 한 손가락 끌기는 보드 이동이 아님
const pz = (() => {
  const vp = $('#b2vp'), bd = $('#board'), pts = new Map<number, [number, number]>();
  const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  let cs = 1, ctx = 0, cty = 0; // 현재 렌더 상태
  let ts = 1, ttx = 0, tty = 0; // 목표 상태 (지수 감쇠 보간)
  let dampRate = 14, manual = false;
  let lastW = 0, lastH = 0, lastBw = 0, lastBh = 0;
  let dragged = false, start: { s: number; tx: number; ty: number; d: number; mx: number; my: number; x: number; y: number } | null = null;
  let rect = vp.getBoundingClientRect(), raf = 0, lastT = 0;
  let velX = 0, velY = 0, lastPanX = 0, lastPanY = 0, lastPanT = 0;

  const boardSize = () => {
    const w = rect.width || vp.clientWidth, h = rect.height || vp.clientHeight;
    const bw = bd.offsetWidth || Math.min(w, h), bh = bd.offsetHeight || bw;
    return { w, h, bw, bh };
  };
  const clampPose = (s: number, tx: number, ty: number) => {
    const { w, h, bw, bh } = boardSize();
    if (!w || !h) return { s: 1, tx: 0, ty: 0 };
    const ns = Math.min(3.5, Math.max(1, s));
    const sw = bw * ns, sh = bh * ns;
    return {
      s: ns,
      tx: sw <= w ? (w - sw) / 2 : Math.min(0, Math.max(w - sw, tx)),
      ty: sh <= h ? (h - sh) / 2 : Math.min(0, Math.max(h - sh, ty)),
    };
  };
  const commitTransform = (settled = false) => {
    const isOne = Math.abs(cs - 1) < 0.002;
    if (settled) {
      // 정지 시 2D transform만 유지해 모바일(Chrome/Safari)이 즉각 현재 확대 배율로 선명하게 재래스터화
      bd.style.transform = isOne
        ? `translate(${Math.round(ctx)}px,${Math.round(cty)}px)`
        : `translate(${ctx.toFixed(1)}px,${cty.toFixed(1)}px) scale(${cs.toFixed(4)})`;
    } else {
      bd.style.transform = isOne
        ? `translate(${ctx}px,${cty}px)`
        : `translate(${ctx}px,${cty}px) scale(${cs})`;
    }
    vp.classList.toggle('zoomed', ts > 1.01 || cs > 1.01);
  };
  const tick = (now: number) => {
    raf = 0;
    const dt = lastT ? Math.min(0.05, Math.max(0.001, (now - lastT) / 1000)) : 1 / 60;
    lastT = now;
    const k = reduceMotion() ? 1 : 1 - Math.exp(-dt * dampRate);
    cs += (ts - cs) * k;
    ctx += (ttx - ctx) * k;
    cty += (tty - cty) * k;
    // 꼬리 감쇠를 0.25초 안팎에서 깔끔히 마무리해 확대 직후 1~2초 흐림 대기 현상 제거
    const done = Math.abs(ts - cs) < 0.004 && Math.abs(ttx - ctx) < 0.45 && Math.abs(tty - cty) < 0.45;
    if (done) {
      cs = ts; ctx = ttx; cty = tty;
      commitTransform(true);
      lastT = 0;
      return;
    }
    commitTransform(false);
    raf = requestAnimationFrame(tick);
  };
  const schedule = (rate: number) => {
    dampRate = rate;
    // will-change: transform을 걸면 모바일 GPU가 1배 비트맵으로 동결해 확대 시 흐려지므로 의도적으로 사용하지 않음
    if (!raf) { lastT = performance.now(); raf = requestAnimationFrame(tick); }
  };
  const setTarget = (ns: number, ntx: number, nty: number, rate = 16, instant = false) => {
    const p = clampPose(ns, ntx, nty);
    ts = p.s; ttx = p.tx; tty = p.ty;
    if (instant || reduceMotion()) {
      cs = ts; ctx = ttx; cty = tty;
      if (raf) { cancelAnimationFrame(raf); raf = 0; lastT = 0; }
      commitTransform(true);
      return;
    }
    schedule(rate);
  };
  const zoomTargetAt = (ns: number, cx: number, cy: number, rate = 16) => {
    const x = cx - rect.left, y = cy - rect.top;
    const clampedS = Math.min(3.5, Math.max(1, ns));
    const ntx = x - (x - ttx) * clampedS / ts;
    const nty = y - (y - tty) * clampedS / ts;
    setTarget(clampedS, ntx, nty, rate);
  };
  const snap = () => {
    const a = [...pts.values()], m = a.length === 2 ? [(a[0][0] + a[1][0]) / 2, (a[0][1] + a[1][1]) / 2] : a[0];
    // 진행 중인 애니메이션에서 자연스럽게 이어받기
    ts = cs; ttx = ctx; tty = cty;
    start = { s: cs, tx: ctx, ty: cty, d: a.length === 2 ? Math.hypot(a[0][0] - a[1][0], a[0][1] - a[1][1]) : 0, mx: m[0], my: m[1], x: a[0][0], y: a[0][1] };
    velX = velY = 0; lastPanX = a[0][0]; lastPanY = a[0][1]; lastPanT = performance.now();
  };
  vp.addEventListener('pointerdown', e => {
    if (e.pointerType === 'mouse' && e.button) return;
    if (!pts.size) rect = vp.getBoundingClientRect();
    pts.set(e.pointerId, [e.clientX, e.clientY]); dragged = false; snap();
  });
  vp.addEventListener('pointermove', e => {
    if (!pts.has(e.pointerId) || !start) return;
    pts.set(e.pointerId, [e.clientX, e.clientY]);
    const a = [...pts.values()];
    if (a.length === 2 && start.d) {
      const mx = (a[0][0] + a[1][0]) / 2, my = (a[0][1] + a[1][1]) / 2;
      const ns = Math.min(3.5, Math.max(1, start.s * Math.hypot(a[0][0] - a[1][0], a[0][1] - a[1][1]) / start.d));
      const x = mx - rect.left, y = my - rect.top;
      const baseTx = start.tx + mx - start.mx, baseTy = start.ty + my - start.my;
      const ntx = x - (x - baseTx) * ns / start.s;
      const nty = y - (y - baseTy) * ns / start.s;
      manual = true;
      setTarget(ns, ntx, nty, 32); // 모바일 핀치: 즉각 추종 + 지터 제거 + 빠른 선명화
      dragged = true;
    } else if (a.length === 1 && ts > 1.01 && !tokDragOn) {
      const dx = e.clientX - start.x, dy = e.clientY - start.y;
      if (dragged || Math.hypot(dx, dy) > 8) {
        dragged = true;
        manual = true;
        const now = performance.now(), dt = Math.max(4, now - lastPanT);
        velX = velX * 0.45 + ((e.clientX - lastPanX) / dt) * 0.55;
        velY = velY * 0.45 + ((e.clientY - lastPanY) / dt) * 0.55;
        lastPanX = e.clientX; lastPanY = e.clientY; lastPanT = now;
        setTarget(ts, start.tx + dx, start.ty + dy, 34);
      }
    }
  });
  const up = (e: PointerEvent) => {
    const wasSingle = pts.size === 1 && dragged && ts > 1.01;
    pts.delete(e.pointerId);
    if (pts.size) snap();
    else {
      start = null;
      if (wasSingle && performance.now() - lastPanT < 60 && Math.hypot(velX, velY) > 0.14) {
        // 팬 직후 짧은 관성 감속 글라이드
        setTarget(ts, ttx + velX * 120, tty + velY * 120, 12);
      }
    }
  };
  for (const ev of ['pointerup', 'pointercancel'] as const) vp.addEventListener(ev, up);
  vp.addEventListener('click', e => { if (dragged) { e.stopPropagation(); e.preventDefault(); dragged = false; } }, true);
  vp.addEventListener('wheel', e => {
    e.preventDefault();
    rect = vp.getBoundingClientRect();
    manual = true;
    const factor = Math.exp(-e.deltaY * 0.0014);
    zoomTargetAt(ts * factor, e.clientX, e.clientY, 16);
  }, { passive: false });
  new ResizeObserver(() => {
    rect = vp.getBoundingClientRect();
    const { w, h, bw, bh } = boardSize();
    if (!w || !h) return;
    // 하단 바 높이 변경 등으로 뷰포트가 살짝 바뀌어도 사용자가 보고 있던 보드 중심 지점을 그대로 유지
    if (lastW > 0 && lastH > 0 && lastBw > 0 && lastBh > 0 && ts > 1.01) {
      const cxNorm = (lastW / 2 - ttx) / (lastBw * ts);
      const cyNorm = (lastH / 2 - tty) / (lastBh * ts);
      const ntx = w / 2 - cxNorm * bw * ts;
      const nty = h / 2 - cyNorm * bh * ts;
      lastW = w; lastH = h; lastBw = bw; lastBh = bh;
      setTarget(ts, ntx, nty, 16, true);
      return;
    }
    lastW = w; lastH = h; lastBw = bw; lastBh = bh;
    setTarget(ts, ttx, tty, 16, true);
  }).observe(vp);
  vp.addEventListener('dblclick', e => {
    if (!mxOn()) return;
    rect = vp.getBoundingClientRect();
    manual = true;
    if (ts > 1.05) setTarget(1, 0, 0, 12);
    else zoomTargetAt(2.15, e.clientX, e.clientY, 12);
  });
  return {
    isManual() { return manual; },
    reset() { manual = false; rect = vp.getBoundingClientRect(); setTarget(1, 0, 0, 12); },
    /** 판 기준 좌표(확대 전 px) 상자가 전체 캔버스(레터박스 없음)에 꽉 차게 부드럽게 확대 */
    focusBox(x0: number, y0: number, x1: number, y1: number, maxS = 2.6) {
      rect = vp.getBoundingClientRect();
      const { w, h, bw } = boardSize(); if (!w || !h) return;
      const pad = bw * 0.06;
      const ns = Math.min(maxS, w / (x1 - x0 + pad * 2), h / (y1 - y0 + pad * 2));
      if (ns < 1.15) return setTarget(1, 0, 0, 11.5);
      setTarget(ns, w / 2 - (x0 + x1) / 2 * ns, h / 2 - (y0 + y1) / 2 * ns, 11.5);
    },
    home() { rect = vp.getBoundingClientRect(); setTarget(1, 0, 0, 11.5); },
  };
})();

// ---------- 이동 때 자동 확대: 사용자가 직접 줌/이동한 시점은 존중하고, 기본 시점일 때만 자동 확대 ----------
let focusKey = '';
function autoFocus(g: G.View) {
  renderMv(g);
  const me = g.players[g.me];
  const moving = g.turn === g.me && g.phase === 'move' && !diceBusy && me.pos != null;
  const lastRoll = g.log.findLast(e => e.t === 'roll'), key = moving ? `${g.seed}:${g.turnNo}:${lastRoll?.t === 'roll' ? lastRoll.k : 0}` : '';
  if (key === focusKey) return; const was = focusKey; focusKey = key;
  if (view === '3d') {
    if (b3?.isManual()) return;
    if (!moving) { if (was) b3?.focus(null); return; }
    b3?.focus([...myMoves(g), me.pos!]);
    return;
  }
  if (pz.isManual()) return;
  if (!moving) { if (was) pz.home(); return; }
  const cells = [...myMoves(g), me.pos!];
  boxOf(cells, b => pz.focusBox(b[0], b[1], b[2], b[3]));
}
/** 칸들(방 포함)의 판 기준 상자(확대와 무관한 offset 좌표) */
function boxOf(cells: G.Pos[], go: (b: [number, number, number, number]) => void) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of cells) {
    const e = $('#board').querySelector<HTMLElement>(`[data-p="${p}"]`); if (!e) continue;
    x0 = Math.min(x0, e.offsetLeft); y0 = Math.min(y0, e.offsetTop); x1 = Math.max(x1, e.offsetLeft + e.offsetWidth); y1 = Math.max(y1, e.offsetTop + e.offsetHeight);
  }
  if (x0 < x1) go([x0, y0, x1, y1]);
}
// 내 말 찾기: 참가자 줄의 내 이름을 누르면 내 말 쪽으로 다가가고 말이 반짝
function findMe() {
  const g = S?.game; if (!g) return; const me = g.players[g.me]; if (me.pos == null) return toast('탈락해서 판 위에 말이 없어요');
  const tok = $('#board').querySelector<HTMLElement>(`.tok[data-k="p${g.me}"]`);
  tok?.classList.remove('found'); void tok?.offsetWidth; tok?.classList.add('found');
  if (view === '3d') { b3?.focus([me.pos]); return; }
  const e = $('#board').querySelector<HTMLElement>(`[data-p="${me.pos}"]`); if (!e) return;
  const c = $('#board').querySelector<HTMLElement>('.cell')?.offsetWidth ?? 16, x = e.offsetLeft + e.offsetWidth / 2, y = e.offsetTop + e.offsetHeight / 2;
  const r = Math.max(c * 4, Math.max(e.offsetWidth, e.offsetHeight) / 2 + c); // 칸 하나 기준 4칸 반경, 방이면 방이 다 보이게
  pz.focusBox(x - r, y - r, x + r, y + r, 2.4);
}

function renderWait(s: StateMsg) {
  $('#wtitle').textContent = s.title;
  $('#bigcode').textContent = codeHidden ? '•'.repeat(s.code.length) : s.code;
  const chips = $('#wopts'); chips.innerHTML = '';
  for (const t of [`${G.THEMES[s.theme].icon} ${G.THEMES[s.theme].name}`, `최대 ${s.maxPlayers}명`, s.opts.bluff ? '🎭 블러핑 허용' : '🚫 블러핑 금지', ...(s.opts.tempo && s.opts.tempo !== 'normal' ? [`🤖 봇 ${G.TEMPOS[s.opts.tempo].name}`] : []), ...(G.isOriginal(s.opts) ? ['🕵️ 후던잇 오리지널'] : [])])
    chips.append(el('span', 'chip', t));
  const ul = $('#seats'); ul.innerHTML = '';
  s.seats.forEach((x, i) => {
    const li = el('li'); li.classList.toggle('me', i === s.you); li.classList.toggle('off', !x.online);
    const av = el('i', 'av', x.bot ? '🤖' : [...x.name][0] ?? '?'); av.style.setProperty('--c', COLORS[i % COLORS.length]);
    const who = el('span', 'who'); who.append(el('b', '', x.name + (i === s.you ? ' (나)' : '')),
      el('small', '', x.bot ? '봇 · 준비됨' : !x.online ? '연결 끊김 · 1분 안에 돌아오면 유지' : x.host ? '방장' : x.ready ? '준비 완료' : '준비 중…'));
    li.append(el('span', 'no', String(i + 1).padStart(2, '0')), av, who);
    li.append(el('span', 'st ' + (x.host ? 'host' : x.ready ? 'ok' : 'wait'), x.host ? '👑' : x.ready ? '✔' : '…'));
    if (s.host && i !== s.you) { li.classList.add('manage'); li.dataset.i = String(i); li.title = '길게 누르거나 오른쪽 클릭: 내보내기 · 방장 넘기기'; }
    ul.append(li);
  });
  for (let k = s.seats.length; k < s.maxPlayers; k++) { const li = el('li', 'empty'); li.append(el('span', 'no', String(k + 1).padStart(2, '0')), el('i', 'av', '+'), el('span', 'who', '빈 자리 · 시작하면 봇')); ul.append(li); }
  $('#seathint').hidden = !s.host || s.seats.length < 2;
  $('#wdrawer_open').textContent = s.host ? '⚙️ 방 설정 · 맵' : '🗺 방 정보 · 맵';
  $('#wcount').textContent = `참가 ${s.seats.length} / ${s.maxPlayers}명`;
  const pc = s.maxPlayers, pkey = `${s.theme}:${pc}`, wp = $<HTMLCanvasElement>('#w_prev');
  setThumb($('#w_stage'), s.theme);
  if (wp.dataset.k !== pkey) { wp.dataset.k = pkey; drawMapPreview(wp, s.theme, pc); $('#w_info').replaceChildren(...mapSummary(s.theme, pc)); }
  $('#hostctl').hidden = !s.host;
  $('#start').hidden = !s.host;
  $<HTMLSelectElement>('#theme2').value = s.theme;
  const ob = $in('#optbluff'); ob.checked = s.opts.bluff; ob.disabled = !s.host;
  const ot = $<HTMLSelectElement>('#opttempo'); ot.value = s.opts.tempo ?? 'normal'; ot.disabled = !s.host;
  const om = $<HTMLSelectElement>('#optmode'); om.value = s.opts.mode ?? 'classic'; om.disabled = !s.host;
  const me = s.seats[s.you], waiting = s.seats.filter(x => !x.ready);
  const rb = $btn('#readybtn'); rb.hidden = s.host;
  rb.textContent = me?.ready ? '✅ 준비 완료 (누르면 취소)' : '✋ 준비 완료';
  rb.classList.toggle('ghost', !!me?.ready);
  $btn('#start').disabled = waiting.length > 0;
  $('#wmax output').textContent = String(s.maxPlayers);
  const [minus, plus] = document.querySelectorAll<HTMLButtonElement>('#wmax button');
  minus.disabled = s.maxPlayers <= Math.max(3, s.seats.length); plus.disabled = s.maxPlayers >= G.MAX_PLAYERS;
  const bots = s.maxPlayers - s.seats.length;
  $('#waitmsg').textContent = waiting.length ? `준비를 기다리는 중: ${waiting.map(x => x.name).join(', ')}`
    : (s.host ? '모두 준비됐어요 — 게임을 시작하세요' : '모두 준비됐어요 — 방장이 시작하기를 기다리는 중…') + (bots > 0 ? ` (빈 ${bots}자리는 봇)` : '');
}

// ---------- 말 고르기(게임 시작 후 2분) ----------
let pickDeadline = 0;
function renderPick(s: StateMsg) {
  pickDeadline = Date.now() + s.pickLeft;
  const picks = $('#picks'), orig = G.isOriginal(s.opts); picks.innerHTML = '';
  $('#picktitle').textContent = orig ? '탐정 고르기' : '인물 고르기';
  $('#pickdesc').textContent = orig ? '본부에 소집된 탐정 중 당신은 누구? 용의자 8명은 모두 NPC이고, 탐정마다 담당 용의자 한 명이 배정돼 시작할 때 모두에게 공개돼요. 시간이 지나면 안 고른 사람은 무작위로 정해져요.'
    : `이번 판에 맡을 인물을 고르세요. 용의자 카드는 맡은 인물을 포함해 8명 중 ${G.pieceCount(s.opts, s.seats.length)}명이 무작위로 들어가요. 시간이 지나면 안 고른 사람은 무작위로 정해져요.`;
  (orig ? G.DETECTIVES[s.theme].map(d => d.name) : G.THEMES[s.theme].s).slice(0, G.PICKS).forEach((name, v) => {
    const owner = s.seats.findIndex(x => x.suspect === v), b = el('button', 'pick' + (owner === s.you ? ' mine' : owner >= 0 ? ' taken' : ''));
    b.style.setProperty('--c', COLORS[v]);
    const art = el('span', 'pk-art'), u = asset(s.theme, (orig ? 'd' : 's') + v); // 탐정 그림(d0~d7)이 없으면 머리글자 배지
    if (u) { const im = new Image(); im.src = u; im.alt = ''; art.append(im); } else art.append(el('i', orig ? 'det' : '', name.split(' ').pop()![0]));
    if (orig) b.title = G.DETECTIVES[s.theme][v].spec;
    b.append(art, el('span', 'pk-name', name), ...(orig ? [el('small', 'pk-spec', G.DETECTIVES[s.theme][v].spec)] : []), el('small', 'pk-own', owner < 0 ? '' : owner === s.you ? '내 말' : s.seats[owner].name));
    b.disabled = owner >= 0 && owner !== s.you;
    b.onclick = () => send({ t: 'pick', suspect: v });
    picks.append(b);
  });
  // 무작위: 검은 고딕 실루엣 아트워크(rnd.webp 있으면 우선 사용, 없으면 고대비 실루엣 SVG)
  const n = G.PICKS, mine = s.seats[s.you]?.suspect ?? null;
  const free = Array.from({ length: n }, (_, v) => v).filter(v => v !== mine && !s.seats.some(x => x.suspect === v));
  const rb = el('button', 'pick rnd'), ra = el('span', 'pk-art');
  rb.setAttribute('data-noicon', '');
  const rndArt = asset(s.theme, 'rnd');
  if (rndArt) {
    const im = new Image(); im.src = rndArt; im.alt = '무작위'; ra.append(im);
  } else {
    ra.innerHTML = `<svg class="rnd-sil" viewBox="0 0 180 225" aria-hidden="true">
      <defs>
        <radialGradient id="rndHalo" cx="50%" cy="38%" r="54%">
          <stop offset="0%" stop-color="var(--nn-accent-bright, #7ad8b2)" stop-opacity="0.34"/>
          <stop offset="55%" stop-color="var(--nn-accent, #58b891)" stop-opacity="0.10"/>
          <stop offset="100%" stop-color="#000000" stop-opacity="0"/>
        </radialGradient>
        <linearGradient id="rndBody" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#191f1e"/>
          <stop offset="55%" stop-color="#0c100f"/>
          <stop offset="100%" stop-color="#060808"/>
        </linearGradient>
      </defs>
      <rect width="180" height="225" fill="url(#rndHalo)"/>
      <path d="M90 42 C68 42 54 58 55 82 C56 97 64 111 72 117 L64 128 C38 138 22 162 16 225 L164 225 C158 162 142 138 116 128 L108 117 C116 111 124 97 125 82 C126 58 112 42 90 42 Z" fill="url(#rndBody)" stroke="var(--nn-accent-bright, #7ad8b2)" stroke-opacity="0.55" stroke-width="2"/>
      <path d="M62 130 L90 156 L118 130" fill="none" stroke="var(--nn-accent-bright, #7ad8b2)" stroke-opacity="0.45" stroke-width="2"/>
      <circle cx="90" cy="84" r="24" fill="rgba(10,14,13,0.72)" stroke="var(--nn-accent-bright, #7ad8b2)" stroke-opacity="0.65" stroke-width="1.6"/>
      <text x="90" y="95" text-anchor="middle" fill="var(--nn-accent-bright, #7ad8b2)" font-family="MaruBuri, Georgia, serif" font-size="32" font-weight="900">?</text>
    </svg>`;
  }
  rb.style.setProperty('--c', 'var(--nn-accent-bright)');
  rb.append(ra, el('span', 'pk-name', '무작위'), el('small', 'pk-spec', orig ? '남은 탐정 중 하나' : '남은 인물 중 하나'));
  rb.disabled = !free.length;
  rb.onclick = () => { rb.classList.add('rolling'); setTimeout(() => send({ t: 'pick', suspect: free[Math.floor(Math.random() * free.length)] }), 450); };
  picks.append(rb);
  const ul = $('#pickseats'); ul.innerHTML = '';
  s.seats.forEach((x, i) => {
    const li = el('li'); if (i === s.you) li.classList.add('me');
    const av = el('i', 'av', x.bot ? '🤖' : [...x.name][0] ?? '?'); av.style.setProperty('--c', x.suspect == null ? '#d6c39c' : COLORS[x.suspect]);
    li.append(av, el('b', '', x.name + (i === s.you ? ' (나)' : '')));
    li.append(el('span', 'tag' + (x.suspect != null ? ' ok' : ''), x.bot ? '시간이 지나면 무작위' : x.suspect == null ? '고르는 중…' : `✔ ${pieceName(s.opts, s.theme, x.suspect)}`));
    ul.append(li);
  });
}

let boardKey: string | null = null, lastPos2D: (G.Pos | null)[] = [], gen2D = 0, lastTurn2D = -1;
/** 걷는 중인 말: 다시 그려도(남의 차례로 넘어가도) 같은 애니메이션을 이어서 재생 */
const walks = new Map<string, { frames: Keyframe[]; dur: number; start: number }>();
const STEP_MS = 230;
/** 굴려서 걸은 이동인지(비밀 통로·지름길 같은 순간 이동은 날아가게): 경로 길이가 그 사람의 마지막 주사위 눈 이하 */
const walked = (g: G.View, j: number, len: number) => { const r = g.log.findLast(e => e.t === 'roll' && e.p === j); return !!r && r.t === 'roll' && len <= r.v; };
function renderBoard(g: G.View) {
  const b = $('#board'), m = g.map, T = G.THEMES[g.theme];
  if (boardKey !== g.seed + g.theme) {
    boardKey = g.seed + g.theme; b.innerHTML = ''; b.style.setProperty('--n', String(m.n));
    const hallTex = floorTex(g.theme, 'hall');
    b.classList.toggle('tex', !!hallTex); b.style.setProperty('--hallTex', hallTex ? `url(${hallTex})` : 'none');
    lastPos2D = g.players.map(p => p.pos);
    m.cells.forEach((c, i) => {
      if (c !== -1) return;
      const d = el('div', 'cell'); d.dataset.p = String(i); d.style.gridArea = `${Math.floor(i / m.n) + 1}/${(i % m.n) + 1}`;
      if (hallTex) d.style.setProperty('--tp', `${(i % m.n) % TEX_CELLS * 50}% ${Math.floor(i / m.n) % TEX_CELLS * 50}%`);
      if (m.doors.some(x => x.cell === i)) { d.classList.add('door'); d.title = '문'; }
      if (m.bonus.includes(i)) { d.classList.add('bonus'); d.title = '❗ 보너스칸 — 여기서 멈추면 능력 카드 1장'; }
      b.append(d);
    });
    // 벽 두께: 방 둘레에 벽을 그리고, 문 자리만 틈(문지방)을 낸다. 문 칸이 방의 어느 변 바깥에 붙었는지로 위치 계산
    const doorGaps = (room: number, q: G.Rect, d: HTMLElement) => {
      const w = q.x1 - q.x0 + 1, h = q.y1 - q.y0 + 1;
      for (const dr of m.doors) {
        if (dr.room !== room) continue;
        const x = dr.cell % m.n, y = Math.floor(dr.cell / m.n), s = el('i', 'dgap');
        if (y < q.y0 || y > q.y1) Object.assign(s.style, { left: `${(x - q.x0) * 100 / w}%`, width: `${100 / w}%`, [y < q.y0 ? 'top' : 'bottom']: '0', height: 'var(--wallw)' });
        else Object.assign(s.style, { top: `${(y - q.y0) * 100 / h}%`, height: `${100 / h}%`, [x < q.x0 ? 'left' : 'right']: '0', width: 'var(--wallw)' });
        d.append(s);
      }
    };
    m.rects.forEach((q, i) => {
      const d = el('div', 'room'); d.dataset.p = String(G.roomPos(i)); d.style.gridArea = `${q.y0 + 1}/${q.x0 + 1}/${q.y1 + 2}/${q.x1 + 2}`;
      const ft = floorTex(g.theme, i), w = q.x1 - q.x0 + 1, h = q.y1 - q.y0 + 1;
      d.style.background = ft ? `linear-gradient(#0003,#0003), url(${ft}) 0 0 / ${100 * TEX_CELLS / w}% ${100 * TEX_CELLS / h}% repeat`
        : `color-mix(in srgb, var(--room) 72%, ${ROOM_TINTS[i % ROOM_TINTS.length]})`;
      d.append(el('span', 'rname', T.r[i]));
      if (m.passages[i] !== undefined) { // 통로 짝을 글자로(A↔A, B↔B) — 오리지널은 판마다 다른 방끼리 이어져서
        const pairs = Object.keys(m.passages).map(Number).filter(a => a < m.passages[a]).sort((a, b) => a - b), tag = 'AB'[pairs.indexOf(Math.min(i, m.passages[i]))] ?? '';
        const p = el('span', 'pass', '🕳️' + tag); p.title = '비밀 통로 → ' + T.r[m.passages[i]]; d.append(p);
      }
      d.append(el('span', 'toks')); doorGaps(i, q, d); b.append(d);
    });
    const q = m.center, d = el('div', 'room center'); d.dataset.p = String(G.centerPos(m));
    d.style.gridArea = `${q.y0 + 1}/${q.x0 + 1}/${q.y1 + 2}/${q.x1 + 2}`;
    d.title = isOrig(g) ? '사건 파일실(수사본부) — 출발점, 결론 보고는 여기서만' : '사건 파일실 — 출발점, 최종 고발은 여기서만';
    const ct = floorTex(g.theme, 'center');
    if (ct) d.style.background = `linear-gradient(#0003,#0003), url(${ct}) 0 0 / ${100 * TEX_CELLS / (q.x1 - q.x0 + 1)}% ${100 * TEX_CELLS / (q.y1 - q.y0 + 1)}% repeat`;
    d.append(el('span', 'rname', '🗂️ 사건 파일'), el('span', 'env', '✉️'), el('span', 'toks')); doorGaps(m.roomCount, q, d); b.append(d);
  }
  const gen = ++gen2D; // 다시 그려지면 이전 이동 애니메이션 타이머는 무시
  const before = new Map<string, DOMRect>(); // 추리로 끌려오는 말·도구 연출용 이전 위치
  b.querySelectorAll<HTMLElement>('.tok[data-k]').forEach(t => before.set(t.dataset.k!, t.getBoundingClientRect()));
  b.querySelectorAll('.tok').forEach(t => t.remove());
  b.querySelectorAll('.can').forEach(t => t.classList.remove('can'));
  g.players.forEach((p, j) => {
    if (p.pos == null) return;
    const orig = G.isOriginal(g.opts), t = el('span', orig ? 'tok det' : 'tok', pieceLetter(g.opts, g.theme, p.suspect)); t.dataset.k = 'p' + j;
    if (orig) t.style.setProperty('--dc', COLORS[p.suspect]); else t.style.background = COLORS[p.suspect]; // 오리지널: 탐정 말은 어두운 바탕 + 색 테두리(용의자 NPC 말과 구분)
    t.title = orig ? `탐정 ${pieceName(g.opts, g.theme, p.suspect)} (${p.name}) · 담당: ${T.s[p.suspect]}` : `${p.name} — ${pieceName(g.opts, g.theme, p.suspect)}`;
    if (j === g.turn) t.classList.add('cur');
    if (j === g.me) t.classList.add('me');
    const place = (pos: G.Pos) => { const h = b.querySelector<HTMLElement>(`[data-p="${pos}"]`); if (h) (pos < 0 ? h.querySelector('.toks')! : h).append(t); };
    place(p.pos); void gen;
    const prev = lastPos2D[j], key = 'p' + j;
    // 자기 이동(복도로 가서 차례가 넘어간 경우 포함): 실제 경로를 따라 한 칸씩 통통 튀며
    if (prev != null && prev !== p.pos && (j === g.turn || j === lastTurn2D)) {
      const route = G.walkRoute(m, g.walk, j, prev, p.pos, G.occupied(g, j).wall);
      if (route.length > 1 && walked(g, j, route.length - 1)) {
        const br = b.getBoundingClientRect(), sc = br.width / (b.offsetWidth || br.width) || 1;
        const mid = (r: DOMRect): [number, number] => [(r.left + r.width / 2 - br.left) / sc, (r.top + r.height / 2 - br.top) / sc];
        const cell = (pos: G.Pos) => mid(b.querySelector<HTMLElement>(`[data-p="${pos}"]`)!.getBoundingClientRect());
        const end = mid(t.getBoundingClientRect()), old = before.get(key);
        const pts = [old ? mid(old) : cell(prev), ...route.slice(1, -1).map(cell), end].map(([x, y]) => [x - end[0], y - end[1]]);
        const n = pts.length - 1, hop = (b.offsetWidth / m.n) * 0.42, frames: Keyframe[] = [];
        for (let i = 0; i < n; i++) {
          const [x0, y0] = pts[i], [x1, y1] = pts[i + 1];
          frames.push({ offset: i / n, transform: `translate(${x0}px,${y0}px)`, zIndex: 9, easing: 'ease-out' });
          frames.push({ offset: (i + 0.5) / n, transform: `translate(${(x0 + x1) / 2}px,${(y0 + y1) / 2 - hop}px) scale(1.18)`, zIndex: 9, easing: 'ease-in' });
        }
        frames.push({ offset: 1, transform: 'none', zIndex: 9 });
        walks.set(key, { frames, dur: n * STEP_MS, start: performance.now() });
        for (let i = 1; i <= n; i++) setTimeout(() => Sound.step(i === n), i * STEP_MS);
        for (const pos of route) if (pos >= 0) { const c = b.querySelector(`[data-p="${pos}"]`); c?.classList.add('trail'); setTimeout(() => c?.classList.remove('trail'), n * STEP_MS + 700); }
      }
    }
    const w = walks.get(key);
    if (w) {
      const el = performance.now() - w.start;
      if (el < w.dur) { const a = t.animate(w.frames, { duration: w.dur }); a.currentTime = el; } else walks.delete(key);
    }
  });
  const ownMove = new Set([...walks.keys()]);
  lastPos2D = g.players.map(p => p.pos); lastTurn2D = g.turn;
  g.npc.forEach((pos, v) => { // 아무도 맡지 않은 인물 말
    if (pos == null) return;
    const t = el('span', 'tok npc', T.s[v].split(' ').pop()![0]); t.dataset.k = 'n' + v;
    t.style.background = COLORS[v];
    const owner = G.isOriginal(g.opts) ? g.players.find(p => p.suspect === v) : undefined;
    t.title = G.isOriginal(g.opts) ? `용의자 ${T.s[v]} · 담당: ${owner ? pieceName(g.opts, g.theme, owner.suspect) : '없음'}` : `${T.s[v]} (플레이어 없음)`;
    b.querySelector(`[data-p="${pos}"] .toks`)?.append(t);
  });
  g.weapons.forEach((room, k) => { // 도구 말(이 판에 없는 도구는 null)
    if (room == null) return;
    const w = el('span', 'tok wtok', WEAPON_ICON[g.theme][k]); w.title = '도구: ' + T.w[k]; w.dataset.k = 'w' + k;
    const wu = asset(g.theme, 'w' + k); if (wu) { const im = new Image(); im.src = wu; im.alt = T.w[k]; w.replaceChildren(im); w.classList.add('wimg'); } // 도구 그림이 있으면 종이 메달 안에 그림
    b.querySelector(`[data-p="${G.roomPos(room)}"] .toks`)?.append(w);
  });
  // 위치가 바뀐 말·도구는 이전 자리에서 날아오게(자기 이동은 위에서 한 칸씩 걷기로 처리)
  b.querySelectorAll<HTMLElement>('.tok[data-k]').forEach(t => {
    const old = before.get(t.dataset.k!); if (!old || ownMove.has(t.dataset.k!)) return;
    const now = t.getBoundingClientRect(), dx = old.left - now.left, dy = old.top - now.top;
    if (Math.abs(dx) + Math.abs(dy) < 4) return;
    t.animate([{ transform: `translate(${dx}px, ${dy}px) scale(1.3)`, zIndex: 9 }, { transform: 'none', zIndex: 9 }], { duration: 900, easing: 'cubic-bezier(.3,.8,.3,1)' });
  });
  for (const p of myMoves(g)) b.querySelector(`[data-p="${p}"]`)?.classList.add('can');
}
// 클릭: 마우스는 바로 이동, 터치는 첫 탭 = 경로 미리보기, 같은 칸 두 번째 탭 = 이동
let lastPointer = 'mouse', armed: G.Pos | null = null;
/** 터치 기기(마우스 올리기가 없는 화면)인지 — 마지막 입력이 터치이거나, 기기 자체가 hover를 못 하면 */
const touchLike = () => lastPointer !== 'mouse' || matchMedia('(hover: none)').matches;
$('#board').onpointerdown = e => { lastPointer = e.pointerType; };
$('#board').onclick = e => {
  const c = (e.target as HTMLElement).closest<HTMLElement>('[data-p]'), g = S?.game;
  let p = c ? +c.dataset.p! : null;
  // 터치: 손가락이 칸을 살짝 빗나가도 가장 가까운 갈 수 있는 칸(방 포함)으로 맞춤
  if (g && touchLike() && (p == null || !myMoves(g).has(p))) p = nearestMove(g, e.clientX, e.clientY) ?? p;
  if (p != null) tapCell(p, e.clientX, e.clientY, touchLike());
};
function nearestMove(g: G.View, x: number, y: number): G.Pos | null {
  const b = $('#board'), cw = b.querySelector('.cell')?.getBoundingClientRect().width ?? 16, lim = Math.max(24, cw * 1.6);
  let best: G.Pos | null = null, bd = Infinity;
  for (const p of myMoves(g)) {
    const r = b.querySelector(`[data-p="${p}"]`)?.getBoundingClientRect(); if (!r) continue;
    const d = Math.hypot(Math.max(r.left - x, 0, x - r.right), Math.max(r.top - y, 0, y - r.bottom));
    if (d < bd) { bd = d; best = p; }
  }
  return bd <= lim ? best : null;
}
function tapCell(p: G.Pos, x: number, y: number, touch: boolean) {
  const g = S?.game; if (!g) return;
  const ok = myMoves(g).has(p);
  touch ||= touchLike();
  if (ok && !touch && mvTrail.length - 1 > g.roll! && mvTrail.at(-1) === p) return showTip(p, x, y); // 빨간 길(칸 수 초과)로는 못 감
  if (ok && !touch) {
    const via = mvTrail.length > 1 && mvTrail.at(-1) === p ? mvTrail.slice(1) : undefined;
    armed = null; mvTrail = []; previewPath(null); $('#hovertip').hidden = true; act({ t: 'move', to: p, via }); return;
  }
  if (ok && touch) {
    if (armed === p && mvTrail.length > 1 && mvTrail.at(-1) === p) { goTrail(); return; }
    armed = p;
    if (view === '2d') { extendTrail(g, p); renderMv(g); }
    else showTip(p, x, y, false);
    $('#hovertip').hidden = view === '2d';
    return;
  }
  armed = null;
  showTip(p, x, y, true);
}
// 내 말 끌어서 놓기(터치·마우스): 말을 누른 채 끌면 손가락 위에 말이 떠서 따라오고 길이 보임 → 놓으면 이동
{
  const bd = $('#board'); let tdrag: { ghost: HTMLElement; p: G.Pos | null; id: number } | null = null, swallow = false;
  const LIFT = 46; // 손가락에 가리지 않게 말을 손가락보다 위에 띄움
  bd.addEventListener('pointerdown', e => {
    const g = S?.game; if (!g || g.turn !== g.me || g.phase !== 'move' || diceBusy || mxOn()) return;
    const tok = bd.querySelector<HTMLElement>(`.tok[data-k="p${g.me}"]`); if (!tok) return;
    const r = tok.getBoundingClientRect();
    if (Math.hypot(e.clientX - (r.left + r.width / 2), e.clientY - (r.top + r.height / 2)) > Math.max(26, r.width)) return;
    if (tdrag) { end(false); return; } // 두 번째 손가락 = 핀치로 전환
    bd.setPointerCapture(e.pointerId); lastPointer = e.pointerType;
    // 판 밖(body)에 붙이면 판 기준 크기(cqw·--n)를 잃어 찌그러짐 → 지금 보이는 크기를 그대로 고정. 확대 중이면 그 배율만큼
    const ghost = tok.cloneNode(true) as HTMLElement, cs = getComputedStyle(tok), sz = Math.max(r.width, r.height);
    ghost.classList.add('tokghost'); ghost.classList.remove('cur', 'found');
    Object.assign(ghost.style, { width: sz + 'px', height: sz + 'px', fontSize: parseFloat(cs.fontSize) * (sz / (tok.offsetWidth || sz)) + 'px', aspectRatio: 'auto' });
    document.body.append(ghost);
    tdrag = { ghost, p: null, id: e.pointerId }; armed = null; tokDragOn = true;
  });
  $('#b2vp').addEventListener('pointerdown', e => { if (tdrag && e.pointerId !== tdrag.id) end(false); }, true);
  bd.addEventListener('pointermove', e => {
    if (!tdrag || e.pointerId !== tdrag.id) return; const g = S?.game; if (!g) return;
    const y = e.clientY - (e.pointerType === 'mouse' ? 0 : LIFT);
    tdrag.ghost.style.transform = `translate(${e.clientX}px,${y}px) translate(-50%,-50%) scale(1.6)`;
    const c = document.elementFromPoint(e.clientX, y)?.closest<HTMLElement>('#board [data-p]');
    let p = c ? +c.dataset.p! : null;
    if (p == null || !myMoves(g).has(p)) p = nearestMove(g, e.clientX, y) ?? p;
    if (p !== tdrag.p) { tdrag.p = p; showTip(p, e.clientX, y - 80); }
  });
  const end = (ok: boolean) => {
    if (!tdrag) return; const { ghost, p } = tdrag; tdrag = null; tokDragOn = false; ghost.remove(); swallow = true; setTimeout(() => (swallow = false), 60);
    const g = S?.game; $('#hovertip').hidden = true; previewPath(null);
    if (ok && g && p != null && myMoves(g).has(p)) act({ t: 'move', to: p });
  };
  bd.addEventListener('pointerup', e => { if (tdrag && e.pointerId === tdrag.id) end(true); }); bd.addEventListener('pointercancel', () => end(false));
  bd.addEventListener('click', e => { if (swallow) { e.stopImmediatePropagation(); swallow = false; } }, true);
}
$('#board').onmousemove = e => {
  if (touchLike() || tokDragOn) return; // 터치 뒤 흉내 mousemove 무시, 말 끌기 중엔 끌기 쪽이 길을 그림
  const c = (e.target as HTMLElement).closest<HTMLElement>('[data-p]'), p = c ? +c.dataset.p! : null;
  if (p != null && S?.game) extendTrail(S.game, p); // 칸을 옮겨 갈 때마다 발자국을 이어 감(최단 경로로 다시 그리지 않음)
  showTip(p, e.clientX, e.clientY);
};
$('#board').onmouseleave = () => { if (touchLike()) return; if (mvTrail.length > 1) $('#hovertip').hidden = true; else showTip(null, 0, 0); }; // 발자국은 판 밖으로 나가도 유지
// ---------- 길 그리기 이동: 터치는 행동 버튼 줄이 방향키로, PC는 화살표 키·Enter. 누른 그대로 발자국을 남기고 그 길로 걸음 ----------
let mvTrail: G.Pos[] = [], mvKey = '';
/** 발자국을 칠하고 지금 칸(커서)을 강조. 2D 보드와 3D 보드 모두 경로 미리보기를 함께 갱신 */
function paintTrail(roll: number) {
  const b = $('#board');
  b.querySelectorAll('.path,.mvcur').forEach(c => { c.classList.remove('path', 'bad', 'mvcur'); (c as HTMLElement).removeAttribute('data-step'); });
  const over = mvTrail.length - 1 > roll; // 칸 수를 넘은 길은 빨갛게(이 길로는 못 감)
  mvTrail.slice(1).forEach(p => b.querySelector(`[data-p="${p}"]`)?.classList.add('path', ...(over ? ['bad'] : [])));
  const c = b.querySelector<HTMLElement>(`[data-p="${mvTrail.at(-1)}"]`); c?.classList.add('mvcur');
  if (c && mvTrail.length > 1) c.dataset.step = `${mvTrail.length - 1}/${roll}`;
  if (view === '3d') b3?.preview(mvTrail.slice(1), !over);
}
/** 2D·3D 공통: 내가 길을 그릴 수 있는 이동 차례인지. 새 굴림이면 발자국을 처음부터 */
function syncTrail(g: G.View): boolean {
  const me = g.players[g.me];
  if (!(g.turn === g.me && g.phase === 'move' && !diceBusy && me.pos != null && g.roll != null)) {
    mvKey = ''; mvTrail = []; $('#board').querySelectorAll('.mvcur').forEach(c => c.classList.remove('mvcur'));
    if (view === '3d') b3?.preview([], true);
    return false;
  }
  const key = `${g.turnNo}:${g.roll}:${me.pos}`;
  if (key !== mvKey) { mvKey = key; mvTrail = [me.pos!]; }
  return true;
}
/** 보드 좌표계에서 칸·방의 사각 영역 (2D DOM 숨김 상태인 3D 뷰에서도 방향키가 똑같이 동작) */
function posBox(m: G.GameMap, p: G.Pos): { l: number; t: number; r: number; b: number } {
  if (p >= 0) { const x = p % m.n, y = Math.floor(p / m.n); return { l: x, t: y, r: x + 1, b: y + 1 }; }
  const idx = G.roomOf(p);
  const rc = idx === m.roomCount ? m.center : m.rects[idx];
  return { l: rc.x0, t: rc.y0, r: rc.x1 + 1, b: rc.y1 + 1 };
}
/** 지금 칸에서 그 방향에 가장 가까운 이웃으로 한 칸(방은 가장 가까운 가장자리 기준). 지나온 칸이면 거기까지 되감기 */
function stepTrail(g: G.View, dx: number, dy: number) {
  if (!syncTrail(g)) return;
  const me = g.players[g.me], cur = mvTrail.at(-1)!, { occ, wall } = G.occupied(g, g.me);
  const ok = new Set([...myMoves(g), me.pos!, ...[...occ].filter(p => !wall.has(p))]); // 다른 말이 선 방 문 앞 칸은 지나가기만
  const r0 = posBox(g.map, cur);
  const cx = (r0.l + r0.r) / 2, cy = (r0.t + r0.b) / 2;
  let best: G.Pos | null = null, bs = 0.5;
  for (const n of G.neighbors(g.map, cur)) {
    if (!ok.has(n)) continue;
    const r = posBox(g.map, n);
    const vx = Math.min(Math.max(cx, r.l), r.r) - cx, vy = Math.min(Math.max(cy, r.t), r.b) - cy, l = Math.hypot(vx, vy) || 1;
    const sc = (vx * dx + vy * dy) / l; if (sc > bs) { bs = sc; best = n; }
  }
  const back = best != null ? mvTrail.indexOf(best) : -1;
  if (back >= 0) mvTrail = mvTrail.slice(0, back + 1);
  else if (best == null || mvTrail.length - 1 >= g.roll! || (cur < 0 && cur !== me.pos)) { navigator.vibrate?.(30); return; } // 막힘·칸 다 씀·방에 들어감
  else mvTrail.push(best);
  $('#hovertip').hidden = true; renderMv(g);
}
/** PC 마우스: 올린 칸까지 항상 가장 짧은 길을 보여 주되, 같은 거리의 길이 여럿이면 지금 그려진 길과 가장 많이 겹치는 쪽을 골라
 *  칸을 옮길 때 길 모양이 갑자기 튀지 않게 함. 칸 수를 넘으면 그 길이 빨갛게(paintTrail). 굽은 길을 직접 그리려면 화살표 키 */
function extendTrail(g: G.View, p: G.Pos) {
  if (!syncTrail(g) || p === mvTrail.at(-1)) return;
  const k = mvTrail.indexOf(p); if (k >= 0) { mvTrail = mvTrail.slice(0, k + 1); return; } // 그려진 길 위 칸 = 거기까지(가장 짧은 길의 앞부분도 가장 짧음)
  const start = g.players[g.me].pos!;
  const { occ, wall } = G.occupied(g, g.me), dist = G.distances(g.map, start, wall), d = occ.has(p) ? undefined : dist.get(p);
  if (d == null) return; // 막혀서 못 가는 칸: 길은 그대로 두고 안내만
  // 도착에서 거꾸로 한 칸씩: 거리가 1 작은 이웃 중 그려진 길에서 가장 뒤쪽에 있는 칸 → 없으면 아무거나
  const out = [p];
  for (let cur = p; cur !== start;) {
    let best: G.Pos | null = null, bi = -2;
    for (const n of G.neighbors(g.map, cur)) {
      if (dist.get(n) !== dist.get(cur)! - 1 || (n < 0 && n !== start)) continue; // 다른 방은 지나갈 수 없음
      const ti = mvTrail.indexOf(n); if (ti > bi) { bi = ti; best = n; }
    }
    if (best == null) return;
    out.unshift(best); cur = best;
  }
  mvTrail = out;
}
function resetTrail(g: G.View) { if (!syncTrail(g)) return; armed = null; mvTrail = [g.players[g.me].pos!]; previewPath(null); renderMv(g); }
/** 그린 길대로 이동(서버가 길을 검사해 모두의 화면에서 그 길로 걷게 함) */
let dpadOpen = false;
let destList: { pos: G.Pos; dist: number; label: string; icon: string }[] = [];
function posLabel(g: G.View, p: G.Pos): string {
  const C = G.centerPos(g.map);
  if (p === C) return isOrig(g) ? '수사본부' : '사건 파일실';
  if (p < 0) return G.THEMES[g.theme].r[G.roomOf(p)];
  return g.map.bonus.includes(p) ? '보너스칸' : '복도';
}
function goTrail() {
  if (mvTrail.length < 2) return;
  const route = mvTrail; mvTrail = []; armed = null; dpadOpen = false;
  $('#mvpad').hidden = true; $('#mvconfirm').hidden = true; $('#dpadtog').hidden = true; $('#destchips').hidden = true;
  $('#movebar').hidden = true; $('#movehint').hidden = true; $('#cmdbox').classList.remove('is-move');
  $('#actions').classList.remove('moving', 'dpad-open'); previewPath(null);
  act({ t: 'move', to: route.at(-1)!, via: route.slice(1) });
}
function pickDest(g: G.View, pos: G.Pos) {
  if (!syncTrail(g)) return;
  if (mvTrail.length > 1 && mvTrail.at(-1) === pos) { goTrail(); return; }
  armed = pos; extendTrail(g, pos); renderMv(g);
}
function renderMv(g: G.View) {
  const pad = $('#mvpad'), acts = $('#actions'), conf = $btn('#mvconfirm'), dtog = $btn('#dpadtog'), chips = $('#destchips');
  const mbar = $('#movebar'), mcnt = $('#movecnt'), mhint = $('#movehint'), cmd = $('#cmdbox');
  const moving = g.turn === g.me && g.phase === 'move' && !diceBusy && g.players[g.me].pos != null && g.roll != null;
  const on = syncTrail(g);
  if (!moving || !on) {
    dpadOpen = false; destList = [];
    pad.hidden = conf.hidden = dtog.hidden = chips.hidden = mbar.hidden = mhint.hidden = true;
    cmd.classList.remove('is-move');
    acts.classList.remove('moving', 'dpad-open');
    return;
  }
  const me = g.players[g.me], roll = g.roll!, used = mvTrail.length - 1;
  const { occ, wall } = G.occupied(g, g.me);
  const dists = G.distances(g.map, me.pos!, wall), moves = myMoves(g);

  // 도달 가능한 방 · 중앙 · 보너스칸 숏컷 칩 (Concept A: 1줄 통합 커맨드 바 중앙 슬롯)
  destList = [];
  for (const p of moves) {
    const d = dists.get(p); if (d == null) continue;
    if (p < 0) destList.push({ pos: p, dist: d, label: posLabel(g, p), icon: p === G.centerPos(g.map) ? '🗂️' : '🚪' });
    else if (g.map.bonus.includes(p)) destList.push({ pos: p, dist: d, label: '보너스칸', icon: '❗' });
  }
  destList.sort((a, b) => (a.pos < 0 ? 0 : 1) - (b.pos < 0 ? 0 : 1) || a.dist - b.dist);
  const shown = destList.slice(0, 6);
  chips.replaceChildren(...shown.map((d, idx) => {
    const b = el('button'); b.type = 'button';
    const sel = used > 0 && mvTrail.at(-1) === d.pos;
    if (sel) b.classList.add('on');
    b.append(`${d.icon} ${d.label} `, el('small', '', `${d.dist}칸`));
    if (!touchLike()) b.append(el('kbd', '', String(idx + 1)));
    b.onclick = () => {
      if (view === '3d') { act({ t: 'move', to: d.pos }); return; }
      pickDest(g, d.pos);
    };
    return b;
  }));

  if (used || dpadOpen) paintTrail(roll);

  // 1줄 통합 커맨드 바 구성: [ 4칸 ] [ 목적지 칩 또는 ✓ 이동 확정 ] [ 방향키 ]
  cmd.classList.add('is-move');
  mbar.hidden = false;
  mcnt.textContent = used > 0 ? `${used}/${roll}칸` : `${roll}칸`;

  const stuck = used > 0 && occ.has(mvTrail.at(-1)!);
  const over = used > roll;
  const targetName = used > 0 ? posLabel(g, mvTrail.at(-1)!) : '';
  const showConf = used > 0 && !dpadOpen;
  conf.hidden = !showConf;
  conf.disabled = !used || stuck || over;
  if (showConf) {
    conf.textContent = stuck ? '여기선 멈출 수 없어요' : over ? `칸 수 초과 (${used}/${roll})` : `✓ ${targetName} 이동`;
  }
  chips.hidden = showConf || !shown.length;
  mhint.hidden = showConf || !!shown.length;
  if (!mhint.hidden) mhint.textContent = dpadOpen ? '방향키로 경로 선택' : '보드 칸을 탭해 이동';

  dtog.hidden = false;
  dtog.classList.toggle('on', dpadOpen);
  const dspan = dtog.querySelector('span');
  if (dspan) dspan.textContent = dpadOpen ? '닫기' : '방향키';
  acts.classList.toggle('dpad-open', dpadOpen);
  pad.hidden = !dpadOpen;
  if (!dpadOpen) return;

  pad.replaceChildren();
  const btn = (cls: string, t: string, f: () => void, dis = false) => { const b = el('button', cls, t); b.type = 'button'; b.onclick = f; b.disabled = dis; pad.append(b); };
  btn('up', '▲', () => stepTrail(g, 0, -1)); btn('lf', '◀', () => stepTrail(g, -1, 0));
  btn('ok', stuck ? '여기선 못 멈춤' : used ? `✓ 이동 ${used}/${roll}` : `${roll}칸까지`, goTrail, !used || stuck || over);
  btn('rt', '▶', () => stepTrail(g, 1, 0)); btn('dn', '▼', () => stepTrail(g, 0, 1));
  btn('back', '↺ 처음', () => resetTrail(g), !used);
}
$('#mvconfirm').onclick = () => goTrail();
$('#dpadtog').onclick = () => { dpadOpen = !dpadOpen; if (S?.game) renderMv(S.game); };

// ---------- 이동 경로 미리보기: 내 이동 차례에 마우스를 올린(또는 탭한) 칸까지의 길만 칠한다 ----------
function previewPath(p: G.Pos | null) {
  const b = $('#board');
  b.querySelectorAll('.path').forEach(c => { c.classList.remove('path', 'bad'); (c as HTMLElement).removeAttribute('data-step'); });
  const g = S?.game, me = g?.players[g.me];
  const moving = !!g && !!me && g.turn === g.me && g.phase === 'move' && !diceBusy && g.roll != null && me.pos != null;
  if (p != null && moving && !touchLike() && mvTrail.length > 1) { paintTrail(g!.roll!); b3?.preview(mvTrail.slice(1), true); return; } // PC: 그려 둔 발자국 유지
  if (p == null || !moving || p === me!.pos) { b3?.preview([], true); return; }
  const route = G.path(g!.map, me!.pos!, p, G.occupied(g!, g!.me).wall).slice(1);
  if (!route.length) { b3?.preview([], true); return; }
  const ok = route.length <= g!.roll!;
  route.forEach((pos, k) => {
    const c = b.querySelector<HTMLElement>(`[data-p="${pos}"]`); if (!c) return;
    c.classList.add('path'); if (!ok) c.classList.add('bad');
    if (k === route.length - 1) c.dataset.step = `${route.length}/${g!.roll}`;
  });
  b3?.preview(route, ok);
}

// ---------- 칸 안내(마우스를 올리거나, 못 가는 칸을 탭하면) ----------
let tipT: ReturnType<typeof setTimeout> | undefined;
function showTip(p: G.Pos | null, x: number, y: number, brief = false) {
  const tip = $('#hovertip'), g = S?.game;
  clearTimeout(tipT);
  previewPath(p);
  if (p == null || !g) { tip.hidden = true; return; }
  const me = g.players[g.me], T = G.THEMES[g.theme], C = G.centerPos(g.map);
  const name = p === C ? '🗂️ 사건 파일실' : p < 0 ? '🚪 ' + T.r[G.roomOf(p)] : g.map.bonus.includes(p) ? '❗ 보너스칸 (멈추면 능력 카드 1장)' : '복도';
  let line2: string;
  if (me.pos == null) line2 = '탈락해서 이동할 수 없어요';
  else if (p === me.pos) line2 = '📍 현재 위치';
  else {
    const { occ, wall } = G.occupied(g, g.me), d = occ.has(p) ? undefined : G.distances(g.map, me.pos, wall).get(p);
    const moving = g.turn === g.me && g.phase === 'move' && !diceBusy && g.roll != null;
    if (d == null) line2 = occ.has(p) ? '❌ 다른 말이 있는 칸' : '❌ 갈 수 없음 (다른 말이 길을 막음)';
    else if (moving && !touchLike() && mvTrail.length > 1 && mvTrail.at(-1) === p) { // PC: 마우스로 그린 길 기준
      const n = mvTrail.length - 1;
      line2 = n <= g.roll! ? `✅ 이동 가능 · ${n}칸 (최대 ${g.roll}칸)` : `❌ 이동 불가 · ${n}칸 필요 (최대 ${g.roll}칸)`;
    }
    else if (moving) line2 = d <= g.roll! ? `✅ 이동 가능 · ${d}칸 (최대 ${g.roll}칸)` + (touchLike() && armed === p ? ' — 버튼이나 같은 칸을 한 번 더' : '') : `❌ 이동 불가 · ${d}칸 필요 (최대 ${g.roll}칸)`;
    else line2 = `여기까지 ${d}칸`;
  }
  tip.innerHTML = '';
  tip.append(el('b', '', name), el('span', '', line2));
  // 터치: 갈 수 있는 칸을 골랐으면 큰 '여기로 이동' 버튼(작은 칸을 다시 정확히 누를 필요 없음)
  const go = touchLike() && armed === p && g.turn === g.me && g.phase === 'move' && !diceBusy;
  tip.classList.toggle('act', go);
  if (go) { const b = el('button', 'tipgo', '📍 여기로 이동'); b.onclick = ev => { ev.stopPropagation(); tapCell(p, x, y, true); }; tip.append(b); }
  tip.style.left = Math.min(x + 14, innerWidth - 220) + 'px';
  tip.style.top = Math.min(y + 14, innerHeight - 70) + 'px';
  tip.hidden = false;
  if (brief) tipT = setTimeout(() => (tip.hidden = true), 1800);
}

const nm = (g: G.View, j: number) => g.players[j]?.name ?? '?';
const KIND_KO: Record<G.Kind, string> = { s: '인물', w: '도구', r: '장소' };
const cn = (g: G.View, id: G.Card) => G.cardName(g.theme, id);
// ---------- 후던잇 오리지널 문구: 지목 = 가설, 반박 = 반증, 최종 고발 = 결론 보고, 탈락 = 수사에서 빠짐. 클래식은 그대로 ----------
const isOrig = (g: { opts?: G.GameOpts }) => G.isOriginal(g.opts);
/** 플레이어 j의 탐정 이름(오리지널) */
const detName = (g: G.View, j: number) => G.DETECTIVES[g.theme][g.players[j]?.suspect ?? -1]?.name ?? '?';
/** 인물 카드 sid('s3')를 담당하는 탐정(탈락하지 않은 사람). 없으면 -1 */
const ownerOf = (g: G.View, sid: G.Card, skip = -1) => g.players.findIndex((p, j) => j !== skip && !p.out && p.suspect === +sid.slice(1));
const W = (g: G.View) => isOrig(g)
  ? { sug: '가설', refute: '반증', accuse: '결론 보고', out: '수사에서 빠짐 — 반증은 계속', lose: '오답 — 수사에서 빠짐 · 반증은 계속' }
  : { sug: '추리', refute: '반박', accuse: '최종 고발', out: '탈락', lose: '오답 — 탈락' };
function line(g: G.View, e: G.LogEntry): string {
  const T = G.THEMES[g.theme], o = isOrig(g);
  switch (e.t) {
    case 'start': return o ? `${T.icon} 사건 발생. 본부가 탐정들을 소집했습니다.` : `${T.icon} 사건 발생. 수사를 시작합니다.`;
    case 'roll': return `${nm(g, e.p)} 🎲 ${e.d[0]} + ${e.d[1]} = ${e.v}`;
    case 'enter': return e.room === g.map.roomCount ? `🗂️ ${nm(g, e.p)} ${o ? '수사본부(사건 파일실)' : '사건 파일실'} 입장` : `${nm(g, e.p)} → ${T.r[e.room]}`;
    case 'passage': return `${nm(g, e.p)} 🕳️ 비밀 통로 → ${T.r[e.room]}`;
    case 'suggest': {
      if (!o) return `🔎 ${nm(g, e.p)}: ${cn(g, e.s)} · ${cn(g, e.w)} · ${cn(g, e.r)}`;
      const w = ownerOf(g, e.s, e.p);
      return `🔎 ${nm(g, e.p)}의 가설: ${cn(g, e.s)} · ${cn(g, e.w)} · ${cn(g, e.r)}` + (w >= 0 ? ` (담당 ${detName(g, w)} 입회)` : '');
    }
    case 'shown': return e.card ? `🃏 ${nm(g, e.p)} → ${nm(g, e.to)}: ${cn(g, e.card)}` : `🃏 ${nm(g, e.p)} → ${nm(g, e.to)}: ${o ? '사실 1장 반증' : '카드 1장 공개'}`;
    case 'pass': return `🙅 ${nm(g, e.p)}: ${W(g).refute}할 카드 없음`;
    case 'norefute': return `❗ 아무도 ${W(g).refute}하지 못했습니다`;
    case 'accuse': return `⚖️ ${nm(g, e.p)} ${o ? '결론 보고' : '고발'}: ${cn(g, e.s)} · ${cn(g, e.w)} · ${cn(g, e.r)} → ${e.ok ? '정답!' : e.saved ? '오답, 🛡️ 보험으로 생존' : o ? '오답, 수사에서 빠짐(반증은 계속)' : '오답, 탈락'}`;
    case 'ability': return `${G.ROLES[e.role].icon} ${nm(g, e.p)} ‘${G.ROLES[e.role].name}’ 카드 사용` + (e.target != null ? ` → ${nm(g, e.target)}` : '') + (e.room != null ? ` → ${e.room === g.map.roomCount ? (o ? '수사본부' : '사건 파일실') : T.r[e.room]}` : '');
    case 'bonus': return `❗ ${nm(g, e.p)} 보너스칸 — 능력 카드 1장`;
    case 'bonusfull': return `❗ ${nm(g, e.p)} 보너스칸 — 능력 카드가 이미 ${G.MAX_ITEMS}장이라 못 뽑음`;
    case 'silent': return `⚖️ ${nm(g, e.p)} 묵비권 카드 — ${nm(g, e.to)}의 ${W(g).sug}에 ${W(g).refute}하지 않고 넘김`;
    case 'silentnone': return `⚖️ 묵비권 이후 ${W(g).refute}한 사람 없음 (묵비권을 쓴 사람이 카드를 갖고 있음)`;
    case 'rest': return `🛡️ ${nm(g, e.p)} 한 턴 쉼`;
    case 'intel':
      if (e.kind === 'draw') return `🎴 내가 뽑은 능력 카드: ${G.ROLES[e.role!].icon} ${G.ROLES[e.role!].name}`;
      if (e.kind === 'tap') return `🎧 도청: ${nm(g, e.a!)} → ${nm(g, e.b!)}: ${cn(g, e.card!)}`;
      if (e.kind === 'archive') return `🗂️ 기록 열람: ${nm(g, e.a!)} → ${nm(g, e.b!)}: ${cn(g, e.card!)}`;
      if (e.kind === 'interrogate') return e.card ? `🕵️ 심문: ${nm(g, e.from ?? -1)}의 ${KIND_KO[e.cat!]} 카드 — ${cn(g, e.card)}` : `🕵️ 심문: ${nm(g, e.from ?? -1)}에게 ${KIND_KO[e.cat!]} 카드 없음`;
      return e.from == null ? `🔦 수색: ${cn(g, e.card!)} 카드는 아무도 없음 → 봉투 속 카드!` : `🔦 수색: ${cn(g, e.card!)} 카드는 ${nm(g, e.from)}에게`;
    case 'timeout': return `⏰ ${nm(g, e.p)} 시간 초과`;
    case 'afk': return `🤖 ${nm(g, e.p)} 자리 비움 → 봇이 대신 진행`;
    case 'left': return `🚪 ${nm(g, e.p)} 퇴장 — ${o ? '수사에서 빠짐' : '탈락'}, 가진 카드는 모두에게 공개`;
  }
}

// ---------- 추리 기록 (L1 노트 연동 배지 · L2 클릭→노트 3행 하이라이트 · L3 필터/플레이어 프로파일) ----------
const SUBLOG = new Set(['pass', 'shown', 'norefute', 'silent', 'silentnone']);
type LogFilter = 'all' | 'sug' | 'mine' | 'noref' | 'byplayer';
let logFilter: LogFilter = 'all', logProfileP = -1, hlCards = new Set<G.Card>();
function noteChipTag(g: G.View, card: G.Card): { text: string; cls: string } {
  if (!memo) return { text: '', cls: '' };
  const owner = g.players.findIndex((_, j) => memo!.cells[`${card}|${j}`] === '✓');
  if (owner === g.me) return { text: '✓나', cls: 'me' };
  if (owner >= 0) return { text: `✓${nm(g, owner).slice(0, 3)}`, cls: 'out' };
  if (memo.strike[card] || g.open.includes(card)) return { text: '✗', cls: 'out' };
  const cg = clueGroups.find(x => x.cards.includes(card));
  if (cg) return { text: `?${cg.no}`, cls: 'q' };
  return { text: '★', cls: 'hot' };
}
function sugCard(g: G.View, e: G.LogEntry & G.Triple & { p: number }, label: string) {
  const box = el('div', 'sg'), h = el('div', 'sg-h'), dot = el('i', 'dot');
  dot.style.background = COLORS[g.players[e.p].suspect];
  h.append(dot, el('b', '', nm(g, e.p)), el('span', '', label));
  const c = el('div', 'sg-c');
  for (const k of ['s', 'w', 'r'] as const) {
    const sp = el('span', 'k-' + k, cn(g, e[k]));
    const tag = noteChipTag(g, e[k]);
    if (tag.text) sp.append(el('em', '', tag.text));
    c.append(sp);
  }
  const triple: G.Card[] = [e.s, e.w, e.r];
  box.dataset.cards = triple.join(',');
  box.onclick = () => {
    const same = triple.every(x => hlCards.has(x)) && hlCards.size === 3;
    hlCards = same ? new Set() : new Set(triple);
    paintMemo();
    for (const x of document.querySelectorAll<HTMLElement>('#log .sg')) x.classList.toggle('hl', !same && x.dataset.cards === box.dataset.cards);
    if (!same) toast('추리 노트에 해당 3장 행을 표시했어요');
  };
  box.append(h, c, el('ol', 'sg-r')); return box;
}
function subLine(g: G.View, e: G.LogEntry) {
  if (e.t === 'pass') return `🙅 ${nm(g, e.p)} — 없음`;
  if (e.t === 'shown') return e.card ? `🃏 ${nm(g, e.p)} → ${nm(g, e.to)}: ${cn(g, e.card)}` : `🃏 ${nm(g, e.p)} → ${nm(g, e.to)}: ${isOrig(g) ? '사실 1장 반증' : '카드 1장 보여 줌'}`;
  if (e.t === 'norefute') return `❗ 아무도 ${W(g).refute}하지 못했습니다`;
  return line(g, e);
}
function renderLogProfile(g: G.View) {
  const host = $('#logprofile');
  const on = logFilter === 'byplayer';
  host.hidden = !on; $('#log').hidden = on;
  if (!on) return;
  const others = g.players.map((p, j) => ({ p, j })).filter(x => x.j !== g.me);
  if (!others.some(x => x.j === logProfileP)) logProfileP = others[0]?.j ?? g.me;
  host.replaceChildren();
  const tabs = el('div', 'lp-tabs');
  for (const { p, j } of others) {
    const b = el('button', j === logProfileP ? 'on' : '', p.name); b.type = 'button';
    b.onclick = () => { logProfileP = j; renderLogProfile(g); };
    tabs.append(b);
  }
  host.append(tabs);
  const all = G.allCards(g.map), flat = [...all.s, ...all.w, ...all.r];
  const owned = flat.filter(c => memo?.cells[`${c}|${logProfileP}`] === '✓');
  const passed = flat.filter(c => memo?.cells[`${c}|${logProfileP}`] === '✗');
  const groups = clueGroups.filter(x => x.by === logProfileP);

  const mk = (cls: string, title: string, nodes: HTMLElement[], empty: string) => {
    const b = el('div', 'lp-box ' + cls); b.append(el('b', '', title));
    if (nodes.length) { const wrap = el('div', 'lp-chips'); wrap.append(...nodes); b.append(wrap); }
    else b.append(el('span', 'sub', empty));
    return b;
  };
  host.append(
    mk('ok', `✓ 확인된 보유 카드 (${owned.length})`, owned.map(c => el('span', 'lp-chip', cn(g, c))), '아직 확인된 보유 카드가 없어요'),
    mk('no', `✗ 없음 확인 / 패스 (${passed.length})`, passed.map(c => el('span', 'lp-chip', cn(g, c))), '아직 없음으로 확인된 카드가 없어요'),
    mk('', `? 보여 준 추리 묶음 (${groups.length})`, groups.map(cg => el('div', '', `• ?${cg.no}: ${cg.cards.map(c => cn(g, c)).join(' · ')} 중 1장`)), '아직 남에게 카드를 보여 준 기록이 없어요'),
  );
}
function renderLog(g: G.View) {
  const items: { el: HTMLElement; isSug: boolean; mine: boolean; noref: boolean }[] = [];
  let cur: { el: HTMLElement; isSug: boolean; mine: boolean; noref: boolean } | null = null, lastSug: HTMLElement | null = null, lastP = -1;
  for (const e of g.log) {
    if (e.t === 'roll' || e.t === 'start') continue;
    if (e.t === 'suggest' || e.t === 'accuse') {
      const card = sugCard(g, e, e.t === 'suggest' ? W(g).sug : W(g).accuse);
      const entry = { el: card, isSug: true, mine: e.p === g.me, noref: false };
      cur = entry; items.push(entry);
      if (e.t === 'accuse') { card.classList.add('acc'); card.querySelector('ol')!.append(el('li', '', e.ok ? '✅ 정답!' : e.saved ? '❌ 오답 — 🛡️ 보험으로 생존' : '❌ ' + W(g).lose)); cur = null; }
      else {
        lastSug = card; lastP = e.p;
        const w = isOrig(g) ? ownerOf(g, e.s, e.p) : -1;
        if (w >= 0) card.querySelector('ol')!.append(el('li', 'r-attend', `👣 담당 ${detName(g, w)}(${nm(g, w)}) 입회`));
      }
      continue;
    }
    if (SUBLOG.has(e.t) && cur) {
      cur.el.querySelector('ol')!.append(el('li', 'r-' + e.t, subLine(g, e)));
      if ((e.t === 'shown' || e.t === 'pass') && (e.p === g.me || ('to' in e && e.to === g.me))) cur.mine = true;
      if (e.t === 'norefute') { cur.noref = true; cur.el.classList.add('noref'); }
      continue;
    }
    cur = null;
    items.push({ el: el('div', 'ev', line(g, e)), isSug: false, mine: 'p' in e && e.p === g.me, noref: false });
  }
  const now = g.sug != null || (lastP === g.turn && g.phase !== 'roll');
  const cs = $('#cursug'); cs.hidden = !(lastSug && now);
  if (lastSug && now) { const k = lastSug.cloneNode(true) as HTMLElement; if (g.sug) k.querySelector('ol')!.append(el('li', 'wait', `⏳ ${nm(g, g.sug.refuter ?? g.turn)} ${W(g).refute} 차례…`)); cs.replaceChildren(k); }
  renderLogProfile(g);
  const filtered = items.filter(x => logFilter === 'all' || (logFilter === 'sug' && x.isSug) || (logFilter === 'mine' && x.mine) || (logFilter === 'noref' && x.noref)).map(x => x.el);
  filtered.reverse();
  $('#log').replaceChildren(...(filtered.length ? filtered : [el('p', 'sub', isOrig(g) ? '조건에 맞는 가설 기록이 없습니다' : '조건에 맞는 추리 기록이 없습니다')]));
}

type ButtonAction = 'roll' | 'passage' | 'suggest' | 'end' | 'accuse';
function renderPanel(g: G.View) {
  const me = g.players[g.me], my = g.turn === g.me && g.phase !== 'over', ph = g.phase;
  const inCenter = me.pos === G.centerPos(g.map), inRoom = G.inRoom(me.pos) && !inCenter;
  const a = G.actor(g), sug = g.sug, env = g.env;
  const o = isOrig(g), w = W(g);
  $('#turnname').textContent = ph === 'over' ? '게임 종료' : ph === 'refute' ? `🃏 ${nm(g, a)} ${w.refute} 중` : `${a === g.me ? '▶ 내' : nm(g, a) + '의'} 차례`;
  $('#status').textContent =
    ph === 'over' ? '게임 종료' :
    ph === 'refute' && sug ? (sug.refuter === g.me ? (o ? '반증할 사실 하나를 고르세요' : '보여 줄 카드를 고르세요') : `${nm(g, sug.refuter)}의 ${w.refute}을 기다리는 중…`) :
    me.out && env ? (o ? `🕶️ 수사에서 빠짐 · 봉투: ${cn(g, env.s)} · ${cn(g, env.w)} · ${cn(g, env.r)} — 반증은 끝까지 합니다` : `🕶️ 관전 중 · 봉투: ${cn(g, env.s)} · ${cn(g, env.w)} · ${cn(g, env.r)} — 반박 차례엔 계속 카드를 냅니다`) :
    my && inCenter && me.fresh && ph === 'roll' ? (o ? '🗂️ 수사본부 출발 · 주사위를 굴려 나가세요' : '🗂️ 사건 파일실 출발 · 주사위를 굴려 나가세요') :
    my && inCenter && ph !== 'move' ? (o ? '🗂️ 수사본부 · 결론 보고 또는 이동' : '🗂️ 사건 파일실 · 최종 고발 또는 이동') :
    !my ? `${nm(g, g.turn)}의 차례입니다` :
    me.onBonus && ph === 'act' ? '❗ 보너스칸 · 능력 카드 사용 또는 턴 종료' :
    ph === 'act' && me.pos != null && me.pos >= 0 ? '복도 · 능력 카드 사용 또는 턴 종료' :
    ph === 'roll' ? (inRoom && me.canSuggest ? (o ? '바로 가설 세우기 또는 주사위 굴리기' : '바로 추리하기 또는 주사위 굴리기') : '내 차례 · 주사위를 굴리세요') :
    ph === 'move' ? (diceBusy ? '주사위가 굴러가는 중…' : `${g.roll}칸 이동 차례`) :
    inRoom && me.canSuggest ? (o ? '가설 세우기 또는 턴 종료' : '추리하기 또는 턴 종료') : '턴을 끝내세요';
  const mkIco = (name: string, cls = '') => { const im = new Image(); im.className = 'ico-img' + (cls ? ' ' + cls : ''); im.src = `/assets/mansion/${name}.webp?v=20261231`; im.alt = ''; return im; };
  const ab = document.querySelector<HTMLButtonElement>('#actions > button[data-a="accuse"]');
  if (ab && ab.dataset.mode !== (o ? 'o' : 'c')) {
    ab.dataset.mode = o ? 'o' : 'c';
    ab.replaceChildren(mkIco('ico-accuse'), el('span', '', o ? '결론 보고 (조건 ③)' : '최종 고발 (중앙에서)'));
    ab.title = o ? '수사본부(중앙 사건 파일실)에서만 · 단 한 번' : '중앙 사건 파일실에서만';
    const sb = document.querySelector<HTMLButtonElement>('#actions > button[data-a="suggest"]');
    if (sb) { sb.replaceChildren(mkIco('ico-magnify'), el('span', '', o ? '가설' : '추리'), el('kbd', '', 'S')); }
  }
  renderAssign(g);
  const en: Record<ButtonAction, boolean> = {
    roll: my && ph === 'roll',
    passage: my && ph === 'roll' && inRoom && g.map.passages[G.roomOf(me.pos!)] !== undefined,
    suggest: my && (ph === 'roll' || ph === 'act') && inRoom && !!me.canSuggest,
    end: my && G.canEnd(g, g.me), // 굴리기 전·굴리고 이동 전에는 못 끝냄
    accuse: my && ph !== 'refute' && ph !== 'move' && inCenter && !me.fresh,
  };
  for (const b of document.querySelectorAll<HTMLButtonElement>('#actions > button[data-a]')) b.disabled = !en[b.dataset.a as ButtonAction];
  const hand = $('#hand'); hand.innerHTML = '';
  for (const c of me.hand ?? []) hand.append(factCard(g.theme, g.opts, c));
  const hcnt = me.hand?.length ?? 0;
  $('#handcnt').textContent = hcnt ? `(${hcnt})` : '';
  $('#handsub').textContent = `${hcnt}장`;
  renderLog(g);
  $('#last').textContent = g.log.filter(e => e.t !== 'roll').slice(-2).map(e => line(g, e)).join(' / ');
  // 상단 참가자 칩(#plist) + PC/iPad13"+ 좌측 로스터(#roster)
  $('#plist').replaceChildren(...g.players.map((p, j) => {
    const li = el('li', '', p.name), d = el('i'); d.style.background = COLORS[p.suspect]; li.prepend(d);
    if (isOrig(g)) { const a = el('small', 'asg', '→' + G.THEMES[g.theme].s[p.suspect].split(' ').pop()); li.title = `담당: ${G.THEMES[g.theme].s[p.suspect]}`; li.append(a); }
    li.classList.toggle('cur', j === g.turn && ph !== 'over'); li.classList.toggle('ref', ph === 'refute' && sug?.refuter === j);
    li.classList.toggle('out', !!p.out); li.classList.toggle('me', j === g.me);
    if (j === g.me) { li.title = '내 말 찾기'; li.onclick = findMe; li.append(el('span', 'findme', '📍')); }
    return li;
  }));
  $('#roster').replaceChildren(...g.players.map((p, j) => {
    const li = el('li');
    const av = el('i', 'rav', pieceLetter(g.opts, g.theme, p.suspect)); av.style.setProperty('--c', COLORS[p.suspect]);
    const meta = el('div', 'rmeta');
    const subParts: string[] = [];
    if (j === g.turn && ph !== 'over') subParts.push('▶ 차례');
    if (ph === 'refute' && sug?.refuter === j) subParts.push(`🃏 ${w.refute} 중`);
    if (p.out) subParts.push(w.out);
    else if (p.pos != null) subParts.push(posLabel(g, p.pos));
    if (p.itemCount) subParts.push(`능력 ${p.itemCount}`);
    if (isOrig(g)) subParts.push(`담당 ${G.THEMES[g.theme].s[p.suspect].split(' ').pop()}`);
    meta.append(el('b', '', p.name + (j === g.me ? ' (나) 📍' : '')), el('small', '', subParts.join(' · ') || '대기 중'));
    li.append(av, meta);
    li.classList.toggle('cur', j === g.turn && ph !== 'over'); li.classList.toggle('ref', ph === 'refute' && sug?.refuter === j);
    li.classList.toggle('out', !!p.out); li.classList.toggle('me', j === g.me);
    if (j === g.me) { li.title = '내 말 찾기'; li.onclick = findMe; }
    return li;
  }));
  const lastE = g.log.filter(e => e.t !== 'roll').at(-1);
  $('#plast').textContent = lastE ? line(g, lastE) : '';
  renderRole(g, my);
}

// ---------- 오리지널: 담당 표 — 내 담당 용의자 + 다른 탐정의 담당(모두 공개 정보). 탐정 번호 = 담당 용의자 번호라 색 점 하나로 판 위 말과 맞춤 ----------
let assignKey = '';
function renderAssign(g: G.View) {
  const box = $('#assignbox');
  box.hidden = !isOrig(g); if (box.hidden) { assignKey = ''; return; }
  const key = `${g.seed}:${g.players.map(p => +p.out).join('')}`; if (key === assignKey) return; assignKey = key;
  const T = G.THEMES[g.theme], dot = (v: number) => { const i = el('i'); i.style.background = COLORS[v]; return i; };
  const me = g.players[g.me], mine = el('div', 'amine');
  mine.append(el('small', '', '내 담당'), dot(me.suspect), el('span', '', T.s[me.suspect]));
  mine.title = '내 담당이 가설에 지목되면 나도 그 방으로 입회해요(다음 차례 바로 가설 가능)';
  const ul = el('ul');
  g.players.forEach((p, j) => {
    if (j === g.me) return;
    const li = el('li', p.out ? 'out' : ''); li.append(dot(p.suspect), el('span', '', `${detName(g, j)} → ${T.s[p.suspect]}`));
    li.title = `${p.name} · 이 용의자를 가설에 넣으면 ${detName(g, j)} 탐정이 내 방으로 입회해요`; ul.append(li);
  });
  box.replaceChildren(mine, ...(ul.childElementCount ? [ul] : []));
}

// ---------- 능력 카드 (보너스칸에서 뽑아 최대 3장 보유, 내 차례에 1장) ----------
const whenKo = (role: G.RoleId, o: boolean) => role === 'field' ? '복도에 멈춘 뒤' : ({ turn: '내 차례', hall: '굴리기 전 · 복도', refute: o ? '반증할 때' : '반박할 때', auto: o ? '결론 보고가 틀리면 자동' : '고발이 틀리면 자동' } as const)[G.ROLES[role].when];
let openItem: number | null = null;
function renderRole(g: G.View, my: boolean) {
  const box = $('#rolebox'), me = g.players[g.me], items = me.items ?? [];
  box.hidden = !g.opts.roles || !!me.out && !items.length;
  if (box.hidden) return;
  const o = isOrig(g), archive = g.archive ?? [];
  box.innerHTML = '';
  const head = el('div', 'rolehead');
  head.append(el('b', '', '🎴 능력 카드'), el('span', 'tag', `${items.length} / ${G.MAX_ITEMS}` + ((me.tap ?? 0) > 0 ? ' · 🎧 도청 설치됨' : '')));
  box.append(head);
  if (!items.length) box.append(el('p', 'sub', `❗ 보너스칸에 멈추면 무작위로 1장 (최대 ${G.MAX_ITEMS}장)`));
  if (openItem != null && !G.canUse(g, g.me, items[openItem], archive.length)) openItem = null;
  const list = el('div', 'items');
  items.forEach((role, k) => {
    const R = G.ROLES[role], ok = my && G.canUse(g, g.me, role, archive.length);
    const it = el('div', 'item' + (ok ? ' usable' : '') + (openItem === k ? ' open' : ''));
    const top = el('button', 'itop'); top.type = 'button'; top.disabled = !ok; top.setAttribute('data-noicon', '');
    const abImg = new Image(); abImg.className = 'ab-thumb'; abImg.src = `/assets/mansion/ab-${role}.webp?v=20261231`; abImg.alt = R.name;
    const meta = el('div', 'ab-meta'); meta.append(el('b', '', R.name), el('small', '', whenKo(role, o)));
    top.append(abImg, meta);
    top.title = G.roleDesc(role, g.opts);
    top.onclick = () => { openItem = openItem === k ? null : k; renderRole(g, my); };
    it.append(top, el('p', 'idesc', G.roleDesc(role, g.opts)));
    if (ok && openItem === k) it.append(itemControls(g, role, o));
    list.append(it);
  });
  box.append(list);
  if (my && me.usedItem) box.append(el('p', 'sub', '이번 차례에는 이미 1장을 냈어요'));
  else if (my && items.some(k => G.canUse(g, g.me, k, archive.length))) box.append(el('p', 'sub', '카드를 눌러 내기 (내 차례에 1장)'));
  box.classList.toggle('usable', my && items.some(k => G.canUse(g, g.me, k, archive.length)));
  const others = g.players.map((p, j) => (j !== g.me && !p.out && p.itemCount ? `${p.name} ${p.itemCount}장` : '')).filter(Boolean);
  if (others.length) box.append(el('p', 'sub known', '다른 사람 능력 카드: ' + others.join(' · ')));
}
function itemControls(g: G.View, role: G.RoleId, o: boolean): HTMLElement {
  const row = el('div', 'abil'), go = (a: G.Action) => { openItem = null; act(a); };
  const sel = (opts: [string, string][]) => { const s = el('select'); for (const [v, t] of opts) s.append(new Option(t, v)); row.append(s); return s; };
  const btn = (label: string, fn: () => void) => { const b = el('button', '', label); b.onclick = fn; row.append(b); };
  const others = g.players.map((p, j) => ({ p, j })).filter(x => x.j !== g.me && !x.p.out);
  const rooms = G.THEMES[g.theme].r.slice(0, g.map.roomCount).map((n, k) => [String(k), n] as [string, string]);
  const me = g.players[g.me];
  if (role === 'chief') {
    const t = sel(others.map(x => [String(x.j), x.p.name])), c = sel([['s', '인물'], ['w', '도구'], ['r', '장소']]);
    btn('🕵️ 심문', () => go({ t: 'ability', card: role, target: +t.value, cat: c.value as G.Kind }));
  } else if (role === 'analyst') {
    const e = sel((g.archive ?? []).map(x => [String(x.id), `${nm(g, x.p)} → ${nm(g, x.to)} (${W(g).refute} 카드)`]));
    btn('🗂️ 열람', () => go({ t: 'ability', card: role, entry: +e.value }));
  } else if (role === 'scout') {
    const r = sel(rooms); btn('🔦 수색', () => go({ t: 'ability', card: role, room: +r.value }));
  } else if (role === 'guide') {
    const r = sel([...rooms, [String(g.map.roomCount), o ? '🗂️ 수사본부 (결론 보고)' : '🗂️ 사건 파일실 (최종 고발)']].filter(([v]) => G.roomPos(+v) !== me.pos) as [string, string][]);
    btn('🗝️ 이동', () => go({ t: 'ability', card: role, room: +r.value }));
  } else if (role === 'field') btn('🚓 추격 — 다시 굴려 이어서 이동', () => go({ t: 'ability', card: role }));
  else if (role === 'tap') btn('🎧 설치하기', () => go({ t: 'ability', card: role }));
  return row;
}

for (const b of document.querySelectorAll<HTMLButtonElement>('#actions > button[data-a]')) b.onclick = () => {
  const a = b.dataset.a as ButtonAction;
  if (a === 'suggest' || a === 'accuse') return openPick(a);
  act({ t: a });
};

// 주사위 버튼: 짧게 탭하면 즉시 굴림, 길게 누르면 힘 조절 게이지(최대 1.2초). 키보드(Enter/R)도 즉시.
const rollBtn = $btn('#actions [data-a=roll]');
let charging: number | null = null, stopRattle = () => {};
function chargeTick() {
  if (charging == null) return;
  const elapsed = performance.now() - charging;
  if (elapsed > 140) { rollBtn.classList.add('charging'); rollBtn.style.setProperty('--p', String(Math.min(1, elapsed / 1200))); }
  requestAnimationFrame(chargeTick);
}
rollBtn.onpointerdown = e => {
  if (rollBtn.disabled || e.button > 0) return;
  rollBtn.setPointerCapture(e.pointerId);
  charging = performance.now(); chargeTick();
  stopRattle = Sound.rattle();
};
rollBtn.onpointerup = () => {
  if (charging == null) return;
  const elapsed = performance.now() - charging;
  myPower = elapsed < 180 ? 0.55 : 0.35 + 0.65 * Math.min(1, elapsed / 1200);
  charging = null; rollBtn.classList.remove('charging'); rollBtn.style.removeProperty('--p'); stopRattle();
  act({ t: 'roll' });
};
rollBtn.onpointercancel = () => { if (charging != null && performance.now() - charging > 80) return rollBtn.onpointerup!(new PointerEvent('pointerup')); stopRattle(); charging = null; rollBtn.classList.remove('charging'); rollBtn.style.removeProperty('--p'); };
rollBtn.oncontextmenu = e => e.preventDefault();
rollBtn.onclick = e => { if (e.detail === 0) { myPower = 0.55; act({ t: 'roll' }); } };

// ---------- 대화상자 (C1: 비주얼 카드 칩 피커 — 라디오 기반이라 접근성·자동화 테스트 모두 호환) ----------
const dlg = $<HTMLDialogElement>('#dlg');
dlg.oncancel = e => { if (dlg.dataset.kind === 'refute') e.preventDefault(); };
function openDlg(kind: string, build: (f: HTMLFormElement) => void) {
  dlg.dataset.kind = kind; dlg.innerHTML = '';
  const f = el('form'); f.method = 'dialog'; build(f); dlg.append(f);
  if (!dlg.open) dlg.showModal();
}
function chipGroupOf(g: G.View, kind: G.Kind, title: string, forbidHand: boolean): { el: HTMLElement; value: () => string } {
  const me = g.players[g.me], wrap = el('div', 'pgrp'), grid = el('div', 'pchips');
  wrap.append(el('div', 'pgrp-title', title), grid);
  let picked = '';
  const cards = G.allCards(g.map)[kind];
  const radios: HTMLInputElement[] = [];
  for (const id of cards) {
    const dis = forbidHand && !!me.hand?.includes(id);
    const lb = el('label', 'pchip');
    const inp = el('input'); inp.type = 'radio'; inp.name = kind; inp.value = id; inp.disabled = dis;
    const tag = noteChipTag(g, id);
    const artUrl = asset(g.theme, id);
    lb.append(inp);
    if (artUrl) {
      const im = new Image(); im.className = 'pthumb' + (kind === 'r' ? '' : ' contain'); im.src = artUrl; im.alt = '';
      lb.append(im);
    }
    lb.append(el('span', 'pname', cn(g, id)));
    if (dis) lb.append(el('span', 'ptag me', '내 카드'));
    else if (tag.text) lb.append(el('span', 'ptag ' + tag.cls, tag.text === '★' ? '★ 유력' : tag.text));
    inp.onchange = () => { if (inp.checked) picked = id; };
    radios.push(inp); grid.append(lb);
  }
  // 유력 후보(★)가 있으면 첫 유력 후보를 기본 선택, 아니면 첫 활성화 항목
  const prefer = radios.find(r => !r.disabled && noteChipTag(g, r.value as G.Card).cls === 'hot') ?? radios.find(r => !r.disabled);
  if (prefer) { prefer.checked = true; picked = prefer.value; }
  return { el: wrap, value: () => picked };
}
function openPick(kind: 'suggest' | 'accuse') {
  const g = S?.game; if (!g) return;
  const me = g.players[g.me];
  const o = isOrig(g), noBluff = kind === 'suggest' && !g.opts.bluff;
  openDlg(kind, f => {
    f.append(el('h2', '', kind === 'suggest' ? (o ? '🔎 가설 · 현장 검증' : '🔎 추리') : (o ? '⚖️ 결론 보고' : '⚖️ 최종 고발')));
    f.append(el('p', 'sub', kind === 'suggest' ? `${o ? '현장' : '장소'}: ${G.THEMES[g.theme].r[G.roomOf(me.pos!)]}`
      : o ? '결론 보고는 단 한 번. 틀리면 수사에서 빠지지만 반증은 끝까지 해요. 맞으면 사건 종결!' : '틀리면 탈락해요. 정답이면 바로 승리!'));
    const s = chipGroupOf(g, 's', '👤 인물 선택', noBluff);
    const w = chipGroupOf(g, 'w', '🗡️ 도구 선택', noBluff);
    const r = kind === 'accuse' ? chipGroupOf(g, 'r', '🚪 장소 선택', false) : null;
    f.append(s.el, w.el); if (r) f.append(r.el);
    if (kind === 'suggest' && noBluff) f.append(el('p', 'sub', '🚫 블러핑 금지 방: 내 손의 카드는 지목할 수 없어요'));
    else if (kind === 'suggest') f.append(el('p', 'sub', '🎭 내 카드를 섞어 블러핑하거나 ★ 유력 후보를 골라 검증하세요'));
    if (kind === 'suggest' && o) f.append(el('p', 'sub', '👣 지목한 용의자에게 담당 탐정이 있으면 그 탐정도 이 방으로 입회해요'));
    const row = el('div', 'row'), ok = el('button', kind === 'accuse' ? 'danger' : '', kind === 'suggest' ? (o ? '검증하기' : '추리하기') : (o ? '보고하기' : '고발하기')), no = el('button', 'ghost', '취소');
    no.value = 'cancel'; row.append(no, ok); f.append(row);
    ok.onclick = e => {
      e.preventDefault();
      act(kind === 'suggest' ? { t: 'suggest', s: s.value(), w: w.value() } : { t: 'accuse', s: s.value(), w: w.value(), r: r!.value() });
      dlg.close();
    };
  });
}
let dlgKey = '';
function renderDialogs(g: G.View) {
  const sug = g.sug;
  if (g.phase === 'refute' && sug && sug.refuter === g.me) {
    const key = 'refute' + g.turnNo + sug.s + sug.w;
    if (dlgKey !== key || !dlg.open) {
      dlgKey = key;
      openDlg('refute', f => {
        const o = isOrig(g);
        f.append(el('h2', '', o ? '🃏 반증' : '🃏 반박'));
        f.append(el('p', 'sub', `${nm(g, sug.p)}의 ${o ? '가설' : '추리'}: ${cn(g, sug.s)} · ${cn(g, sug.w)} · ${cn(g, sug.r)}`));
        f.append(el('p', 'sub', o ? '약속한 대로 — 이 가설과 어긋나는, 당신이 확인한 사실 하나를 보여 주세요. 그 탐정에게만 보여요. 시간이 지나면 자동으로 골라져요.'
          : '추리한 사람에게만 보여 줄 카드 1장을 고르세요. 시간이 지나면 자동으로 골라져요.'));
        const box = el('div', 'cards row-cards');
        for (const c of sug.matches ?? []) { const b = el('button', 'cardbtn'); b.append(factCard(g.theme, g.opts, c)); b.onclick = e => { e.preventDefault(); act({ t: 'show', card: c }); dlg.close(); }; box.append(b); }
        const me = g.players[g.me];
        if (g.opts.roles && me.items?.includes('lawyer')) {
          const b = el('button', 'ghost', '⚖️ 묵비권 카드 내기 — 넘기기 (사용 사실은 공개)');
          b.onclick = e => { e.preventDefault(); act({ t: 'show', silent: true }); dlg.close(); }; box.append(b);
        }
        f.append(box);
      });
    }
    return;
  }
  const env = g.env;
  if (g.phase === 'over' && env) {
    if (dlgKey !== 'over' + g.seed) {
      dlgKey = 'over' + g.seed;
      openDlg('over', f => {
        // 사건 종결 보고서: 결과 도장 + 봉투 속 세 장을 차례로 뒤집어 공개
        const T = G.THEMES[g.theme];
        f.append(el('small', 'ocase', `CASE CLOSED · ${T.name}`), el('span', 'ostamp' + (g.winner === null ? ' cold' : ''), g.winner === null ? '미제' : '해결'));
        f.append(el('h2', '', '사건 종결 보고서'));
        if (!isOrig(g)) f.append(el('p', 'owin', g.winner === null ? '아무도 진실에 닿지 못했습니다.' : g.winner === g.me ? '당신이 사건을 해결했습니다!' : `${nm(g, g.winner)} 님이 사건을 해결했습니다.`));
        else {
          f.append(el('p', 'owin', g.winner === null ? '아무도 진실에 닿지 못했습니다.'
            : g.winner === g.me ? `당신(${detName(g, g.me)} 탐정)이 결론 보고로 사건을 종결했습니다!` : `${detName(g, g.winner)} 탐정(${nm(g, g.winner)})이 사건을 종결했습니다.`));
          const tag = assignLine(g, env); if (tag) f.append(el('p', 'oassign', tag));
        }
        const scene = endingScene(g.theme, env);
        if (scene) f.append(scene); // 그림이 있는 테마: 방·인물·도구를 겹친 결말 장면
        else { // 그림이 없는 테마: 봉투 속 세 장을 차례로 뒤집어 공개
          const box = el('div', 'cards');
          box.classList.add('row-cards', 'ocards');
          (['s', 'w', 'r'] as const).forEach((k, n) => { const c = cardEl(g.theme, env[k]); c.style.animationDelay = `${0.35 + n * 0.45}s`; box.append(c); });
          f.append(box);
          f.append(el('p', 'ofact', `인물은 ${G.cardName(g.theme, env.s)}, 도구는 ${G.cardName(g.theme, env.w)}, 장소는 ${G.cardName(g.theme, env.r)}.`));
        }
        const row = el('div', 'row');
        if (S?.host) { const again = el('button', '', '대기실로'); again.onclick = e => { e.preventDefault(); send({ t: 'again' }); dlg.close(); }; row.append(again); }
        if (FEEDBACK_URL) { const fb = el('a', 'ofb', '이 판은 어땠나요? 피드백 남기기 →'); fb.href = FEEDBACK_URL; fb.target = '_blank'; fb.rel = 'noopener'; f.append(fb); }
        row.append(el('button', 'ghost', '보드 보기')); f.append(row);
      });
    }
    return;
  }
  if (dlg.open && (dlg.dataset.kind === 'refute' || dlg.dataset.kind === 'over')) dlg.close();
  if (dlg.open && g.turn !== g.me) dlg.close();
}

// ---------- 사건 결말 장면: 새 그림 없이 방 그림(배경)·인물 전신(투명)·도구 그림을 겹쳐 모든 조합을 만든다 ----------
const jong = (w: string) => { const c = w.charCodeAt(w.length - 1) - 0xac00; return c >= 0 && c <= 11171 ? c % 28 : 0; }; // 마지막 글자 받침(0 = 없음, 8 = ㄹ)
const josa = (w: string, withB: string, without: string) => w + (jong(w) ? withB : without);
/** 후던잇 오리지널 결말의 담당 한 줄. 범인의 담당이 누구였는지(탈락했어도 담당은 담당) */
function assignLine(g: G.View, env: G.Triple): string {
  const S = G.cardName(g.theme, env.s), j = g.players.findIndex(p => p.suspect === +env.s.slice(1));
  if (j < 0) return `${josa(S, '은', '는')} 아무도 맡지 않은 용의자였다.`;
  if (j === g.winner) return `${detName(g, j)} 탐정은 자신이 담당한 ${josa(S, '을', '를')} 고발했다.`;
  return `${S}의 담당은 ${detName(g, j)} 탐정이었다 — 가장 가까이에서 놓쳤다.`;
}
function endingScene(theme: G.ThemeKey, env: G.Triple): HTMLElement | null {
  const [su, wu, ru] = [asset(theme, env.s), asset(theme, env.w), asset(theme, env.r)];
  if (!su || !wu || !ru) return null;
  const [S, W, R] = [env.s, env.w, env.r].map(c => G.cardName(theme, c));
  const box = el('div', 'oscene'), bg = el('div', 'osc-bg'), sImg = new Image(), wImg = new Image();
  bg.style.backgroundImage = `url(${ru})`; sImg.src = su; sImg.className = 'osc-s'; sImg.alt = S; wImg.src = wu; wImg.className = 'osc-w'; wImg.alt = W;
  const story = el('p', 'osc-story'), hi = (t: string) => el('i', '', t);
  story.append('그날 밤 ', hi(R), '에서,', el('br'), hi(W), (jong(W) === 0 || jong(W) === 8 ? '로' : '으로') + ' 일을 저지른 것은', el('br'), hi(S), (jong(S) ? '이었다.' : '였다.'));
  box.append(bg, el('div', 'osc-shade'), sImg, wImg, el('b', 'osc-title', `${R}의 밤`), story);
  return box;
}

// ---------- 메모지 (N1 봉투 요약 · N2 카드형 보기 · N3 논리 추론 도우미 + 단서 그룹 ?1/?2) ----------
type Mark = '' | '✗' | '✓' | '?';
/** 자동 메모: assist = 확실 + 단서(?k) + 논리 추론 제안, hint = 확실 + 단서(?k), sure = 확실한 것만, off = 전부 직접 */
type AutoMode = 'assist' | 'hint' | 'sure' | 'off';
interface ClueGroup { no: number; id: number; by: number; from: number; cards: [G.Card, G.Card, G.Card] }
interface Memo { cells: Record<string, Mark>; strike: Record<string, boolean>; note: string; auto: boolean | AutoMode; applied: Record<string, 1>; hint?: Record<string, 1> }
const MARKS: Mark[] = ['', '✗', '✓', '?'], FREE = ['x0', 'x1'];
let memo: Memo | null = null, memoKey = '', clueGroups: ClueGroup[] = [];
let memoFilter: 'all' | G.Kind = 'all';
let memoCardView = (() => {
  try {
    const v = localStorage.getItem('wd_memoview');
    if (v === 'card') return true;
    if (v === 'table') return false;
  } catch { /* ignore */ }
  return store.get('wd_memocard', false);
})();
const saveMemo = () => store.set(memoKey, memo);

function computeClueGroups(g: G.View) {
  clueGroups = [];
  let sug: { from: number; cards: [G.Card, G.Card, G.Card] } | null = null;
  for (const e of g.log) {
    if (e.t === 'suggest') sug = { from: e.p, cards: [e.s, e.w, e.r] };
    if (e.t === 'shown' && !e.card && sug) {
      clueGroups.push({ no: clueGroups.length + 1, id: e.id, by: e.p, from: sug.from, cards: sug.cards });
    }
  }
}
function renderMemo(g: G.View) {
  computeClueGroups(g);
  const k = `wd_memo_${S?.code}_${g.seed}`;
  if (memoKey !== k) {
    try { const old = Object.keys(localStorage).filter(x => x.startsWith('wd_memo_') && x !== k); if (old.length > 2) old.slice(0, old.length - 2).forEach(x => localStorage.removeItem(x)); } catch { /* 저장소 없음 */ }
    memoKey = k; memo = store.get<Memo>(k, { cells: {}, strike: {}, note: '', auto: store.get<AutoMode>('wd_automode', 'assist'), applied: {} });
    if (typeof memo.auto === 'boolean') memo.auto = memo.auto ? 'sure' : 'off';
    $<HTMLSelectElement>('#automode').value = memo.auto;
    $in('#note').value = memo.note ?? '';
    hlCards.clear(); $('#cluepop').hidden = true;
    buildMemo(g);
  }
  const M = memo!;
  if (M.auto !== 'off') {
    let ch = false;
    const mark = (card: G.Card, owner: number) => { g.players.forEach((_, j) => (M.cells[`${card}|${j}`] = j === owner ? '✓' : '✗')); M.strike[card] = true; ch = true; };
    for (const c of g.players[g.me].hand ?? []) if (!M.applied['h' + c]) { mark(c, g.me); M.applied['h' + c] = 1; }
    for (const c of g.open) if (!M.applied['o' + c]) { g.players.forEach((_, j) => (M.cells[`${c}|${j}`] = '✗')); M.strike[c] = true; M.applied['o' + c] = 1; ch = true; }
    for (const e of g.log) if (e.t === 'shown' && e.card && !M.applied['s' + e.card]) { mark(e.card, e.p); M.applied['s' + e.card] = 1; }
    g.log.forEach(e => {
      if (e.t !== 'pass') return;
      const key = `p${e.p}|${e.s}${e.w}${e.r}`; if (M.applied[key]) return;
      for (const c of [e.s, e.w, e.r]) if (M.cells[`${c}|${e.p}`] !== '✓') M.cells[`${c}|${e.p}`] = '✗';
      M.applied[key] = 1; ch = true;
    });
    for (const cg of clueGroups) {
      const key = `q${cg.id}`; if (M.applied[key]) continue;
      M.hint ??= {}; for (const c of cg.cards) M.hint[`${c}|${cg.by}`] = 1;
      M.applied[key] = 1; ch = true;
    }
    for (const e of g.log) {
      if (e.t !== 'intel' || !e.card || M.applied['s' + e.card]) continue;
      const owner = e.kind === 'tap' ? e.a : e.from;
      if (owner == null) { g.players.forEach((_, j) => (M.cells[`${e.card}|${j}`] = '✗')); ch = true; }
      else mark(e.card, owner);
      M.applied['s' + e.card] = 1;
    }
    if (ch) saveMemo();
  }
  paintMemo();
}
const memoCols = (g: G.View) => g.players.map((_, k) => (g.me + k) % g.players.length);
function buildMemo(g: G.View) {
  const t = $('#memo'); t.innerHTML = '';
  const head = el('thead'), hr = el('tr'); hr.append(el('th', '', '카드'));
  const cols = memoCols(g);
  for (const j of cols) { const p = g.players[j], th = el('th', j === g.me ? 'mecol' : '', j === g.me ? '나' : p.name); th.title = p.name; hr.append(th); }
  for (const _ of FREE) { const th = el('th', 'free', '·'); th.title = '자유 칸'; hr.append(th); }
  head.append(hr); t.append(head);
  const body = el('tbody'), all = G.allCards(g.map);
  for (const [k, label] of [['s', '인물은?'], ['w', '도구는?'], ['r', '장소는?']] as const) {
    const sec = el('tr', 'sec'); sec.dataset.cat = k; const th = el('th', '', label); th.colSpan = g.players.length + 1 + FREE.length; sec.append(th); body.append(sec);
    for (const c of all[k]) {
      const tr = el('tr'); tr.dataset.card = c; tr.dataset.cat = k; tr.append(el('th', 'rowname', cn(g, c)));
      [...cols, ...FREE].forEach(j => { const td = el('td', j === g.me ? 'mecol' : ''); td.dataset.k = `${c}|${j}`; tr.append(td); });
      body.append(tr);
    }
  }
  t.append(body); paintMemo();
}
function cellClue(card: G.Card, p: number): ClueGroup | undefined {
  return clueGroups.find(cg => cg.by === p && cg.cards.includes(card));
}
function isCandidate(g: G.View, c: G.Card): boolean {
  if (!memo) return true;
  if (memo.strike[c] || g.open.includes(c)) return false;
  return !g.players.some((_, j) => memo!.cells[`${c}|${j}`] === '✓');
}
function renderMemoExtras(g: G.View) {
  if (!memo) return;
  const all = G.allCards(g.map);
  // N1: 상단 봉투 유력 후보 3슬롯
  const sum = $('#memosum'); sum.replaceChildren();
  for (const [k, ic, lb] of [['s', '👤', '범인'], ['w', '🗡️', '도구'], ['r', '🚪', '장소']] as const) {
    const left = all[k].filter(c => isCandidate(g, c));
    const solved = left.length === 1;
    const box = el('div', 'sum-slot' + (solved ? ' solved' : ''));
    box.append(el('small', '', `${ic} ${lb}`), el('b', '', solved ? `★ ${cn(g, left[0])}` : `후보 ${left.length}개`));
    sum.append(box);
  }
  // N3: 논리 추론 어시스트 배너 (assist 모드일 때)
  const lbar = $('#logicbar');
  let ded: { cg: ClueGroup; card: G.Card } | null = null;
  if (memo.auto === 'assist') {
    for (const cg of clueGroups) {
      if (cg.cards.some(c => memo!.cells[`${c}|${cg.by}`] === '✓')) continue;
      const alive = cg.cards.filter(c => memo!.cells[`${c}|${cg.by}`] !== '✗');
      if (alive.length === 1) { ded = { cg, card: alive[0] }; break; }
    }
  }
  lbar.hidden = !ded;
  if (ded) {
    const { cg, card } = ded;
    lbar.replaceChildren();
    const txt = el('div'); txt.append(el('b', '', `💡 추론 발견 (?${cg.no})`), ` ${nm(g, cg.by)} → ${cn(g, card)} 보유 확정!`);
    const apply = el('button', '', '✓ 반영'); apply.type = 'button';
    apply.onclick = () => {
      if (!memo) return;
      g.players.forEach((_, j) => (memo!.cells[`${card}|${j}`] = j === cg.by ? '✓' : '✗'));
      memo.strike[card] = true; saveMemo(); paintMemo(); renderLog(g);
      toast(`${cn(g, card)} = ${nm(g, cg.by)} 보유로 반영했어요`);
    };
    lbar.append(txt, apply);
  }
  // N2: 닉네임 2단 카드형 보기 렌더링 (설정 모달에서 표형/카드형 전환)
  const mc = $('#memocards'), tbl = $('#memo');
  mc.hidden = !memoCardView; tbl.hidden = memoCardView;
  const vh = document.querySelector<HTMLElement>('#memoviewHint');
  if (vh) vh.textContent = memoCardView ? '카드형 · ⚙' : '표형 · ⚙';
  if (!memoCardView) return;
  const cols = memoCols(g), showHints = memo.auto === 'hint' || memo.auto === 'assist';
  mc.replaceChildren();
  for (const [k, label] of [['s', '인물은?'], ['w', '도구는?'], ['r', '장소는?']] as const) {
    if (memoFilter !== 'all' && memoFilter !== k) continue;
    mc.append(el('div', 'mc-sec', label));
    for (const c of all[k]) {
      const struck = !!memo.strike[c], cand = isCandidate(g, c);
      const row = el('div', 'mc-row' + (struck ? ' strike' : '') + (cand && !struck ? ' hot' : '') + (hlCards.has(c) ? ' hl' : ''));
      const left = el('div', 'mc-left');
      left.append(el('i', 'mc-bar k-' + k), el('span', 'mc-name', cn(g, c)));
      left.onclick = () => { memo!.strike[c] = !memo!.strike[c]; saveMemo(); paintMemo(); renderLog(g); };
      const dots = el('div', 'mc-dots');
      for (const j of cols) {
        const key = `${c}|${j}`, v = memo.cells[key] || '';
        const cg = !v && showHints ? cellClue(c, j) : undefined;
        const who = j === g.me ? '나' : nm(g, j);
        const valText = v || (cg ? `?${cg.no}` : '·');
        const b = el('button', 'mc-btn' + (v === '✓' ? ' ok' : v === '✗' ? ' no' : (v === '?' || cg) ? ' q' : ''));
        b.type = 'button'; b.title = `${nm(g, j)} — 눌러서 표시 변경`;
        b.append(el('span', 'mc-who', who), el('b', 'mc-val', valText));
        b.onclick = () => {
          if (cg && !v) {
            const pop = $('#cluepop'); pop.hidden = false;
            pop.textContent = `🔎 단서 ?${cg.no} · ${nm(g, cg.from)}의 추리에서 ${nm(g, cg.by)}가 공개: ${cg.cards.map(x => cn(g, x)).join(' · ')} 중 1장 보유`;
          }
          memo!.cells[key] = MARKS[(MARKS.indexOf(memo!.cells[key] || '') + 1) % MARKS.length];
          saveMemo(); paintMemo(); renderLog(g);
        };
        dots.append(b);
      }
      row.append(left, dots); mc.append(row);
    }
  }
}
function paintMemo() {
  if (!memo || !S?.game) return;
  const g = S.game, showHints = memo.auto === 'hint' || memo.auto === 'assist';
  const hints = showHints ? memo.hint ?? {} : {};
  for (const td of document.querySelectorAll<HTMLElement>('#memo td')) {
    const k = td.dataset.k!, [card, col] = k.split('|');
    const v = memo.cells[k] || '', cg = !v && showHints && /^\d+$/.test(col) ? cellClue(card as G.Card, +col) : undefined;
    const h = !v && (!!cg || !!hints[k]);
    td.textContent = v || (cg ? `?${cg.no}` : h ? '?' : '');
    td.dataset.m = v; td.classList.toggle('hintq', h);
    td.title = cg ? `단서 ?${cg.no}: ${nm(g, cg.by)}가 [${cg.cards.map(x => cn(g, x)).join('·')}] 중 1장 공개` : '';
  }
  for (const tr of document.querySelectorAll<HTMLElement>('#memo tr[data-cat]')) {
    tr.hidden = memoFilter !== 'all' && tr.dataset.cat !== memoFilter;
    const c = tr.dataset.card as G.Card | undefined;
    if (!c) continue;
    tr.classList.toggle('strike', !!memo.strike[c]);
    tr.classList.toggle('hot', isCandidate(g, c));
    tr.classList.toggle('hl', hlCards.has(c));
  }
  renderMemoExtras(g);
}
$('#memo').onclick = e => {
  if (!memo || !S?.game) return;
  const g = S.game, tg = e.target as HTMLElement, td = tg.closest<HTMLElement>('td'), rn = tg.closest<HTMLElement>('.rowname');
  if (td) {
    const k = td.dataset.k!, [card, col] = k.split('|');
    const cg = !memo.cells[k] && /^\d+$/.test(col) ? cellClue(card as G.Card, +col) : undefined;
    if (cg) {
      const pop = $('#cluepop'); pop.hidden = false;
      pop.textContent = `🔎 단서 ?${cg.no} · ${nm(g, cg.from)}의 추리에서 ${nm(g, cg.by)}가 공개: ${cg.cards.map(x => cn(g, x)).join(' · ')} 중 1장 보유`;
    }
    memo.cells[k] = MARKS[(MARKS.indexOf(memo.cells[k] || '') + 1) % MARKS.length];
  }
  else if (rn) { const c = rn.parentElement!.dataset.card!; memo.strike[c] = !memo.strike[c]; }
  else return;
  saveMemo(); paintMemo(); renderLog(g);
};
$('#note').oninput = e => { if (memo) { memo.note = (e.target as HTMLInputElement).value; saveMemo(); } };
$('#automode').onchange = e => {
  const v = (e.target as HTMLSelectElement).value as AutoMode; store.set('wd_automode', v);
  if (memo) { memo.auto = v; saveMemo(); if (S?.game) { renderMemo(S.game); renderLog(S.game); } }
};
for (const b of document.querySelectorAll<HTMLButtonElement>('#memofilter button')) b.onclick = () => {
  memoFilter = b.dataset.mf as 'all' | G.Kind;
  for (const x of document.querySelectorAll('#memofilter button')) x.classList.toggle('on', x === b);
  paintMemo();
};
for (const b of document.querySelectorAll<HTMLButtonElement>('#logfilter button')) b.onclick = () => {
  logFilter = b.dataset.lf as LogFilter;
  for (const x of document.querySelectorAll('#logfilter button')) x.classList.toggle('on', x === b);
  if (S?.game) renderLog(S.game);
};

// ---------- 3-Tier 반응형 워크스페이스 제어 (M3 3단 시트 · 배치 4 어댑티브 스플릿 · 배치 2 테이블탑 독) ----------
const gameEl = $('#game');
const tier3MQ = matchMedia('(min-aspect-ratio: 23/20) and (min-width: 1280px)');
const portMQ = matchMedia('(max-aspect-ratio: 23/20)');
function syncTierDom() {
  const dst = tier3MQ.matches ? $('#rail') : $('#cardsmeta');
  for (const id of ['#assignbox', '#rolebox', '#openrow']) {
    const node = $(id);
    if (node.parentElement !== dst) dst.append(node);
  }
}
tier3MQ.addEventListener('change', syncTierDom);
syncTierDom();

// Tier 1 (M3 3단 연속 시트): 실시간 60fps 드래그 (단수 표기 없음)
let m3Step: 1 | 2 | 3 = 1;
const sheetEl = $('#sheet');
function paintM3Grip(step: 1 | 2 | 3) {
  const lbl = $('#m3grip .m3lbl');
  lbl.textContent = step === 1 ? '▲ 추리 노트 · 내 카드 열기' : step === 2 ? '▲ 끝까지 올려 전체 보기' : '▼ 내려서 보드 보기';
}
function m3Detents() {
  const gh = gameEl.clientHeight || innerHeight;
  const padB = parseFloat(getComputedStyle(sheetEl).paddingBottom) || 6;
  const h1 = Math.max(96, Math.round($('#m3grip').offsetHeight + $('#cmdbox').offsetHeight + padB + 2));
  const wide = innerWidth >= 640;
  const h2 = Math.max(h1 + 150, Math.round(gh * (wide ? 0.48 : 0.55)));
  const h3 = Math.max(h2 + 120, Math.round(gh * (wide ? 0.82 : 0.86)));
  return { h1, h2, h3 };
}
// 1단 시트 높이가 바뀔 때(방 숏컷 칩 등장 등)만 보드 아래 여백(--m3h1)을 맞춰 1단에서는 보드가 가리지 않게
function syncM3Base() {
  if (!portMQ.matches || gameEl.hidden) return;
  gameEl.style.setProperty('--m3h1', m3Detents().h1 + 'px');
}
new ResizeObserver(syncM3Base).observe($('#cmdbox'));
portMQ.addEventListener('change', syncM3Base);
let m3AnimT: ReturnType<typeof setTimeout> | undefined;
function setM3(step: 1 | 2 | 3, animateFrom?: number) {
  clearTimeout(m3AnimT);
  const { h1, h2, h3 } = m3Detents();
  const targetH = step === 1 ? h1 : step === 2 ? h2 : h3;
  const fromH = animateFrom ?? sheetEl.getBoundingClientRect().height;
  m3Step = step;
  paintM3Grip(step);
  if (!portMQ.matches) {
    gameEl.dataset.m3 = String(step); sheetEl.classList.remove('m3drag', 'm3peek'); sheetEl.style.height = '';
    return;
  }
  // 1단으로 내려갈 때도 height: auto로 툭 끊기지 않고 픽셀 높이로 부드럽게 내려간 뒤 정리
  sheetEl.classList.add('m3drag');
  if (step === 1 && fromH > h1 + 8) sheetEl.classList.add('m3peek');
  sheetEl.style.height = `${fromH}px`;
  gameEl.dataset.m3 = String(step);
  void sheetEl.offsetHeight;
  sheetEl.classList.remove('m3drag');
  sheetEl.style.height = `${targetH}px`;
  m3AnimT = setTimeout(() => {
    sheetEl.classList.remove('m3peek');
    if (m3Step === 1) sheetEl.style.height = '';
    else sheetEl.style.height = '';
  }, 380);
}
{
  const handles = [$('#m3grip'), $('#wstabs')];
  let dr: { id: number; y0: number; startH: number; curH: number; lastY: number; lastT: number; vy: number; moved: boolean; h1: number; h2: number; h3: number; fromTabs: boolean } | null = null;
  let raf = 0;
  const onDown = (e: PointerEvent, fromTabs: boolean) => {
    if (!portMQ.matches) return;
    if (fromTabs && (e.target as HTMLElement).closest('button') && m3Step === 1) return;
    clearTimeout(m3AnimT);
    const { h1, h2, h3 } = m3Detents(), startH = sheetEl.getBoundingClientRect().height;
    dr = { id: e.pointerId, y0: e.clientY, startH, curH: startH, lastY: e.clientY, lastT: performance.now(), vy: 0, moved: false, h1, h2, h3, fromTabs };
    if (!fromTabs) (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };
  const onMove = (e: PointerEvent) => {
    if (!dr || e.pointerId !== dr.id) return;
    const dy = e.clientY - dr.y0;
    if (!dr.moved) {
      if (Math.abs(dy) < 6) return;
      dr.moved = true;
      if (dr.fromTabs) $('#wstabs').setPointerCapture(e.pointerId);
      sheetEl.classList.add('m3drag');
    }
    const now = performance.now(), dt = Math.max(1, now - dr.lastT);
    dr.vy = dr.vy * 0.4 + ((e.clientY - dr.lastY) / dt) * 0.6;
    dr.lastY = e.clientY; dr.lastT = now;
    // 끝 지점(h1 아래, h3 위)에서는 부드러운 고무줄 저항감
    const raw = dr.startH - dy;
    dr.curH = raw < dr.h1 ? dr.h1 - (dr.h1 - raw) * 0.22 : raw > dr.h3 ? dr.h3 + (raw - dr.h3) * 0.2 : raw;
    if (!raf) raf = requestAnimationFrame(() => {
      raf = 0; if (!dr) return;
      sheetEl.style.height = `${dr.curH}px`;
      sheetEl.classList.toggle('m3peek', dr.curH > dr.h1 + 16);
      const t12 = dr.h1 + (dr.h2 - dr.h1) * 0.42, t23 = dr.h2 + (dr.h3 - dr.h2) * 0.58;
      const previewStep: 1 | 2 | 3 = dr.curH < t12 ? 1 : dr.curH < t23 ? 2 : 3;
      paintM3Grip(previewStep);
    });
  };
  const onUp = (e: PointerEvent) => {
    if (!dr || e.pointerId !== dr.id) return;
    const d = dr; dr = null;
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    if (!d.moved) {
      if (!d.fromTabs) setM3((m3Step === 3 ? 1 : m3Step + 1) as 1 | 2 | 3);
      return;
    }
    // 손가락을 잠깐이라도 멈췄다 떼면(70ms+) 관성 플릭 무시 → 멈춘 위치 기준 스냅(일정 위치=2/3단, 끝까지=3/3단)
    const vy = performance.now() - d.lastT > 70 ? 0 : d.vy;
    const t12 = d.h1 + (d.h2 - d.h1) * 0.42, t23 = d.h2 + (d.h3 - d.h2) * 0.58;
    let next: 1 | 2 | 3;
    if (vy < -1.35) next = 3;
    else if (vy < -0.45) next = d.curH > d.h2 + (d.h3 - d.h2) * 0.35 ? 3 : 2;
    else if (vy > 1.35) next = 1;
    else if (vy > 0.45) next = d.curH < d.h2 - (d.h2 - d.h1) * 0.35 ? 1 : 2;
    else next = d.curH < t12 ? 1 : d.curH < t23 ? 2 : 3;
    setM3(next, d.curH);
  };
  handles[0].addEventListener('pointerdown', e => onDown(e, false));
  handles[1].addEventListener('pointerdown', e => onDown(e, true));
  for (const h of handles) {
    h.addEventListener('pointermove', onMove);
    h.addEventListener('pointerup', onUp);
    h.addEventListener('pointercancel', onUp);
  }
  $('#m3grip').onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setM3((m3Step === 3 ? 1 : m3Step + 1) as 1 | 2 | 3); } };
}
// 통합 탭 전환 (#wstabs & .dtabs)
function setWorkspaceTab(wt: 'memo' | 'cards' | 'log') {
  gameEl.dataset.wtab = wt;
  if (wt === 'memo' || wt === 'log') gameEl.dataset.ntab = wt;
  for (const b of document.querySelectorAll<HTMLElement>('#wstabs [data-wt]')) b.classList.toggle('on', b.dataset.wt === wt);
  for (const b of document.querySelectorAll<HTMLElement>('.dtabs [data-tab]')) b.classList.toggle('on', b.dataset.tab === gameEl.dataset.ntab);
  if (portMQ.matches && m3Step === 1) setM3(2);
}
for (const b of document.querySelectorAll<HTMLElement>('#wstabs [data-wt]')) b.onclick = () => setWorkspaceTab(b.dataset.wt as 'memo' | 'cards' | 'log');
for (const b of document.querySelectorAll<HTMLElement>('.dtabs [data-tab]')) b.onclick = () => setWorkspaceTab(b.dataset.tab as 'memo' | 'log');

// Tier 2 (어댑티브 스플릿 비율): focus | bal | wide
function setSplit(sp: string) {
  gameEl.dataset.split = sp; store.set('wd_split', sp);
  for (const b of document.querySelectorAll<HTMLElement>('#splitctrl [data-sp]')) b.classList.toggle('on', b.dataset.sp === sp);
}
setSplit(store.get('wd_split', 'bal'));
for (const b of document.querySelectorAll<HTMLElement>('#splitctrl [data-sp]')) b.onclick = () => setSplit(b.dataset.sp!);

// Tier 3 (테이블탑 손패 독 수첩 핀/접기) & 전역 N 단축키 토글
function toggleNotebook() {
  if (tier3MQ.matches) {
    const closed = gameEl.classList.toggle('memo-closed');
    $('#notepin').classList.toggle('on', !closed);
    const sp = $('#notepin span');
    if (sp) sp.textContent = closed ? '노트 열기' : '노트';
  } else if (portMQ.matches) {
    if (m3Step === 1) { setWorkspaceTab('memo'); setM3(2); } else setM3(1);
  } else {
    setWorkspaceTab(gameEl.dataset.wtab === 'memo' ? 'cards' : 'memo');
  }
}
$('#notepin').onclick = toggleNotebook;
$('#closememo').onclick = toggleNotebook;

// ---------- 단축키 (C3: R 굴림 · S 추리 · N 수첩 · Space 턴 종료 · 1~6 방 숏컷 · 화살표+Enter) ----------
addEventListener('keydown', e => {
  if (!S?.game || dlg.open || settingsDlg.open || (e.target as HTMLElement).matches('input,select,textarea')) return;
  const k = e.key.toLowerCase(), click = (a: ButtonAction) => { const b = $btn(`#actions [data-a=${a}]`); if (!b.disabled) b.click(); };
  const dir = ({ ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] } as Record<string, [number, number]>)[e.key];
  if (dir && syncTrail(S.game)) { e.preventDefault(); stepTrail(S.game, ...dir); }
  else if (e.key === 'Enter' && mvTrail.length > 1) { e.preventDefault(); goTrail(); }
  else if (e.key === 'Escape' && mvTrail.length > 1) resetTrail(S.game);
  else if (/^[1-6]$/.test(k) && destList[+k - 1] && S.game.phase === 'move' && S.game.turn === S.game.me) {
    e.preventDefault();
    const d = destList[+k - 1];
    if (view === '3d') act({ t: 'move', to: d.pos }); else pickDest(S.game, d.pos);
  }
  else if (k === 'n') toggleNotebook();
  else if (k === 'r') click('roll');
  else if (k === 's') click('suggest');
  else if (e.code === 'Space' && !$btn('#actions [data-a=end]').disabled) { e.preventDefault(); click('end'); }
  else if (e.key === 'Escape' && portMQ.matches && m3Step > 1) setM3(1);
});

// ---------- 타이머 ----------
setInterval(() => {
  if (S?.stage === 'pick') {
    const left = Math.max(0, pickDeadline - Date.now());
    $('#ptime').textContent = `${Math.floor(left / 60000)}:${String(Math.floor(left / 1000) % 60).padStart(2, '0')}`;
    $<HTMLElement>('#pbar i').style.width = (100 * left / 120000) + '%';
  }
  const bar = $('#bar'), fill = $('#bar i'), ring = $('#turnring'), sring = $('#secsring');
  if (!deadline) {
    $('#secs').textContent = ''; sring.textContent = '--';
    fill.style.width = '0'; ring.style.setProperty('--deg', '0deg'); ring.classList.remove('low');
    return;
  }
  const left = Math.max(0, deadline - Date.now());
  const ratio = Math.max(0, Math.min(1, left / total));
  const sec = Math.ceil(left / 1000);
  fill.style.width = (100 * ratio) + '%';
  bar.classList.toggle('low', left < 5000);
  $('#secs').textContent = sec + 's';
  ring.style.setProperty('--deg', (360 * ratio) + 'deg');
  ring.classList.toggle('low', left < 5000);
  sring.textContent = String(sec);
}, 200);

// ---------- 설정 모달 & 듀얼 테마 (시스템 / 다크 파스텔 차콜+민트 / 라이트 크림+크림슨) ----------
type ThemePref = 'system' | 'dark' | 'light';
const settingsDlg = $<HTMLDialogElement>('#settingsDlg');
const osLightMQ = matchMedia('(prefers-color-scheme: light)');
let themePref: ThemePref = (() => {
  try {
    const v = localStorage.getItem('wd_theme');
    return v === 'dark' || v === 'light' || v === 'system' ? v : 'system';
  } catch { return 'system'; }
})();
function applyThemePref(pref: ThemePref) {
  themePref = pref;
  try { localStorage.setItem('wd_theme', pref); } catch { /* ignore */ }
  const resolved: 'dark' | 'light' = pref === 'system' ? (osLightMQ.matches ? 'light' : 'dark') : pref;
  const metaCS = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
  if (metaCS) metaCS.content = pref === 'system' ? 'light dark' : pref;
  const metaTC = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (metaTC) metaTC.content = resolved === 'light' ? '#f6f1e8' : '#1d2322';
  document.documentElement.dataset.theme = resolved;
}
osLightMQ.addEventListener('change', () => { if (themePref === 'system') applyThemePref('system'); });
applyThemePref(themePref);

function getDiceMode(): 'physics' | 'fast' {
  try { return localStorage.getItem('wd_dicemode') === 'fast' ? 'fast' : 'physics'; } catch { return 'physics'; }
}
function syncSettingsRadios() {
  const check = (name: string, val: string) => {
    const r = settingsDlg.querySelector<HTMLInputElement>(`input[name="${name}"][value="${val}"]`);
    if (r) r.checked = true;
  };
  check('set_theme', themePref);
  check('set_memoview', memoCardView ? 'card' : 'table');
  check('set_bgm', Sound.getMusic());
  check('set_sfx', Sound.isMuted() ? 'off' : 'on');
  check('set_dice', getDiceMode());
}
function openSettings() {
  syncSettingsRadios();
  if (!settingsDlg.open) settingsDlg.showModal();
}
$('#openSettings').onclick = openSettings;
$('#closeSettings').onclick = () => settingsDlg.close();
document.querySelector<HTMLElement>('#memoviewHint')?.addEventListener('click', openSettings);
// closedby="any" 미지원 브라우저 폴백: 배경에서 누르고 뗄 때만 닫힘
let setDownBg = false;
settingsDlg.addEventListener('pointerdown', e => { setDownBg = e.target === settingsDlg; });
settingsDlg.addEventListener('pointerup', e => { if (setDownBg && e.target === settingsDlg) settingsDlg.close(); setDownBg = false; });
settingsDlg.addEventListener('change', e => {
  const inp = e.target as HTMLInputElement;
  if (!inp || inp.type !== 'radio') return;
  if (inp.name === 'set_theme') applyThemePref(inp.value as ThemePref);
  else if (inp.name === 'set_memoview') {
    memoCardView = inp.value === 'card';
    try { localStorage.setItem('wd_memoview', inp.value); } catch { /* ignore */ }
    store.set('wd_memocard', memoCardView);
    paintMemo();
  } else if (inp.name === 'set_bgm') {
    Sound.setMusic(inp.value as Sound.MusicMode); Sound.unlock(); paintMusic();
  } else if (inp.name === 'set_sfx') {
    Sound.setMuted(inp.value === 'off'); Sound.unlock(); paintMute();
  } else if (inp.name === 'set_dice') {
    try { localStorage.setItem('wd_dicemode', inp.value); } catch { /* ignore */ }
  }
});

// 소리: 첫 탭/클릭에서 오디오를 깨워 둬야 남이 던진 주사위 소리도 들린다
// iOS는 touchend/click에서만 오디오를 열 수 있어서 여러 이벤트로, 열릴 때까지 계속 시도
for (const ev of ['pointerdown', 'pointerup', 'touchend', 'click', 'keydown']) {
  const h = () => { Sound.unlock(); if (Sound.isRunning()) removeEventListener(ev, h, true); };
  addEventListener(ev, h, { capture: true, passive: true });
}
const muteBtn = $btn('#mute');
// 헤더 아이콘: 이모지 대신 직접 그린 선 아이콘(색은 글자색을 따라감 → 켜짐 금색, 꺼짐 흐린 회갈색)
const svg = (d: string) => `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const SPEAKER = '<path d="M4 9.5h3.2L12 5.5v13l-4.8-4H4z" fill="currentColor" fill-opacity=".18"/>';
const ICON = {
  soundOn: svg(SPEAKER + '<path d="M15.6 9.2a4 4 0 0 1 0 5.6"/><path d="M18.2 6.6a7.6 7.6 0 0 1 0 10.8"/>'),
  soundOff: svg(SPEAKER + '<path d="M16 9.5l5 5M21 9.5l-5 5"/>'),
  musicOn: svg('<path d="M9 17.5V6.2l10-2.2v11.3"/><path d="M9 9.2l10-2.2"/><circle cx="6.8" cy="17.5" r="2.3" fill="currentColor" fill-opacity=".18"/><circle cx="16.8" cy="15.3" r="2.3" fill="currentColor" fill-opacity=".18"/>'),
  musicOff: svg('<path d="M9 17.5V6.2l10-2.2v11.3"/><path d="M9 9.2l10-2.2"/><circle cx="6.8" cy="17.5" r="2.3"/><circle cx="16.8" cy="15.3" r="2.3"/><path d="M3.5 3.5l17 17"/>'),
};
const paintMute = () => { const m = Sound.isMuted(); muteBtn.innerHTML = m ? ICON.soundOff : ICON.soundOn; muteBtn.title = m ? '효과음 켜기' : '효과음 끄기'; muteBtn.setAttribute('aria-label', muteBtn.title); muteBtn.classList.toggle('off', m); };
muteBtn.onclick = () => { Sound.setMuted(!Sound.isMuted()); Sound.unlock(); paintMute(); };
paintMute();
// 배경음악 순환 (기본 BGM → One Final Candle → 끄기)
const musicBtn = $btn('#music');
const MUSIC_ORDER: Sound.MusicMode[] = ['on', 'candle', 'off'];
const paintMusic = () => {
  const m = Sound.getMusic();
  const label = m === 'on' ? '배경음악: 기본 BGM (누르면 One Final Candle)' : m === 'candle' ? '배경음악: One Final Candle (누르면 끄기)' : '배경음악 꺼짐 (누르면 켜기)';
  musicBtn.innerHTML = m === 'off' ? ICON.musicOff : m === 'candle' ? `${ICON.musicOn}<span style="font-size:10px;margin-left:3px;font-weight:800">2</span>` : `${ICON.musicOn}<span style="font-size:10px;margin-left:3px;font-weight:800">1</span>`;
  musicBtn.title = label; musicBtn.setAttribute('aria-label', label); musicBtn.classList.toggle('off', m === 'off');
};
musicBtn.onclick = () => {
  const next = MUSIC_ORDER[(MUSIC_ORDER.indexOf(Sound.getMusic()) + 1) % MUSIC_ORDER.length];
  Sound.setMusic(next); Sound.unlock(); paintMusic();
};
paintMusic();

$btn('#create').disabled = $btn('#join').disabled = $btn('#practice').disabled = true;
render();
startIcons(); // 화면 글자 속 이모지 → 직접 그린 선 아이콘
startFancySelects(); // PC 선택 목록 → 게임 그림체 목록
connect();
// 텍스처 목록이 오면 보드를 다시 그림(목록 전에 그려졌으면 단색이었으므로)
// 맵 선택·대기실 미리보기와 맵 카드도 텍스처가 준비되면 다시 그림
const redrawPreviews = () => {
  if (!$('#createbox').hidden) refreshCreatePreview();
  if (!$('#wait').hidden && S) { $('#w_prev').dataset.k = ''; renderWait(S); }
};
onTexReady(redrawPreviews);
// ---------- 메인화면: 비주얼 노벨 키아트 & 8인 호버 전환 + 커서 패럴랙스 ----------
const VN_CAST: { room: number; quote: string }[] = [
  { room: 0, quote: '“이 저택에 비밀이 없는 방은 없습니다.”' },
  { room: 7, quote: '“정말 제가 범인이라고 생각하세요?”' },
  { room: 1, quote: '“가장 그럴듯한 알리바이가 제일 수상한 법이죠.”' },
  { room: 8, quote: '“사인은 명확해요. 문제는 ‘누가’냐는 거지.”' },
  { room: 5, quote: '“기록은 거짓말을 안 해. 사람이 숨길 뿐.”' },
  { room: 4, quote: '“아무것도 못 봤다고… 다들 그렇게 말하더군요.”' },
  { room: 3, quote: '“그 밤, 주방에 들어온 건 저 혼자가 아니었어요.”' },
  { room: 6, quote: '“저택 밖으로 나간 마차는 단 한 대도 없었습니다.”' },
];
let lobbyInitDone = false;
function initLobbyShowcase() {
  if (lobbyInitDone) return;
  lobbyInitDone = true;
  const lobby = $('#lobby'), bgStage = $('#vnBgStage'), portrait = $<HTMLImageElement>('#vnPortrait');
  const capMeta = $('#vnCapMeta'), capName = $('#vnCapName'), capQuote = $('#vnCapQuote'), dotsHost = $('#vnDots');
  const T = G.THEMES.mansion;
  let active = 1, paused = false, swapT: ReturnType<typeof setTimeout> | undefined;

  const dots: HTMLButtonElement[] = [];
  const showSuspect = (idx: number, instant = false) => {
    active = ((idx % VN_CAST.length) + VN_CAST.length) % VN_CAST.length;
    const c = VN_CAST[active];
    const sUrl = asset('mansion', 's' + active) ?? `/assets/mansion/s${active}.webp?v=20261231`;
    const rUrl = asset('mansion', 'r' + c.room) ?? `/assets/mansion/r${c.room}.webp?v=20261231`;
    dots.forEach((d, i) => { d.classList.toggle('on', i === active); d.setAttribute('aria-selected', String(i === active)); });
    bgStage.style.backgroundImage = `url('${rUrl}')`;
    capMeta.textContent = `SUSPECT NO.0${active + 1} · ${T.r[c.room]}`;
    capName.textContent = T.s[active];
    capQuote.textContent = c.quote;
    clearTimeout(swapT);
    if (instant || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      portrait.src = sUrl; portrait.alt = T.s[active]; portrait.classList.remove('swap');
    } else {
      portrait.classList.add('swap');
      swapT = setTimeout(() => { portrait.src = sUrl; portrait.alt = T.s[active]; portrait.classList.remove('swap'); }, 110);
    }
  };

  VN_CAST.forEach((_, idx) => {
    const b = el('button', 'vn-dot'); b.type = 'button'; b.setAttribute('role', 'tab'); b.setAttribute('data-noicon', '');
    b.title = T.s[idx]; b.setAttribute('aria-label', T.s[idx]);
    const im = new Image(); im.src = asset('mansion', 's' + idx) ?? `/assets/mansion/s${idx}.webp?v=20261231`; im.alt = '';
    b.append(im);
    b.onmouseenter = () => { paused = true; if (active !== idx) showSuspect(idx); };
    b.onclick = () => { paused = true; showSuspect(idx); };
    dots.push(b); dotsHost.append(b);
  });
  dotsHost.onmouseleave = () => { paused = false; };

  if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
    lobby.addEventListener('pointermove', e => {
      if (e.pointerType !== 'mouse' || lobby.hidden) return;
      const r = lobby.getBoundingClientRect();
      const nx = (e.clientX - r.left) / Math.max(1, r.width);
      const ny = (e.clientY - r.top) / Math.max(1, r.height);
      lobby.style.setProperty('--mx', (nx * 100).toFixed(1) + '%');
      lobby.style.setProperty('--my', (ny * 100).toFixed(1) + '%');
      bgStage.style.transform = `translate3d(${((0.5 - nx) * 14).toFixed(1)}px, ${((0.5 - ny) * 10).toFixed(1)}px, 0) scale(1.03)`;
    });
    setInterval(() => {
      if (!lobby.hidden && !paused && document.activeElement?.tagName !== 'INPUT') showSuspect(active + 1);
    }, 5500);
  }
  showSuspect(1, true);
}
loadTexManifest().then(() => {
  initLobbyShowcase();
  boardKey = ''; b3?.rebuild(); if (S?.game) render();
  for (const b of document.querySelectorAll<HTMLElement>('#c_themes .tcard')) { // 맵 카드 배경 = 그 맵의 복도 바닥
    const u = floorTex(b.dataset.k!, 'hall'); if (u) Object.assign(b.style, { backgroundImage: `linear-gradient(90deg,#000c,#0006), url(${u})`, backgroundSize: 'auto, 96px' });
  }
  redrawPreviews();
});
