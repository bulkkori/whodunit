// 게임 시작 연출: ① 인물·도구·장소 더미를 뒷면으로 섞기 ② 한 장씩 뽑아 사건 봉투에 봉인
// ③ 남은 카드를 모아 섞어 모두에게 같은 장수로 나눠 주기 ④ 남는 카드는 앞면으로 공개 ⑤ 특수 능력 카드 안내.
// 약 12.5초(서버 INTRO_MS와 맞춤), 건너뛰기 가능. PC·모바일 겹침 0% 반응형 배치 + 커스텀 아트워크 적용.
import * as G from '../shared/game.ts';
import { COLORS, backEl, asset, factCard } from './art.ts';
import { riffle, flick, step as tap } from './sound.ts';

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/** 시작 연출. host = 방장이면 건너뛰기 버튼이 '모두 건너뛰기'(onSkipAll로 서버에 알림). 돌려주는 함수 = 연출을 바로 닫기(방장이 건너뛰었을 때) */
export function playIntro(g: G.View, onDone: () => void, host = false, onSkipAll: () => void = () => {}): () => void {
  const T = G.THEMES[g.theme], ov = document.createElement('div');
  ov.id = 'intro';
  const orig = G.isOriginal(g.opts);
  const bgUrl = asset(g.theme, 'r7') ?? asset(g.theme, 'r0') ?? '/assets/mansion/r7.webp?v=20261231';
  const envUrl = asset(g.theme, 'envelope');
  ov.innerHTML = `
    <div class="ibg" style="background-image:url('${bgUrl}')"></div>
    <div class="iveil"></div>
    <div class="ititle">
      <small>CASE FILE · ${T.name}</small>
      <b>사건 발생</b>
      <span id="istep">${orig ? '사건 개요' : '카드를 섞는 중…'}</span>
    </div>
    <button class="ghost iskip" type="button">${host ? '모두 건너뛰기 ⏭' : '건너뛰기 ⏭'}</button>
    <div class="ienv${envUrl ? ' has-art' : ''}" data-noicon>
      ${envUrl
        ? `<img class="env-art" src="${envUrl}" alt="사건 봉투">`
        : `<span class="flap"></span><i>CONFIDENTIAL</i>`}
      <span class="wax-seal" aria-hidden="true"><img src="/assets/mansion/ico-accuse.webp?v=20261231" alt=""></span>
    </div>
    <div class="iopen"></div>
    <div class="iseats"></div>`;
  document.body.append(ov);

  let alive = true;
  const finish = () => {
    if (!alive) return;
    alive = false;
    ov.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 320 }).finished.finally(() => { ov.remove(); onDone(); });
  };
  const skip = ov.querySelector('.iskip') as HTMLElement;
  skip.onclick = () => { if (host) onSkipAll(); finish(); };
  if (host) skip.title = '방장이 건너뛰면 모두의 화면에서 함께 넘어가요';
  const step = (t: string) => {
    const el = ov.querySelector('#istep') as HTMLElement;
    el.textContent = t;
    el.animate([{ opacity: 0.35, transform: 'translateY(4px)' }, { opacity: 1, transform: 'none' }], { duration: 240, easing: 'ease-out' });
  };

  const W = () => ov.clientWidth, H = () => ov.clientHeight;
  const put = (el: HTMLElement, x: number, y: number) => { el.style.left = x + 'px'; el.style.top = y + 'px'; ov.append(el); return el; };
  const fly = (el: HTMLElement, x: number, y: number, ms: number, extra: Keyframe = {}) => {
    const r0 = { x: parseFloat(el.style.left), y: parseFloat(el.style.top) };
    const a = el.animate(
      [{ transform: 'translate(0,0)' }, { transform: `translate(${x - r0.x}px, ${y - r0.y}px)`, ...extra }],
      { duration: ms, easing: 'cubic-bezier(.22,.8,.28,1)', fill: 'forwards' }
    );
    return a.finished.then(() => { el.style.left = x + 'px'; el.style.top = y + 'px'; a.cancel(); });
  };

  // 하단 참가자 칩
  const seatsBox = ov.querySelector('.iseats') as HTMLElement, counts: HTMLElement[] = [];
  g.players.forEach((p, j) => {
    const s = document.createElement('div');
    s.className = 'iseat' + (j === g.me ? ' me' : '');
    s.innerHTML = `<i style="background:${COLORS[p.suspect]}"></i><span></span><b>0</b>`;
    (s.querySelector('span') as HTMLElement).textContent = j === g.me ? '나' : p.name;
    seatsBox.append(s);
    counts.push(s.querySelector('b') as HTMLElement);
  });

  (async () => {
    await sleep(60);
    // ①(오리지널) 사건 개요
    if (orig) {
      const p = document.createElement('p');
      p.className = 'icasecard';
      p.append(G.caseLine(g.theme, g.seed), document.createElement('br'), document.createElement('br'), '수사가 막히자 본부는 외부 탐정들을 소집했다.');
      ov.append(p);
      await p.animate([{ opacity: 0, transform: 'translate(-50%,-42%)' }, { opacity: 1, transform: 'translate(-50%,-50%)' }], { duration: 480, easing: 'ease-out' }).finished;
      await sleep(1850);
      if (!alive) return;
      await p.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 280, fill: 'forwards' }).finished;
      p.remove();
      step('카드를 섞는 중…');
    }

    const all = G.allCards(g.map), piles: HTMLElement[][] = [];
    const w = W(), h = H();
    // 겹침 0% 보장: 세 더미 간 여백과 화면 좌우 안전 마진(18px)을 기준으로 카드 폭 계산
    const CW = Math.round(Math.max(64, Math.min(118, (w - 84) / 3.45, h * 0.145)));
    const CH = Math.round(CW * 1.4);
    ov.style.setProperty('--icw', CW + 'px');
    const spread = Math.min(w * 0.27, Math.max(CW + 22, (w - CW - 44) / 2));
    const px = [w * 0.5 - spread, w * 0.5, w * 0.5 + spread];
    const py = h * 0.55;

    (['s', 'w', 'r'] as const).forEach((k, n) => {
      const lab = document.createElement('div');
      lab.className = 'ilab';
      lab.textContent = ({ s: '인물', w: '도구', r: '장소' })[k];
      put(lab, px[n] - CW / 2, py + CH / 2 + 12);
      piles.push(all[k].slice(0, 6).map((_, m) => put(backEl(g.theme), px[n] - CW / 2 + m * 1.2, py - CH / 2 - m * 1.2)));
    });

    // ① 섞기 (리플 스윙)
    for (let round = 0; round < 3 && alive; round++) {
      riffle(0.38);
      await Promise.all(piles.flat().map((c, m) => c.animate([
        { transform: 'translate(0,0) rotate(0)' },
        { transform: `translate(${(m % 2 ? 1 : -1) * (12 + Math.random() * 8)}px, ${-5 + Math.random() * 10}px) rotate(${(m % 2 ? 1 : -1) * 7}deg)` },
        { transform: 'translate(0,0) rotate(0)' },
      ], { duration: 400, easing: 'ease-in-out' }).finished));
    }
    if (!alive) return;

    // ② 사건 봉투로 한 장씩 봉인
    step('인물 · 도구 · 장소 한 장씩 사건 봉투에 봉인');
    const env = ov.querySelector('.ienv') as HTMLElement;
    const er = env.getBoundingClientRect(), orr = ov.getBoundingClientRect();
    const ex = er.left - orr.left + er.width / 2 - CW / 2;
    const ey = er.top - orr.top + er.height / 2 - CH / 2;
    for (const pile of piles) {
      const c = pile.pop()!;
      flick();
      await fly(c, ex, ey, 400, {
        transform: `translate(${ex - parseFloat(c.style.left)}px, ${ey - parseFloat(c.style.top)}px) scale(.38) rotate(8deg)`,
        opacity: 0.2,
      });
      c.remove();
      if (!alive) return;
    }
    env.classList.add('sealed');
    tap(true);
    await sleep(520);
    if (!alive) return;

    // ②-1 오리지널: 수사본부 게시판 — 담당 용의자 배정
    if (G.isOriginal(g.opts)) {
      step('수사본부 게시판 — 담당 용의자 배정');
      const D = G.DETECTIVES[g.theme], me = g.players[g.me];
      const art = asset(g.theme, 's' + me.suspect), dArt = asset(g.theme, 'd' + me.suspect);
      const card = document.createElement('div');
      card.className = 'irole assign';
      card.innerHTML = `<small>수사본부 게시판 · 담당 배정</small>
        <div class="aface" style="--c:${COLORS[me.suspect]}">${art ? `<img src="${art}" alt="">` : `<span>${T.s[me.suspect].split(' ').pop()![0]}</span>`}</div>
        <b>${T.s[me.suspect]}</b><p>${dArt ? `<img class="adimg" src="${dArt}" alt="" style="--c:${COLORS[me.suspect]}">` : ''}탐정 <strong>${D[me.suspect].name}</strong>(나)의 담당 용의자<br><span class="asub">담당은 조사를 맡긴다는 뜻일 뿐, 결백의 보증이 아니다</span></p>
        <ul class="aothers"></ul>
        <ol class="aterms"><li><b>입회</b>검증에 담당 용의자가 불려 가면 담당 탐정도 입회</li><li><b>반증</b>가설과 어긋나는 사실 하나를 그 탐정에게만</li><li><b>보고</b>결론 보고는 단 한 번 · 틀려도 반증은 계속</li></ol><em>배정</em>`;
      const ul = card.querySelector('.aothers') as HTMLElement;
      g.players.forEach((p, j) => {
        if (j === g.me) return;
        const li = document.createElement('li');
        li.innerHTML = `<i style="background:${COLORS[p.suspect]}"></i><span></span>`;
        (li.querySelector('span') as HTMLElement).textContent = `${D[p.suspect].name} → ${T.s[p.suspect]}`;
        ul.append(li);
      });
      ov.append(card);
      flick();
      await card.animate([
        { transform: 'translate(-50%,-50%) perspective(900px) rotateY(70deg) scale(.84)', opacity: 0 },
        { transform: 'translate(-50%,-50%) perspective(900px) rotateY(0) scale(1)', opacity: 1 },
      ], { duration: 460, easing: 'cubic-bezier(.22,1.15,.36,1)' }).finished;
      await sleep(340);
      if (!alive) return;
      card.classList.add('stamped');
      tap(true);
      await sleep(4400);
      if (!alive) return;
      await card.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 280, fill: 'forwards' }).finished;
      card.remove();
    }

    // ③ 모아서 섞고 나눠 주기
    step(orig ? '첫날 밤, 탐정들이 각자 확인한 것들' : '남은 카드를 모아 섞어서 나눠 줍니다');
    ov.querySelectorAll('.ilab').forEach(l => l.remove());
    const rest = piles.flat(), cx = w / 2 - CW / 2, cy = py - CH / 2;
    await Promise.all(rest.map((c, m) => fly(c, cx + (m % 4), cy - (m % 6), 420)));
    riffle(0.46);
    await Promise.all(rest.map((c, m) => c.animate([
      { transform: 'rotate(0)' },
      { transform: `rotate(${m % 2 ? 10 : -10}deg)` },
      { transform: 'rotate(0)' },
    ], { duration: 460 }).finished));
    if (!alive) return;

    const per = g.players[0].handCount, n = g.players.length, total = per * n;
    const gap = Math.min(115, 2500 / Math.max(total, 1));
    const seatEls = [...seatsBox.children] as HTMLElement[];
    for (let k = 0; k < total && alive; k++) {
      const j = k % n, sr = seatEls[j].getBoundingClientRect();
      const c = put(backEl(g.theme, 'mini'), cx + CW / 4, cy + CH / 4);
      flick();
      void fly(c, sr.left - orr.left + sr.width / 2 - CW / 4, sr.top - orr.top - CH / 3, 360).then(() => {
        c.remove();
        counts[j].textContent = String(+counts[j].textContent! + 1);
        seatEls[j].classList.remove('deal-pop');
        void seatEls[j].offsetWidth;
        seatEls[j].classList.add('deal-pop');
      });
      await sleep(gap);
    }
    rest.forEach(c => c.remove());
    await sleep(380);
    if (!alive) return;

    // ④ 남는 카드는 앞면으로 공개
    if (g.open.length) {
      step(orig ? '본부 회의에서 공유된 사실 — 봉투에 없는 카드입니다' : '나누고 남은 카드는 모두에게 공개 — 봉투에 없는 카드입니다');
      const box = ov.querySelector('.iopen') as HTMLElement;
      box.classList.add('on');
      for (const c of g.open) {
        flick();
        const e = factCard(g.theme, g.opts, c, '', true);
        e.animate([{ transform: 'perspective(600px) rotateY(90deg) scale(.85)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 400, easing: 'ease-out' });
        box.append(e);
        await sleep(280);
      }
      await sleep(680);
    }

    // ⑤ 특수 능력 카드 안내 (커스텀 8종 아트워크 갤러리 + 보너스칸 아이콘 + 도장 연출)
    if (g.opts.roles) {
      step('특수 능력 카드');
      const open = ov.querySelector('.iopen') as HTMLElement;
      if (open.childElementCount) await open.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 280, fill: 'forwards' }).finished;
      const card = document.createElement('div');
      card.className = 'irole ab-dossier';
      card.setAttribute('data-noicon', '');
      const thumbs = G.ROLE_IDS.map(rid => `
        <div class="ab-mini">
          <img src="/assets/mansion/ab-${rid}.webp?v=20261231" alt="${G.ROLES[rid].name}">
          <span>${G.ROLES[rid].name}</span>
        </div>`).join('');
      card.innerHTML = `
        <div class="ab-head">
          <img class="ab-emblem" src="/assets/mansion/ico-bonus.webp?v=20261231" alt="">
          <div>
            <small>SPECIAL ABILITIES · BONUS TILE</small>
            <b>특수 능력 카드</b>
          </div>
        </div>
        <p>보너스칸에 멈추면 아래 ${G.ROLE_IDS.length}종 중 1장을 무작위로 뽑습니다.<br>최대 ${G.MAX_ITEMS}장 보유 · 내 차례에 1장씩 사용할 수 있어요.</p>
        <div class="ab-grid">${thumbs}</div>
        <em>안내</em>`;
      ov.append(card);
      flick();
      await card.animate([
        { transform: 'translate(-50%,-50%) perspective(900px) rotateY(65deg) scale(.84)', opacity: 0 },
        { transform: 'translate(-50%,-50%) perspective(900px) rotateY(0) scale(1)', opacity: 1 },
      ], { duration: 480, easing: 'cubic-bezier(.22,1.15,.36,1)' }).finished;
      await sleep(320);
      if (!alive) return;
      card.classList.add('stamped');
      tap(true);
      await sleep(4200);
    }
    finish();
  })();

  return finish;
}
