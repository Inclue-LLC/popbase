/*
 * 3D 店内（アバターで歩けるバーチャルポップアップ）
 * --------------------------------------------------
 * room.js     店内の組み立て（壁・棚・テーブル・レジ・出口）
 * avatars.js  アバター（キャラクターの絵を立体の板にしたもの）
 * controls.js キーボード・スティック・ドラッグ・タップ
 * 同時接続（他のお客さんのアバター）は、入店の手続きと同じ接続（js/visit.js の window.Visit）を使う
 */
import * as THREE from '../../vendor/three.module.min.js';
import { buildRoom, disposeRoom } from './room.js';
import { Avatar, EMOTES } from './avatars.js';
import { Controls } from './controls.js';

const $ = (s, r = document) => r.querySelector(s);
const saved = {
  get(k, d) { try { const v = localStorage.getItem(`haneul:${k}`); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(`haneul:${k}`, JSON.stringify(v)); } catch { /* noop */ } },
};

const SPEED = 2.8;
const RADIUS = 0.32;
const BOUND = 6.65;
const SPAWN = new THREE.Vector3(0, 0, 3.4);
const NEAR = 1.45;
// クリック（タップ）1回で歩く距離（m）。遠くをクリックしても、この距離だけ進んで止まる
const CLICK_STEP = 3;

async function main() {
  await window.AppReady;
  // 管理画面の「入口の画面」プレビューでは店内は使わない
  if (new URLSearchParams(location.search).has('entrance-preview')) return;
  const root = $('#world');
  const labelsEl = $('#worldLabels');

  /* ---------- レンダラー ---------- */
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  } catch {
    $('#worldFallback').hidden = false;
    return;
  }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
  renderer.domElement.className = 'world-canvas';
  root.prepend(renderer.domElement);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 60);
  const raycaster = new THREE.Raycaster();

  function resize() {
    const w = root.clientWidth;
    const h = root.clientHeight;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  new ResizeObserver(resize).observe(root);
  resize();

  // 看板の文字に丸ゴシックを使うため、フォントの読み込みを少し待つ
  try {
    await window.HaneulEvent.fontReady();
  } catch { /* noop */ }

  /* ---------- 店内（テーマ） ---------- */
  let room = null;
  let themeKey = window.SHOP.theme;
  let building = Promise.resolve();
  function setTheme(key) {
    themeKey = window.applyThemeMeta(key);
    building = building.then(async () => {
      const built = await buildRoom(window.THEMES[themeKey]);
      if (room) { scene.remove(room.group); disposeRoom(room.group); }
      room = built;
      scene.add(room.group);
      scene.background = new THREE.Color(window.THEMES[themeKey].ceiling);
      root.dataset.ready = 'true';
    });
    return building;
  }
  await setTheme(new URLSearchParams(location.search).get('theme') || themeKey);

  const themeSel = $('#themeSelect');
  if (window.ShopifyData?.enabled || window.SHOP.theme === 'event') {
    $('.theme-switch').hidden = true; // 店内管理画面（/admin）で公開した内装に従う
  } else {
    themeSel.innerHTML = Object.entries(window.THEMES).map(([id, t]) => `<option value="${id}">${t.name}（${t.title}）</option>`).join('');
    themeSel.value = themeKey;
    themeSel.addEventListener('change', () => {
      setTheme(themeSel.value);
      try { const u = new URL(location.href); u.searchParams.set('theme', themeSel.value); history.replaceState(null, '', u); } catch { /* noop */ }
    });
  }

  /* ---------- 自分のアバター ---------- */
  let look = saved.get('look', null);
  // 前に選んだアバターが管理画面で外されていたら、最初のアバターに替える
  if (look && !window.AVATARS.some((a) => a.id === look.avatar)) look = { avatar: window.AVATARS[0].id };
  const self = new Avatar({ avatar: look?.avatar || window.AVATARS[0].id, isSelf: true, labelsEl });
  self.group.position.copy(SPAWN);
  scene.add(self.group);

  /* ---------- 他のお客さん（入店の手続きと同じ接続 window.Visit を使う） ---------- */
  const Visit = window.Visit;
  const peers = new Map();
  let netState = 'connecting';
  const statusEl = $('#netStatus');
  function setStatus(s = netState) {
    netState = s;
    statusEl.dataset.state = s;
    statusEl.textContent = s === 'online' ? `店内 ${peers.size + 1} 人`
      : s === 'connecting' ? '接続しています…' : 'ひとりで見ています';
  }
  function addPeer(p) {
    if (peers.has(p.id)) return;
    const a = new Avatar({ avatar: p.avatar, labelsEl });
    a.group.position.set(p.x, 0, p.z);
    a.setTarget(p.x, p.z, p.m);
    scene.add(a.group);
    peers.set(p.id, a);
  }
  function removePeer(id) {
    const a = peers.get(id);
    if (!a) return;
    scene.remove(a.group);
    a.dispose();
    peers.delete(id);
  }
  const clearPeers = () => { for (const id of [...peers.keys()]) removePeer(id); };
  Visit.on('status', (s) => setStatus(s === 'online' && Visit.state !== 'inside' ? 'connecting' : s));
  Visit.on('message', (m) => {
    if (m.t === 'welcome') { clearPeers(); m.peers.forEach(addPeer); }
    else if (m.t === 'join') addPeer(m.peer);
    else if (m.t === 'leave') removePeer(m.id);
    else if (m.t === 'move') peers.get(m.id)?.setTarget(m.x, m.z, m.m);
    else if (m.t === 'emote') peers.get(m.id)?.emote(m.e);
    else if (m.t === 'look') peers.get(m.id)?.setLook(m.avatar);
    else if (m.t === 'reset') clearPeers();
    if (m.t !== 'move') setStatus(Visit.state === 'inside' ? 'online' : netState);
  });
  // 入店できたら（再接続のときも）、自分のアバターで店内に現れる
  function tryJoin() {
    if (Visit.state !== 'inside') return;
    const p = self.group.position;
    Visit.send({ t: 'join', avatar: self.avatar, x: p.x, z: p.z });
  }
  // 入口でアバターを選んだとき（js/app.js から）
  document.addEventListener('haneul:look', (e) => {
    look = { avatar: e.detail.avatar };
    self.setLook(look.avatar);
    resetView(); // 入店するたびに、最初と同じ位置・向き（奥の壁の方）から
    tryJoin();
  });
  /** 入口の位置に戻し、向き・カメラも最初と同じにする（退店・時間切れ・再入店のとき） */
  function resetView() {
    self.group.position.copy(SPAWN);
    walkTarget = null;
    controls.yaw = 0;
    controls.pitch = 0.22;
    controls.distance = 3.6;
    first = true; // カメラを動かさずに、すぐ最初の位置へ
  }
  Visit.on('admitted', (info) => { if (info.offline) setStatus('offline'); tryJoin(); });
  Visit.on('resumed', tryJoin);
  Visit.on('timeout', () => { clearPeers(); setStatus('offline'); resetView(); });
  Visit.on('left', () => { clearPeers(); setStatus('offline'); resetView(); });
  if (Visit.state === 'inside') tryJoin();
  else if (Visit.state === 'offline') setStatus('offline');

  /* ---------- アバター選び（名前はなし） ---------- */
  const picker = $('#avatarPicker');
  let pick = { avatar: self.avatar };
  function renderPicker() {
    // 選べるアバター：キャラクター＋管理画面で追加したアバター（window.AVATARS）
    const escName = (v) => String(v).replace(/[&<>"']/g, '');
    $('#pickChars').innerHTML = window.AVATARS.map((a) => `
      <button class="pick-char" data-avatar="${escName(a.id)}" aria-pressed="${pick.avatar === a.id}" style="--c:${a.character ? a.character.color : '#e3e6f0'}${a.bg ? `;--card-bg:${a.bg}` : ''}">
        ${window.Art.characterSVG(a.character || { image: a.image }, '', { fit: true })}<span>${escName(a.name)}</span></button>`).join('');
    window.Art.prepareFit(window.AVATARS.map((a) => (a.character ? a.character.image : a.image))).then((added) => { if (added && !picker.hidden) renderPicker(); });
  }
  $('#pickChars').addEventListener('click', (e) => {
    const b = e.target.closest('[data-avatar]');
    if (b) { pick.avatar = b.dataset.avatar; renderPicker(); }
  });
  function openPicker() {
    pick = { avatar: self.avatar };
    renderPicker();
    picker.hidden = false;
    $('#pickGo').focus({ preventScroll: true });
  }
  // 店内でアバターを変える（入店時は入口で選ぶ）
  $('#pickGo').addEventListener('click', () => {
    look = { avatar: pick.avatar };
    saved.set('look', look);
    self.setLook(look.avatar);
    picker.hidden = true;
    root.focus({ preventScroll: true });
    tryJoin(); // 入店中なら、他のお客さんの画面でも見た目が変わる
  });
  $('#pickCancel').addEventListener('click', () => { picker.hidden = true; root.focus({ preventScroll: true }); });
  $('#lookBtn').addEventListener('click', openPicker);

  /* ---------- スタンプ ---------- */
  $('#emotes').innerHTML = EMOTES.map((e, i) => `<button class="emote-btn" data-emote="${i}" aria-label="スタンプ ${i + 1}">${e}</button>`).join('');
  function emote(i) {
    self.emote(i);
    Visit.send({ t: 'emote', e: i });
  }
  $('#emotes').addEventListener('click', (e) => {
    const b = e.target.closest('[data-emote]');
    if (b) emote(Number(b.dataset.emote));
  });

  /* ---------- 近くのもの・クリック ---------- */
  let nearest = null;
  let walkTarget = null;
  // クリックした方向へ CLICK_STEP だけ進む地点
  function stepToward(x, z) {
    const p = self.group.position;
    const dx = x - p.x;
    const dz = z - p.z;
    const d = Math.hypot(dx, dz);
    const k = d > CLICK_STEP ? CLICK_STEP / d : 1;
    return new THREE.Vector3(
      Math.max(-BOUND, Math.min(BOUND, p.x + dx * k)), 0,
      Math.max(-BOUND, Math.min(BOUND, p.z + dz * k)));
  }
  const promptEl = $('#prompt');
  const promptBtn = $('#promptBtn');
  function interact(it) {
    if (!it) return;
    if (it.type === 'product') window.App.openProduct(it.id);
    else if (it.type === 'cart') window.App.openCart();
    else if (it.type === 'exit') window.App.confirmExit();
    else if (it.type === 'character') {
      window.App.showCharacter(it.id);
      noteFrom = self.group.position.clone(); // ここから一定の距離を歩いたら、紹介文を自動で閉じる
    }
  }
  let noteFrom = null;
  const NOTE_WALK_AWAY = 1.5; // m
  promptBtn.addEventListener('click', () => interact(nearest));

  const controls = new Controls(root, renderer.domElement, {
    onInteract: () => interact(nearest),
    onEmote: emote,
    onTap(nx, ny) {
      if (!room || !picker.hidden) return;
      raycaster.setFromCamera({ x: nx, y: ny }, camera);
      const objs = room.interactables.flatMap((it) => (it.extra ? [it.object, it.extra] : [it.object]));
      const hit = raycaster.intersectObjects(objs, false)[0];
      if (hit) {
        const it = room.interactables.find((x) => x.object === hit.object || x.extra === hit.object);
        // キャラクターの絵は、近くにいるときだけ反応（遠くからは歩いていく）
        if (it && (it.type === 'product' || it.type === 'cart' || it.type === 'exit' || it.type === 'character' || self.group.position.distanceTo(it.pos) < NEAR * 1.6)) return interact(it);
        if (it) { walkTarget = stepToward(it.pos.x, it.pos.z); return; }
      }
      const floor = room.group.getObjectByName('floor');
      const f = raycaster.intersectObject(floor, false)[0];
      if (f) walkTarget = stepToward(f.point.x, f.point.z);
    },
  });

  /* ---------- 移動（ぶつかり判定） ---------- */
  function blocked(x, z) {
    if (x < -BOUND || x > BOUND || z < -BOUND || z > BOUND) return true;
    return room.colliders.some((c) => x > c.minX - RADIUS && x < c.maxX + RADIUS && z > c.minZ - RADIUS && z < c.maxZ + RADIUS);
  }
  function moveBy(dx, dz) {
    const p = self.group.position;
    let moved = false;
    if (!blocked(p.x + dx, p.z)) { p.x += dx; moved = true; }
    if (!blocked(p.x, p.z + dz)) { p.z += dz; moved = true; }
    return moved;
  }

  /* ---------- 自分の位置を送る（1秒あたり最大10回・変わったときだけ） ---------- */
  let lastMoveKey = '';
  let lastMoveAt = 0;
  function sendMove(st, now) {
    const key = `${st.x.toFixed(2)},${st.z.toFixed(2)},${st.m}`;
    if (key === lastMoveKey || now - lastMoveAt < 100) return;
    lastMoveKey = key;
    lastMoveAt = now;
    Visit.send({ t: 'move', x: +st.x.toFixed(2), z: +st.z.toFixed(2), ry: +st.ry.toFixed(2), m: st.m });
  }

  // 全画面のあいだは、見えている範囲が変わっていないかを毎フレーム確かめる
  // （iPhone のブラウザは、ツールバーの出入りで resize が届かないことがあるため）
  let fitKey = '';
  function keepFsFitted() {
    if (!document.body.classList.contains('world-fs')) { fitKey = ''; return; }
    const key = `${innerWidth}|${innerHeight}|${scrollY}`;
    if (key !== fitKey) { fitKey = key; fitFs(); }
  }
  /* ---------- 描画ループ ---------- */
  let visible = true;
  new IntersectionObserver(([e]) => { visible = e.isIntersecting; }).observe(root);
  const clock = new THREE.Clock();
  const camPos = new THREE.Vector3();
  const lookAt = new THREE.Vector3();
  let first = true;

  function update(dt) {
    const layerOpen = window.App.isLayerOpen() || !picker.hidden;
    const inp = layerOpen ? { x: 0, y: 0 } : controls.input(dt);
    const yaw = controls.yaw;
    const fwd = { x: -Math.sin(yaw), z: -Math.cos(yaw) };
    const right = { x: Math.cos(yaw), z: -Math.sin(yaw) };
    let dx = 0;
    let dz = 0;
    if (inp.x || inp.y) {
      walkTarget = null;
      dx = (right.x * inp.x + fwd.x * inp.y) * SPEED * dt;
      dz = (right.z * inp.x + fwd.z * inp.y) * SPEED * dt;
    } else if (walkTarget) {
      const p = self.group.position;
      const vx = walkTarget.x - p.x;
      const vz = walkTarget.z - p.z;
      const d = Math.hypot(vx, vz);
      if (d < 0.12) walkTarget = null;
      else { const s = Math.min(d, SPEED * dt); dx = (vx / d) * s; dz = (vz / d) * s; }
    }
    const p0 = self.group.position;
    const bx = p0.x; const bz = p0.z;
    const dBefore = walkTarget ? Math.hypot(walkTarget.x - bx, walkTarget.z - bz) : 0;
    let moving = (dx || dz) ? moveBy(dx, dz) : false;
    // ほとんど動いていない（ぶつかって、すき間をわずかずつ進んでいるだけ）なら止まっている扱い
    const step = Math.hypot(p0.x - bx, p0.z - bz);
    if (moving && step < SPEED * dt * 0.05) moving = false;
    // クリックで歩いているとき：テーブルなどにぶつかって目的地にほとんど近づけなくなったら、そこで止まる
    // （ぶつかったまま、横へごくわずかずつ動き続けて、歩く動き（跳ねる）が止まらないのを防ぐ）
    if (walkTarget && moving && dBefore - Math.hypot(walkTarget.x - p0.x, walkTarget.z - p0.z) < SPEED * dt * 0.03) moving = false;
    if ((dx || dz) && !moving) walkTarget = null;
    self.moving = moving;
    self.update(dt);
    for (const a of peers.values()) a.update(dt, { follow: true });


    // カメラ：アバターの後ろから追いかける
    const p = self.group.position;
    const cp = Math.cos(controls.pitch);
    camPos.set(
      p.x + Math.sin(yaw) * controls.distance * cp,
      1.25 + Math.sin(controls.pitch) * controls.distance,
      p.z + Math.cos(yaw) * controls.distance * cp,
    );
    camPos.x = Math.max(-6.85, Math.min(6.85, camPos.x));
    camPos.z = Math.max(-6.85, Math.min(6.85, camPos.z));
    // 壁ぎわ（入口に立ったときなど）でカメラが十分に下がれないときは、少し上から見下ろして、
    // アバターの足元（イラストの下の部分）まで画面に入るようにする
    const back = Math.hypot(camPos.x - p.x, camPos.z - p.z);
    const want = controls.distance * cp;
    const near = Math.max(0, Math.min(1, (want - back) / Math.max(want, 0.01)));
    camPos.y = Math.min(3.95, camPos.y + near * 1.1);
    if (first) { camera.position.copy(camPos); first = false; } else camera.position.lerp(camPos, 1 - Math.exp(-dt * 8));
    // アバターの少し先を見る（店内が広く見えるように）。壁ぎわでは手前・下寄りを見る
    const ahead = 1.6 * (1 - near * 0.7);
    lookAt.set(p.x + fwd.x * ahead, 1.05 - near * 0.55, p.z + fwd.z * ahead);
    camera.lookAt(lookAt);

    // キャラクター紹介文：表示したときの位置から一定の距離を歩いたら自動で閉じる
    if (noteFrom && Math.hypot(p.x - noteFrom.x, p.z - noteFrom.z) > NOTE_WALK_AWAY) {
      window.App.hideNote();
      noteFrom = null;
    }

    // 近くの商品など
    let best = null;
    let bestD = NEAR;
    for (const it of room.interactables) {
      if (it.type === 'character') continue; // 壁のキャラクターは案内ボタンを出さない（タップで紹介文）
      for (const q of it.alt ? [it.pos, it.alt] : [it.pos]) {
        const d = Math.hypot(q.x - p.x, q.z - p.z);
        if (d < bestD) { bestD = d; best = it; }
      }
    }
    if (best !== nearest) {
      nearest = best;
      promptEl.hidden = !best;
      const escHtml = (v) => String(v).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
      // 売り切れの商品は「SOLD OUT」（グレー）。押すと商品の画面は開ける
      const soldOut = best?.type === 'product' && (window.PRODUCTS || []).find((x) => x.id === best.id)?.stock === 0;
      promptBtn.classList.toggle('is-soldout', !!soldOut);
      // 商品は名前と値段だけ（「この商品を見る」の文字は出さない）
      if (best) promptBtn.innerHTML = (best.type === 'product' ? (soldOut ? '<b>SOLD OUT</b>' : '') : `<b>${escHtml(best.label)}</b>`) +
        (best.type === 'product' ? `<span>${escHtml(best.label)}　¥${best.price.toLocaleString('ja-JP')}</span>` : '') +
        '<i class="prompt-go" aria-hidden="true">›</i>'; // 案内そのものをクリック（タップ）すると、その動作をする
    }

    const w = root.clientWidth;
    const h = root.clientHeight;
    self.placeLabel(camera, w, h);
    for (const a of peers.values()) a.placeLabel(camera, w, h);

    sendMove({ x: p.x, z: p.z, ry: yaw, m: moving }, performance.now());
  }

  function frame() {
    const dt = Math.min(clock.getDelta(), 0.1);
    keepFsFitted();
    if (visible && !document.hidden && room) {
      update(dt);
      renderer.render(scene, camera);
    }
    requestAnimationFrame(frame);
  }
  frame();

  /* ---------- 全画面 ----------
   * 店内だけを全画面にすると、商品詳細やカート（店内の外にある画面）が表示されないため、
   * ページ全体を全画面にして、店内を画面いっぱいに広げる。
   * Fullscreen API がない環境（iPhone の Safari など）でも、画面いっぱいの表示になる。 */
  const fsBtn = $('#fullscreenBtn');

  /* ---------- 確認用：画面の大きさの数値（URL に ?debug=1 を付けたときだけ） ----------
   * iPhone で全画面が合わないときの原因を、実際の数値で確かめるためのもの。お客さんには出ない */
  if (new URLSearchParams(location.search).get('debug') === '1') {
    const probe = (unit) => {
      const d = document.createElement('div');
      d.style.cssText = `position:absolute;left:-9999px;top:0;width:1px;height:100${unit};visibility:hidden;`;
      document.body.appendChild(d);
      return d;
    };
    const pr = { svh: probe('svh'), dvh: probe('dvh'), lvh: probe('lvh'), vh: probe('vh') };
    const box = document.createElement('pre');
    box.style.cssText = 'position:absolute;left:8px;top:56px;z-index:30;margin:0;padding:6px 8px;border-radius:8px;'
      + 'background:rgba(0,0,0,.72);color:#fff;font:11px/1.35 ui-monospace,Menlo,monospace;pointer-events:none;white-space:pre;';
    root.appendChild(box);
    const r = (n) => Math.round(n);
    setInterval(() => {
      const v = window.visualViewport;
      const w = root.getBoundingClientRect();
      box.textContent = [
        `全画面: ${document.body.classList.contains('world-fs') ? 'はい' : 'いいえ'}`,
        `innerHeight: ${r(innerHeight)}  outer: ${r(outerHeight)}`,
        `visualViewport: h ${v ? r(v.height) : '-'} top ${v ? r(v.offsetTop) : '-'}`,
        `svh ${r(pr.svh.offsetHeight)} dvh ${r(pr.dvh.offsetHeight)} lvh ${r(pr.lvh.offsetHeight)} vh ${r(pr.vh.offsetHeight)}`,
        `店内: top ${r(w.top)} 高さ ${r(w.height)} 下端 ${r(w.bottom)}`,
        `scrollY: ${r(scrollY)}  画面: ${screen.width}x${screen.height}`,
        navigator.userAgent.includes('CriOS') ? 'ブラウザ: iPhone の Chrome' : /Safari/.test(navigator.userAgent) && /iPhone/.test(navigator.userAgent) ? 'ブラウザ: iPhone の Safari' : `ブラウザ: ${navigator.userAgent.slice(0, 40)}`,
      ].join('\n');
    }, 400);
  }
  const docEl = document.documentElement;
  /*
   * スマホのブラウザ（iPhone の Chrome・Safari など）は、上のアドレス欄や下のツールバーが画面に重なるため、
   * 「画面いっぱい」にすると上下が隠れてしまう。実際に見えている範囲（visualViewport）に店内を合わせる。
   */
  const vv = window.visualViewport;
  function fitFs() {
    // 高さは CSS（100svh）で決まるので、ここではページを一番上に戻すだけ
    if (document.body.classList.contains('world-fs') && (window.scrollY || window.scrollX)) window.scrollTo(0, 0);
  }
  vv?.addEventListener('resize', fitFs);
  vv?.addEventListener('scroll', fitFs);
  window.addEventListener('orientationchange', () => setTimeout(fitFs, 300));
  window.addEventListener('resize', fitFs);

  /** 全画面ボタンの文字とアイコン：広げる（四隅が外向き）／戻す（四隅が内向き） */
  function setFsLabel(on) {
    fsBtn.querySelector('.fs-label').textContent = on ? '全画面をやめる' : '全画面にする';
    fsBtn.classList.toggle('is-on', on); // 「全画面をやめる」は、ほかのボタンと同じ白

    fsBtn.querySelector('.fs-icon path').setAttribute('d', on ? 'M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5' : 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5');
  }
  let scrollBeforeFs = null; // 全画面にする前のページの位置（やめたら、そこに戻す）
  function setFs(on) {
    if (on && !document.body.classList.contains('world-fs')) scrollBeforeFs = window.scrollY;
    // ページを一番上に戻してから固定する（スクロールしたまま固定すると、その分だけ上にずれるため）
    if (on) window.scrollTo(0, 0);
    document.body.classList.toggle('world-fs', on);
    document.documentElement.classList.toggle('fs-lock', on); // ページごと固定（スクロール・ツールバーの出入りを止める）
    fitFs();
    setTimeout(fitFs, 350);
    setTimeout(fitFs, 900);
    setFsLabel(on);
    if (on) root.focus({ preventScroll: true });
    else restoreScroll();
  }
  /* 入店してすぐ、「全画面にする」を数秒だけ光らせて気づいてもらう（一度でも全画面にした人には出さない） */
  const FS_USED = 'haneul:fsUsed';
  const fsUsed = () => { try { return localStorage.getItem(FS_USED) === '1'; } catch { return false; } };
  let glowTimer = 0;
  Visit.on('admitted', () => {
    if (fsUsed() || document.body.classList.contains('world-fs')) return;
    clearTimeout(glowTimer);
    // 入店から1秒後に
    glowTimer = setTimeout(() => {
      fsBtn.classList.remove('is-glow'); void fsBtn.offsetWidth;
      fsBtn.classList.add('is-glow');
      glowTimer = setTimeout(() => fsBtn.classList.remove('is-glow'), matchMedia('(min-width: 641px)').matches ? 4700 : 3200); // 1.5秒 × PC 3回・スマホ 2回
    }, 1000);
  });
  fsBtn.addEventListener('click', () => {
    try { localStorage.setItem(FS_USED, '1'); } catch { /* noop */ }
    clearTimeout(glowTimer);
    fsBtn.classList.remove('is-glow');
    const on = !document.body.classList.contains('world-fs');
    if (on) {
      setFs(true);
      docEl.requestFullscreen?.().catch(() => {});
    } else {
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
      setFs(false);
    }
  });
  // 全画面をやめたら、全画面にする前のページの位置に戻す（店内が画面いっぱいになって、スクロールしにくくならないように）
  function restoreScroll() {
    const y = scrollBeforeFs;
    scrollBeforeFs = null;
    requestAnimationFrame(() => {
      if (y != null) window.scrollTo(0, y);
      else root.scrollIntoView({ block: 'start' });
    });
  }
  // 退店・時間切れ・閉店などで、ほかの場所（js/app.js）から全画面が外されたときも、
  // ボタンの文字・店内の大きさ・ブラウザの全画面をそろえる
  new MutationObserver(() => {
    const on = document.body.classList.contains('world-fs');
    if (!on) document.documentElement.classList.remove('fs-lock');
    if (!on && fsBtn.querySelector('.fs-label').textContent !== '全画面にする') {
      setFsLabel(false);
      fitFs();
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    }
  }).observe(document.body, { attributes: true, attributeFilter: ['class'] });

  // Esc キーなどでブラウザの全画面が解除されたら、表示も戻す
  document.addEventListener('fullscreenchange', () => {
    if (!document.fullscreenElement && document.body.classList.contains('world-fs')) setFs(false);
  });

  $('#hudCart').addEventListener('click', () => window.App.openCart());

  window.World = {
    refresh: () => setTheme(themeKey), // 在庫が変わったときに棚を作り直す
    setTheme,
    debug: { self, peers, scene, camera, controls, get room() { return room; } },
  };
  root.dispatchEvent(new CustomEvent('world:ready'));
}

main().catch((err) => {
  console.error(err);
  const fb = document.getElementById('worldFallback');
  if (fb) fb.hidden = false;
});
