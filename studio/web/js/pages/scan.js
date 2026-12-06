// Scan: point the camera (or take / upload a photo), see what the model finds,
// send it to the cart. Live mode freezes on its own once the count holds
// still, so the cashier only has to place the tray.
import { $, api, S, esc, icon, fmt, cart, toast, shrink, blobToDataURL, sizeCanvas, fitSize,
         drawDetections, counts, PAL, beep, on } from '../core.js';
import { cam, camButton, getCam, paintCam, onCam, boxAt } from '../cam.js';
import { modelButton, bindModelButton } from '../modelpick.js';

export default async function scan(view, params, { setTitle, setActions }) {
  setTitle('ขาย', 'วางถาดขนมใต้กล้อง ระบบจะนับและคิดราคาให้');
  view.className = 'full';
  const live = window.isSecureContext && !!navigator.mediaDevices?.getUserMedia;
  view.innerHTML = `
  <div class="scan">
    <div class="left">
      <div class="stage" id="stage">
        <div class="wrap" id="wrap"><img id="photo" alt="" hidden><video id="video" playsinline muted hidden></video><canvas class="ov" id="ov"></canvas></div>
        <div class="placeholder" id="ph">
          <div class="empty" style="padding:0"><div class="ic" style="background:#2a2724;color:#e8e1d6">${icon('camera')}</div></div>
          <b>วางถาดขนมแล้วถ่ายรูป</b>
          <span>${live ? 'กด <kbd>กล้องสด</kbd> เพื่อสแกนต่อเนื่อง หรือ' : ''} ถ่ายรูป / อัปโหลด / ลากไฟล์มาวาง / Ctrl+V</span>
        </div>
        <div class="hud"><button type="button" class="pill pill-btn" id="pModel" data-model-pick title="กดเพื่อเปลี่ยนโมเดล">${icon('zap')}<span></span>${icon('chevD')}</button><span class="pill hidden" id="pState"></span><span class="pill hidden" id="pCam"></span></div>
      </div>
      <div class="srcbar">
        ${live ? `<button class="btn" id="bLive">${icon('video')}<span class="lbl-t">กล้องสด</span></button>` : ''}
        <button class="btn ${live ? '' : 'pri'}" id="bShot">${icon('camera')}<span class="lbl-t">ถ่ายรูป</span></button>
        <button class="btn" id="bUp">${icon('upload')}<span class="lbl-t">อัปโหลด</span></button>
        <button class="btn" id="bRand" title="สุ่มภาพจากชุด test ของ dataset ที่โมเดลนี้ใช้เทรน (ภาพที่โมเดลไม่เคยเห็นตอนเทรน)">${icon('shuffle')}<span class="lbl-t">ภาพตัวอย่าง</span></button>
        ${camButton('')}
      </div>
      <input type="file" id="fShot" accept="image/*" capture="environment" hidden>
      <input type="file" id="fUp" accept="image/*" hidden>
    </div>
    <div class="side">
      <div class="card">
        <div class="card-h"><h3>ตรวจพบ</h3><span class="sub" id="nDet"></span></div>
        <div class="lines" id="det"></div>
        <div class="total-box">
          <div class="total-row"><span class="t2">ถาดนี้</span><span class="big" id="sum">฿0</span></div>
          <button class="btn lg block" id="bAdd" disabled>${icon('plus')} <span class="long">เพิ่มลงตะกร้า แล้วสแกนต่อ</span><span class="short">ตะกร้า</span></button>
          <button class="btn pri lg block" id="bPay" disabled><span class="long">ไปชำระเงิน</span><span class="short">ชำระเงิน</span> ${icon('arrowR')}</button>
          <div class="xs muted" id="cartInfo"></div>
        </div>
      </div>
    </div>
  </div>`;

  const stage = $('#stage'), wrap = $('#wrap'), photo = $('#photo'), video = $('#video'), ov = $('#ov');
  let result = null;          // last prediction {boxes, w, h, ms, model}
  let photoURL = null;        // what we show + keep in the cart
  let stream = null, liveOn = false, frozen = false, busy = false, raf = 0;
  let stableSig = '', stableSince = 0, stableN = 0;
  let samples = null;
  let s = S.settings;          // replaced by S.load() when the model changes

  const names = i => S.thaiOf(i);
  $('#pModel span').textContent = s.active_model.replace(/(_best)?.pt$/, '');
  bindModelButton(stage, onModel);

  // A new model: run it again on the photo on screen (live mode picks it up on the next frame)
  async function onModel() {
    s = S.settings;
    $('#pModel span').textContent = s.active_model.replace(/(_best)?.pt$/, '');
    if (liveOn || !camSrc || !result) return;
    stateBadge('กำลังตรวจใหม่…');
    try {
      const src = camSrc;
      showResult(src.ds
        ? await api(`/api/predict?model=${encodeURIComponent(s.active_model)}&ds=${src.ds}&split=${src.split}&name=${src.name}`, { method: 'POST' })
        : await predictBlob(src.blob));
      setCamSrc(src);
    } catch (e) { toast(e.message, 'bad'); }
    stateBadge(camSrc?.ds ? `${camSrc.ds} · ${camSrc.split} / ${camSrc.name.replace(/\.(jpe?g|png)$/i, '')}` : '');
  }

  function layout() {
    const el = liveOn ? video : photo;
    const nw = liveOn ? video.videoWidth : photo.naturalWidth, nh = liveOn ? video.videoHeight : photo.naturalHeight;
    if (!nw) return null;
    const { w, h } = fitSize(stage.clientWidth - 16, stage.clientHeight - 16, nw, nh);
    el.style.width = w + 'px';
    el.style.height = h + 'px';
    return { w, h, ctx: sizeCanvas(ov, w, h) };
  }
  // Grad-CAM: for a still photo (upload / sample / frozen live frame), not every live frame
  let camSrc = null, camImg = null, camFocus = null, camSeq = 0, camErr = '';
  function draw() {
    const L = layout();
    if (!L) return;
    drawDetections(L.ctx, L.w, L.h, camFocus ? [camFocus] : result?.boxes || [], { names });
    if (cam.on && camImg) paintCam(L.ctx, L.w, L.h, camImg, { behind: true });
    const p = $('#pCam');
    const msg = !cam.on ? '' : liveOn && !frozen ? 'Grad-CAM จะแสดงเมื่อหยุดภาพ (Space)' : camImg ? (camFocus ? 'Grad-CAM ชิ้นที่เลือก · แตะอีกครั้งดูทั้งภาพ' : 'Grad-CAM · แตะกรอบเพื่อดูทีละชิ้น') : camErr ? 'Grad-CAM ไม่สำเร็จ' : camSrc ? 'กำลังคำนวณ Grad-CAM…' : '';
    p.classList.toggle('hidden', !msg); p.textContent = msg;
  }
  async function loadCam() {
    const my = ++camSeq;
    camImg = null; camErr = '';
    if (cam.on && camSrc && result) {
      draw();
      try {
        const r = await getCam({ ...camSrc, model: result.model, boxes: camFocus ? [camFocus] : [] });
        if (my === camSeq) camImg = r.img;
      } catch (e) { if (my === camSeq) { camErr = e.message; toast('Grad-CAM: ' + e.message, 'bad'); } }
    }
    if (my === camSeq) draw();
  }
  const setCamSrc = src => { camSrc = src; camFocus = null; loadCam(); };
  const offCam = onCam(() => { if (!cam.on) camFocus = null; loadCam(); });
  wrap.addEventListener('click', e => {
    if (!cam.on || !camSrc || !result) return;
    const r = ov.getBoundingClientRect();
    const b = boxAt(result.boxes, (e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
    camFocus = b && b !== camFocus ? b : null;
    loadCam();
  });
  const ro = new ResizeObserver(draw);
  ro.observe(stage);

  function renderSide() {
    const boxes = result?.boxes || [];
    const c = counts(boxes);
    const keys = Object.keys(c).map(Number).sort((a, b) => a - b);
    $('#nDet').textContent = boxes.length ? boxes.length + ' ชิ้น' : '';
    let total = 0;
    $('#det').innerHTML = keys.length ? keys.map(k => {
      const pr = S.price(k);
      total += pr * c[k];
      return `<div class="line"><span class="sw" style="background:${PAL[k]}"></span>
        <div style="min-width:0"><div class="nm">${esc(names(k))}</div><div class="sub">${pr ? fmt.money(pr) + ' / ชิ้น' : '<span style="color:var(--warn)">ยังไม่ตั้งราคา</span>'}</div></div>
        <div style="text-align:right"><b class="tnum">× ${c[k]}</b><div class="sub tnum">${fmt.money(pr * c[k])}</div></div></div>`;
    }).join('') : `<div class="empty small" style="padding:30px 16px">${result ? 'ไม่พบขนมในภาพ<br><span class="xs">ลองให้ขนมอยู่ในกรอบชัด ๆ หรือลดค่า conf ในตั้งค่า</span>' : 'ยังไม่มีภาพ'}</div>`;
    $('#sum').textContent = fmt.money(total);
    $('#bAdd').disabled = !boxes.length;
    $('#bPay').disabled = !boxes.length && !cart.count();
    $('#cartInfo').textContent = cart.count() ? `ในตะกร้าแล้ว ${cart.count()} ชิ้น · ${fmt.money(cart.total())}` : 'ตะกร้ายังว่าง';
  }

  function stateBadge(text, kind) {
    const p = $('#pState');
    p.classList.toggle('hidden', !text);
    p.innerHTML = text ? (kind === 'live' ? '<span class="dot live"></span>' : kind === 'frozen' ? icon('check') : '') + esc(text) : '';
  }

  function showResult(r) {
    result = r;
    $('#pModel span').textContent = r.model.replace(/(_best)?.pt$/, '') + ' · ' + Math.round(r.ms) + ' ms';
    $('#ph').classList.add('hidden');
    draw();
    renderSide();
  }

  async function predictBlob(blob) {
    return await api('/api/predict?model=' + encodeURIComponent(s.active_model), { body: blob });
  }

  async function usePhoto(file) {
    stopLive();
    stateBadge('กำลังตรวจ…');
    try {
      const small = await shrink(file, 1600);
      photoURL = await blobToDataURL(small);
      photo.hidden = false;
      video.hidden = true;
      await new Promise(r => { photo.onload = r; photo.src = photoURL; });
      showResult(await predictBlob(small));
      setCamSrc({ blob: small, srcKey: 'up' + Date.now() });
      stateBadge('');
      if (s.sound) beep(true);
    } catch (e) {
      stateBadge('');
      toast(e.message, 'bad');
    }
  }

  async function sample() {
    stopLive();
    // photos the active model never trained on: test (else val) of its own dataset
    if (!samples || samples.model !== s.active_model) {
      const d = await api('/api/samples?model=' + encodeURIComponent(s.active_model || ''));
      if (!d.items.length) {
        samples = null;
        return toast(d.dataset ? `ชุด ${d.dataset} ยังไม่มีภาพ test/val ที่ตีกล่องแล้ว` : 'ไม่พบชุดข้อมูลของโมเดลนี้', 'bad');
      }
      samples = { model: s.active_model, ds: d.dataset, split: d.split, items: d.items, last: -1 };
    }
    let k = Math.floor(Math.random() * samples.items.length);
    if (samples.items.length > 1 && k === samples.last) k = (k + 1) % samples.items.length;   // never the same photo twice in a row
    samples.last = k;
    const { ds, split } = samples, name = samples.items[k];
    stateBadge('กำลังตรวจ…');
    photo.hidden = false;
    video.hidden = true;
    photoURL = '/img/' + ds + '/' + split + '/' + name;
    await new Promise(r => { photo.onload = r; photo.src = photoURL; });
    showResult(await api(`/api/predict?model=${encodeURIComponent(s.active_model)}&ds=${ds}&split=${split}&name=${name}`, { method: 'POST' }));
    setCamSrc({ ds, split, name });
    stateBadge(`${ds} · ${split} / ${name.replace(/\.(jpe?g|png)$/i, '')}`);
  }

  /* ---- live camera */
  async function startLive() {
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false });
    } catch (e) {
      return toast('เปิดกล้องไม่ได้: ' + e.message, 'bad');
    }
    camSrc = null; camImg = null; camFocus = null;
    video.srcObject = stream;
    await video.play();
    liveOn = true; frozen = false;
    photo.hidden = true; video.hidden = false;
    $('#ph').classList.add('hidden');
    $('#bLive').classList.add('on');
    $('#bLive').innerHTML = icon('stop') + '<span class="lbl-t">หยุดกล้อง</span>';
    stateBadge('กำลังสแกน', 'live');
    stage.querySelector('.freeze')?.remove();
    loop();
  }
  function stopLive() {
    if (!liveOn) return;
    liveOn = false;
    cancelAnimationFrame(raf);
    stream?.getTracks().forEach(t => t.stop());
    stream = null;
    video.hidden = true;
    stage.querySelector('.freeze')?.remove();
    const b = $('#bLive');
    if (b) { b.classList.remove('on'); b.innerHTML = icon('video') + '<span class="lbl-t">กล้องสด</span>'; }
    stateBadge('');
  }
  function grab(max) {
    const c = document.createElement('canvas');
    const sc = Math.min(1, max / Math.max(video.videoWidth, video.videoHeight));
    c.width = Math.round(video.videoWidth * sc);
    c.height = Math.round(video.videoHeight * sc);
    c.getContext('2d').drawImage(video, 0, 0, c.width, c.height);
    return c;
  }
  async function loop() {
    if (!liveOn) return;
    if (!frozen && !busy && video.videoWidth) {
      busy = true;
      try {
        const c = grab(960);
        const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.82));
        const r = await predictBlob(blob);
        if (liveOn && !frozen) {
          showResult(r);
          const sig = JSON.stringify(counts(r.boxes));
          if (sig === stableSig && r.boxes.length) {
            stableN++;
            if (s.auto_capture && stableN >= 3 && performance.now() - stableSince > 900) freeze(c);
          } else {
            stableSig = sig; stableN = 0; stableSince = performance.now();
          }
        }
      } catch (e) { /* drop the frame */ }
      busy = false;
    }
    raf = requestAnimationFrame(loop);
  }
  function freeze(canvas) {
    frozen = true;
    const fc = canvas || grab(1280);
    photoURL = fc.toDataURL('image/jpeg', 0.85);
    fc.toBlob(b => { if (frozen) setCamSrc({ blob: b, srcKey: 'fr' + Date.now() }); }, 'image/jpeg', 0.85);
    video.pause();
    stage.insertAdjacentHTML('beforeend', '<div class="freeze"></div>');
    stateBadge('ล็อกภาพแล้ว · กด Space เพื่อสแกนใหม่', 'frozen');
    if (s.sound) beep(true);
  }
  function unfreeze() {
    frozen = false; stableSig = ''; stableN = 0;
    camSrc = null; camImg = null; camFocus = null;
    stage.querySelector('.freeze')?.remove();
    video.play();
    stateBadge('กำลังสแกน', 'live');
  }

  /* ---- cart */
  async function thumbForCart() {
    if (!photoURL) return null;
    if (photoURL.startsWith('/img/')) return photoURL;
    const b = await (await fetch(photoURL)).blob();
    return await blobToDataURL(await shrink(b, 720, 0.8));
  }
  async function addToCart() {
    if (!result?.boxes.length) return false;
    cart.addDetections(result.boxes, { photo: await thumbForCart(), boxes: result.boxes, model: result.model, ms: result.ms });
    toast(`เพิ่ม ${result.boxes.length} ชิ้นลงตะกร้า`, 'good');
    renderSide();
    return true;
  }

  /* ---- wiring */
  $('#bShot').onclick = () => $('#fShot').click();
  $('#bUp').onclick = () => $('#fUp').click();
  $('#fShot').onchange = e => { if (e.target.files[0]) usePhoto(e.target.files[0]); e.target.value = ''; };
  $('#fUp').onchange = e => { if (e.target.files[0]) usePhoto(e.target.files[0]); e.target.value = ''; };
  $('#bRand').onclick = () => sample().catch(e => toast(e.message, 'bad'));
  if (live) $('#bLive').onclick = () => liveOn ? stopLive() : startLive();
  $('#bAdd').onclick = async () => {
    if (await addToCart()) {
      result = null;
      if (liveOn) unfreeze(); else { photo.hidden = true; $('#ph').classList.remove('hidden'); }
      draw(); renderSide();
    }
  };
  $('#bPay').onclick = async () => { if (result?.boxes.length) await addToCart(); stopLive(); location.hash = '#/checkout'; };

  stage.addEventListener('dragover', e => { e.preventDefault(); stage.classList.add('drag'); });
  stage.addEventListener('dragleave', () => stage.classList.remove('drag'));
  stage.addEventListener('drop', e => { e.preventDefault(); stage.classList.remove('drag'); const f = e.dataTransfer.files[0]; if (f) usePhoto(f); });
  const onPaste = e => { const f = [...(e.clipboardData?.files || [])][0]; if (f) usePhoto(f); };
  const onKey = e => {
    if (/INPUT|SELECT|TEXTAREA/.test(e.target.tagName) || document.querySelector('.modal-bg')) return;
    if (e.code === 'Space') {
      e.preventDefault();
      if (liveOn) frozen ? unfreeze() : freeze();
      else $('#bShot').click();
    } else if (e.key === 'Enter' && !$('#bPay').disabled) { $('#bPay').click(); }
    else if (e.key === '+' && !$('#bAdd').disabled) { $('#bAdd').click(); }
  };
  document.addEventListener('paste', onPaste);
  document.addEventListener('keydown', onKey);
  const offCart = on('cart', renderSide);

  bindModelButton(setActions(`${modelButton()}<a class="btn sm ghost" href="#/settings">${icon('sliders')}<span class="lbl-t">conf ${s.conf} · iou ${s.iou}</span></a>`), onModel);
  renderSide();
  if (params.live && live) startLive();

  return () => { stopLive(); ro.disconnect(); document.removeEventListener('paste', onPaste); document.removeEventListener('keydown', onKey); offCart(); offCam(); };
}
