import { takePhoto } from './camera.js';
import { STYLE_GUIDE } from './style-guide.js';
import { rgbToLab, setupSkinTone, toneLabels } from './skin-tone.js';
import { AUDIENCES, CATS, COLORS, FITS, PATTERNS, SETS, TYPES } from './wardrobe-options.js';

const $ = id => document.getElementById(id);

const store = {
  get(k, d){ try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch(e){ return d; } },
  set(k, v){ try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch(e){ return false; } }
};
const savedTone = store.get('tone', null);
const savedAudience = store.get('outfitAudience', 'all');
const state = {
  tone: Object.hasOwn(toneLabels, savedTone) ? savedTone : null,
  wardrobe: [],
  outfitAudience: Object.hasOwn(AUDIENCES, savedAudience) ? savedAudience : 'all',
  temp: 30, hum: 60, feels: null, rain: null, uv: null, src: store.get('src','api'), lat: store.get('lat',12.61), lon: store.get('lon',102.10), sheetUrl: store.get('sheetUrl',''), token: store.get('token',''), stylePref:store.get('stylePref','แนะนำตามเสื้อผ้าในตู้'), occasionPref:store.get('occasionPref','ใส่ได้ทุกวัน'), styleNotes:store.get('styleNotes','')
};

// ---------- UI พื้นฐาน ----------
$('addColor').innerHTML = Object.keys(COLORS).map(c => `<option>${c}</option>`).join('');
$('token').value = state.token; $('sheetUrl').value = state.sheetUrl;
for (const [value, label] of Object.entries(AUDIENCES)) $('addAudience').add(new Option(label, value));

for (const [type, label] of Object.entries(TYPES)) $('addType').add(new Option(label, type));
$('addPattern').add(new Option('เลือกลาย', ''));
for (const pattern of PATTERNS) $('addPattern').add(new Option(pattern, pattern));

function updateCategories() {
  $('addCategory').replaceChildren(new Option('เลือกแบบ', ''),
    ...CATS[$('addType').value].map(category => new Option(category, category)));
}
$('addType').onchange = updateCategories;
updateCategories();

function garmentFields() {
  return {
    type: $('addType').value,
    audience: $('addAudience').value,
    category: $('addCategory').value,
    pattern: $('addPattern').value,
  };
}

function getItemColors(item){
  const raw = Array.isArray(item.colors) ? item.colors : String(item.color || '').split(/[,，/|]/);
  const colors = [...new Set(raw.map(c => String(c).trim()).filter(c => Object.hasOwn(COLORS, c)))];
  return colors.length ? colors : ['เทา'];
}
function primaryColor(item){ return getItemColors(item)[0]; }
function colorText(item){ return getItemColors(item).join(' / '); }


function renderTone(){
  const el = $('tone');
  const palette = $('palette');
  document.querySelectorAll('[data-tone]').forEach(b => {
    const selected = b.dataset.tone === state.tone;
    b.classList.toggle('on', selected);
    b.setAttribute('aria-pressed', String(selected));
  });
  const tone = state.tone;
  el.className = 'tone ' + (tone ?? 'none');
  el.textContent = toneLabels[tone] ?? 'ยังไม่ได้เลือก';
  palette.hidden = $('paletteHeading').hidden = !tone;
  $('paletteHint').hidden = !!tone;
  if (!tone) {
    palette.replaceChildren();
    return;
  }

  const temperature = tone === 'warm' ? 'w' : 'c';
  const colors = Object.entries(COLORS).filter(([, color]) =>
    tone === 'neutral' || color.t === temperature || color.t === 'n');
  const swatches = colors.map(([name, { hex }]) => {
    const item = document.createElement('li');
    const label = document.createElement('strong');
    const code = document.createElement('span');
    item.style.setProperty('--sample-color', hex);
    label.textContent = name;
    code.className = 'shade-hex';
    code.textContent = hex.toUpperCase();
    item.append(label, code);
    return item;
  });
  palette.replaceChildren(...swatches);
}
const wardrobeEndpoint = '/api/wardrobe';
const wardrobeControlIds = ['addType', 'addAudience', 'addCategory', 'addPattern', 'addCamBtn', 'addPickBtn', 'addBtn', 'sampleBtn', 'clearBtn'];
let wardrobeReady = false;
let wardrobeBusy = false;

function setWardrobeStatus(message, error = false) {
  const status = $('wardrobeStatus');
  status.textContent = message;
  status.toggleAttribute('data-error', error);
  $('wardrobeOpen').hidden = true;
}

function setWardrobeControls() {
  const disabled = !wardrobeReady || wardrobeBusy;
  wardrobeControlIds.forEach(id => { $(id).disabled = disabled; });
  document.querySelectorAll('#wardrobe button, #wardrobe select').forEach(control => { control.disabled = disabled; });
}

// ตู้สำรองในเครื่อง (IndexedDB) ใช้เมื่อเซิร์ฟเวอร์ /api/wardrobe ใช้งานไม่ได้
let useLocal = false;

async function localRequest(method, itemId, data) {
  const db = await new Promise((resolve, reject) => {
    const open = indexedDB.open('outfit-wardrobe', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('items', { keyPath: 'itemId' });
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  const run = (mode, action) => new Promise((resolve, reject) => {
    const transaction = db.transaction('items', mode);
    const request = action(transaction.objectStore('items'));
    transaction.oncomplete = () => resolve(request.result);
    transaction.onabort = () => reject(new Error('บันทึกลงเครื่องไม่ได้ พื้นที่เก็บข้อมูลอาจเต็ม'));
  });
  try {
    if (method === 'GET') {
      const rows = await run('readonly', items => items.getAll());
      return rows.sort((a, b) => b.createdAt - a.createdAt);
    }
    if (method === 'DELETE') {
      await run('readwrite', items => itemId ? items.delete(itemId) : items.clear());
      return;
    }
    let item;
    if (method === 'POST') {
      const { photo, ...fields } = data;
      item = { ...fields, img: photo, createdAt: Date.now() };
    } else {
      item = { ...await run('readonly', items => items.get(itemId)), ...data };
    }
    await run('readwrite', items => items.put(item));
    return item;
  } finally {
    db.close();
  }
}

async function wardrobeRequest(method = 'GET', itemId, data) {
  if (useLocal) return localRequest(method, itemId, data);
  const url = itemId ? wardrobeEndpoint + '?id=' + encodeURIComponent(itemId) : wardrobeEndpoint;
  const options = {
    method,
    headers: data ? { 'Content-Type': 'application/json' } : undefined,
    body: data ? JSON.stringify(data) : undefined,
    signal: AbortSignal.timeout?.(45_000),
  };
  let response = await fetch(url, options);
  if (method === 'GET' && response.headers.get('X-Wardrobe-Session') === 'new') {
    response = await fetch(wardrobeEndpoint + '?session=required', options);
  }
  if (response.status === 204) return;
  const result = await response.json().catch(() => null);
  if (!response.ok || result === null) {
    const error = new Error(result?.error ?? 'เชื่อมต่อตู้เสื้อผ้าไม่สำเร็จ กรุณาลองอีกครั้ง');
    error.status = response.status;
    throw error;
  }
  return result;
}

function wardrobeError(error) {
  if (error.name === 'TimeoutError' || error instanceof TypeError) {
    return 'เชื่อมต่อตู้เสื้อผ้าไม่ได้ กรุณาตรวจอินเทอร์เน็ตแล้วลองอีกครั้ง';
  }
  return error.message;
}

async function loadWardrobe() {
  $('wardrobeRetry').hidden = true;
  setWardrobeStatus('');
  wardrobeReady = false;
  useLocal = false;
  setWardrobeControls();
  try {
    const load = () => wardrobeRequest();
    const rows = navigator.locks ? await navigator.locks.request('outfit-wardrobe-load', load) : await load();
    if (!Array.isArray(rows)) throw new Error('อ่านข้อมูลตู้เสื้อผ้าไม่ได้ กรุณาลองอีกครั้ง');
    state.wardrobe = rows;
    wardrobeReady = true;
  } catch (error) {
    $('wardrobeRetry').hidden = false;
    if (error.status === 428) {
      setWardrobeStatus(wardrobeError(error), true);
      $('wardrobeOpen').hidden = false;
    } else {
      try {
        useLocal = true;
        state.wardrobe = await wardrobeRequest();
        wardrobeReady = true;
        setWardrobeStatus('เชื่อมต่อเซิร์ฟเวอร์ไม่ได้ ตอนนี้เก็บเสื้อผ้าไว้ในเครื่องนี้แทน');
      } catch {
        useLocal = false;
        setWardrobeStatus(wardrobeError(error), true);
      }
    }
  }
  renderAll();
}

async function mutateWardrobe(action) {
  if (!wardrobeReady || wardrobeBusy) return;
  wardrobeBusy = true;
  setWardrobeControls();
  try {
    await action();
  } catch (error) {
    setWardrobeStatus(wardrobeError(error), true);
    if (error.status === 428) $('wardrobeOpen').hidden = false;
  } finally {
    wardrobeBusy = false;
    renderAll();
  }
}

async function addGarment(fields) {
  const data = { ...fields, itemId: crypto.randomUUID() };
  let item;
  try {
    item = await wardrobeRequest('POST', undefined, data);
  } catch (error) {
    if (error.status && error.status < 500) throw error;
    item = await wardrobeRequest('POST', undefined, data);
  }
  state.wardrobe.unshift(item);
  return item;
}

function selectControl(label, options, selected, change) {
  const select = document.createElement('select');
  select.className = 'csel';
  select.setAttribute('aria-label', label);
  for (const [value, title] of options) select.add(new Option(title, value));
  select.value = selected || '';
  select.onchange = () => change(select.value);
  return select;
}

function itemImage(item, className) {
  const preview = document.createElement('div');
  preview.className = className;
  preview.style.backgroundColor = item.shades?.[0] || COLORS[primaryColor(item)].hex;
  if (item.img) {
    const image = document.createElement('img');
    image.src = item.img;
    image.alt = itemLabel(item);
    image.loading = 'lazy';
    image.onerror = () => image.remove();
    preview.appendChild(image);
  }
  return preview;
}

function updateItem(item, patch) {
  return mutateWardrobe(async () => {
    const saved = await wardrobeRequest('PATCH', item.itemId, patch);
    state.wardrobe = state.wardrobe.map(entry => entry.itemId === item.itemId ? saved : entry);
    setWardrobeStatus('บันทึกข้อมูลเสื้อผ้าแล้ว');
  });
}

function renderWardrobe() {
  const box = $('wardrobe');
  box.replaceChildren();
  if (!state.wardrobe.length) {
    box.className = 'small';
    box.textContent = wardrobeReady ? 'ยังไม่มีเสื้อผ้า กดถ่ายรูปหรือเลือกรูปด้านบนได้เลย' : '';
    setWardrobeControls();
    return;
  }

  box.className = 'wgrid';
  for (const item of state.wardrobe) {
    const card = document.createElement('div');
    card.className = 'wc';
    const tag = document.createElement('span');
    tag.className = 'tag';
    tag.textContent = TYPES[item.type];

    const list = document.createElement('div');
    list.className = 'color-list';
    const colors = getItemColors(item);
    for (const color of colors) {
      const chip = document.createElement('span');
      chip.className = 'color-chip';
      const swatch = document.createElement('i');
      swatch.style.backgroundColor = COLORS[color].hex;
      chip.append(swatch, color);
      if (colors.length > 1) {
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'ghost';
        remove.textContent = '×';
        remove.setAttribute('aria-label', 'เอาสี' + color + 'ออก');
        remove.onclick = () => updateItem(item, { colors: colors.filter(value => value !== color) });
        chip.appendChild(remove);
      }
      list.appendChild(chip);
    }

    const details = document.createElement('div');
    details.className = 'garment-details';
    const settings = [
      ['audience', 'ใช้กับลุค', Object.entries(AUDIENCES)],
      ['category', 'เลือกแบบ', [['', 'เลือกแบบ'], ...CATS[item.type].map(value => [value, value])]],
      ['fit', 'เลือกทรง', [['', 'เลือกทรง'], ...FITS.map(value => [value, value])]],
      ['pattern', 'เลือกลาย', [['', 'เลือกลาย'], ...PATTERNS.map(value => [value, value])]],
      ['setId', 'กลุ่มชุดเซ็ต', SETS.map((value, index) => [value, value ? 'เซ็ต ' + index : 'ไม่ระบุเซ็ต'])],
    ];
    for (const [key, label, options] of settings) {
      details.appendChild(selectControl(label, options, item[key], value => updateItem(item, { [key]: value })));
    }

    const row = document.createElement('div');
    row.className = 'row';
    const moreColors = Object.keys(COLORS).filter(color => !colors.includes(color));
    const addColor = selectControl('เพิ่มสี', [['', '+ เพิ่มสี'], ...moreColors.map(color => [color, color])], '',
      value => { if (value) updateItem(item, { colors: [...colors, value] }); });
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'ghost del';
    remove.textContent = '×';
    remove.setAttribute('aria-label', 'ลบ ' + itemLabel(item));
    remove.onclick = () => mutateWardrobe(async () => {
      await wardrobeRequest('DELETE', item.itemId);
      state.wardrobe = state.wardrobe.filter(entry => entry.itemId !== item.itemId);
      setWardrobeStatus('ลบเสื้อผ้าแล้ว');
    });
    row.append(addColor, remove);
    const shades = document.createElement('div');
    shades.className = 'garment-shades';
    shades.setAttribute('aria-label', 'เฉดสีโดยประมาณจากภาพ');
    for (const hex of item.shades ?? []) {
      const chip = document.createElement('span');
      chip.className = 'color-chip';
      chip.title = 'เฉดสีโดยประมาณจากภาพ';
      const swatch = document.createElement('i');
      swatch.style.backgroundColor = hex;
      chip.append(swatch, hex);
      shades.append(chip);
    }
    card.append(itemImage(item, 'ph'), tag, list, shades, details, row);
    box.appendChild(card);
  }
  setWardrobeControls();
}

function toast(m){ const t = $('toast'); t.textContent = m; t.style.display = 'block'; clearTimeout(toast.h); toast.h = setTimeout(() => { t.style.display = 'none'; }, 4500); }
async function logSheet(kind, detail, manual){
  const sheetUrl = manual ? $('sheetUrl').value.trim() : state.sheetUrl;
  if(!sheetUrl){
    if(manual) toast('ยังไม่ได้ใส่ลิงก์ Apps Script ในตั้งค่า');
    return;
  }

  if (!validSheetUrl(sheetUrl)) {
    toast('ใส่ลิงก์ Web app ของ Google Apps Script ที่ลงท้าย /exec');
    return;
  }
  try{
    const r = await fetch(sheetUrl, {
      signal: AbortSignal.timeout?.(15_000),
      method: 'POST',
      body: JSON.stringify({
        kind: kind,
        detail: detail,
        temp: state.temp,
        hum: state.hum
      })
    });

    const text = (await r.text()).trim();
    let result;

    // Apps Script เวอร์ชันปัจจุบันตอบกลับเป็น JSON ไม่ใช่ข้อความ "ok"
    try {
      result = JSON.parse(text);
    } catch(parseError) {
      // รองรับ backend รุ่นเก่าที่ตอบกลับเป็นข้อความ ok
      result = { success: text === 'ok' };
    }

    if(r.ok && result && result.success === true){
      if(manual) toast('บันทึกลง Google Sheets สำเร็จแล้ว ✓');
    } else {
      const message = result && result.error ? result.error : 'รูปแบบคำตอบจาก Apps Script ไม่ถูกต้อง';
      toast('บันทึกไม่สำเร็จ: ' + message);
    }
  }catch(e){
    toast('ส่งไปชีตไม่ได้: ' + (e && e.message ? e.message : 'ตรวจสอบ URL /exec และสิทธิ์การ Deploy'));
  }
}
// ---------- ลอจิกแนะนำชุด ----------
function fit(color){
  const t = (COLORS[color]||{}).t;
  if(t === 'n' || state.tone === 'neutral') return 1;
  return (t === 'w' && state.tone === 'warm') || (t === 'c' && state.tone === 'cool') ? 2 : 0;
}
function itemFit(item){
  const colors = getItemColors(item);
  return Math.max(...colors.map(c => fit(c)));
}
// ---------- จัดชุด (กฎการจับคู่ ทำงานในเครื่อง) ----------
const NEUTRAL = ['ขาว','ดำ','เทา','ครีม','น้ำตาล','น้ำเงิน'];
const STYLES = {
  'Korean casual':{colors:['ครีม','ขาว','ฟ้า','น้ำตาล','เทา'],cats:['เสื้อเชิ้ต','เสื้อยืด','ไหมพรม','กางเกงขายาว','ยีนส์','สแล็ค','กระโปรงยาว'],loose:1},
  'Minimal / Clean':{colors:['ขาว','ดำ','ครีม','เทา','น้ำเงิน'],cats:['เสื้อยืด','เสื้อเชิ้ต','กางเกงขายาว','สแล็ค','ยีนส์']},
  'Streetwear':{colors:['ดำ','เทา','ขาว','เขียวมะกอก'],cats:['เสื้อยืด','ฮู้ด/สเวตเตอร์','ยีนส์','วอร์ม/จ็อกเกอร์'],loose:1},
  'Soft / Sweet':{colors:['ชมพู','ครีม','ขาว','ฟ้า','ม่วง'],cats:['ครอป/สายเดี่ยว','ไหมพรม','กระโปรงสั้น','กระโปรงยาว']},
  'Old Money':{colors:['ครีม','ขาว','น้ำตาล','น้ำเงิน'],cats:['เสื้อเชิ้ต','เสื้อโปโล','ไหมพรม','กางเกงขายาว','สแล็ค','กระโปรงยาว']},
  'Preppy':{colors:['ขาว','น้ำเงิน','ครีม','แดง','ฟ้า'],cats:['เสื้อเชิ้ต','เสื้อโปโล','ไหมพรม','กระโปรงสั้น','กางเกงขายาว','สแล็ค']},
  'Coquette':{colors:['ชมพู','ขาว','ครีม','แดง'],cats:['ครอป/สายเดี่ยว','กระโปรงสั้น','กระโปรงยาว']},
  'Smart Casual':{colors:['ขาว','น้ำเงิน','ครีม','ดำ','เทา'],cats:['เสื้อเชิ้ต','เสื้อโปโล','เสื้อเบลาส์','แจ็กเก็ต/เบลเซอร์','กางเกงขายาว','สแล็ค','ชิโน่','ยีนส์']},
  'Vintage':{colors:['ครีม','น้ำตาล','แดงอิฐ','เขียวมะกอก'],cats:['เสื้อเชิ้ต','ไหมพรม','ยีนส์','กระโปรงยาว']},
  'Sporty':{colors:['ขาว','ดำ','เทา','ฟ้า','แดง'],cats:['เสื้อกีฬา','เสื้อยืด','เสื้อโปโล','กางเกงขาสั้น','วอร์ม/จ็อกเกอร์']}
};
const OCCASIONS = {
  'ไปเรียน':{good:['เสื้อเชิ้ต','เสื้อยืด','เสื้อโปโล','กางเกงขายาว','ยีนส์','สแล็ค','กระโปรงยาว'],bad:['ครอป/สายเดี่ยว','เสื้อกีฬา']},
  'ไปเที่ยว':{good:['เสื้อยืด','ครอป/สายเดี่ยว','กางเกงขายาว','ยีนส์','กางเกงขาสั้น','กระโปรงสั้น'],bad:[]},
  'ไปคาเฟ่':{good:['เสื้อเชิ้ต','ไหมพรม','ครอป/สายเดี่ยว','กระโปรงยาว','กระโปรงสั้น','กางเกงขายาว','ยีนส์'],bad:['เสื้อกีฬา','วอร์ม/จ็อกเกอร์']},
  'งานกึ่งทางการ':{good:['เสื้อเชิ้ต','เสื้อโปโล','กางเกงขายาว','สแล็ค','กระโปรงยาว'],bad:['กางเกงขาสั้น','วอร์ม/จ็อกเกอร์','เสื้อกีฬา','ฮู้ด/สเวตเตอร์']},
  'งานทางการ':{good:['เสื้อเชิ้ต','เสื้อเบลาส์','แจ็กเก็ต/เบลเซอร์','กางเกงขายาว','สแล็ค','กระโปรงยาว'],bad:['กางเกงขาสั้น','วอร์ม/จ็อกเกอร์','เสื้อกีฬา','ฮู้ด/สเวตเตอร์','ครอป/สายเดี่ยว','ยีนส์','เสื้อยืด']},
  'ออกกำลังกาย':{good:['เสื้อกีฬา','เสื้อยืด','กางเกงขาสั้น','วอร์ม/จ็อกเกอร์'],bad:['เสื้อเชิ้ต','ไหมพรม','สแล็ค','ยีนส์','กระโปรงสั้น','กระโปรงยาว']}
};
// สีโดยประมาณบนวงล้อสี RYB/HSV สำหรับจัดกลุ่มความสัมพันธ์ของเฉดสี
const COLOR_HUE = {
  'แดง':0,'แดงอิฐ':12,'ส้ม':30,'เหลือง':52,'เขียวมะกอก':88,
  'เขียวมรกต':155,'ฟ้า':205,'น้ำเงิน':225,'ม่วง':275,'ชมพู':330,
  'น้ำตาล':25,'ครีม':42,'ขาว':0,'ดำ':0,'เทา':0
};
function hexLuma(color){
  const h=(COLORS[color]||{}).hex||'#888888';
  const rgb=[1,3,5].map(i=>parseInt(h.slice(i,i+2),16)/255).map(v=>v<=.03928?v/12.92:Math.pow((v+.055)/1.055,2.4));
  return .2126*rgb[0]+.7152*rgb[1]+.0722*rgb[2];
}
function colorPair(a,b){
  if(!a||!b) return 0;
  const na=NEUTRAL.includes(a), nb=NEUTRAL.includes(b);
  if(a===b) return na?7.5:8.5;
  if(na&&nb) return 7;
  if(na||nb) return 8;
  const ha=COLOR_HUE[a], hb=COLOR_HUE[b];
  if(ha==null||hb==null) return 5;
  const raw=Math.abs(ha-hb), d=Math.min(raw,360-raw);
  const contrast=Math.abs(hexLuma(a)-hexLuma(b));
  // Monochromatic / analogous pairs blend softly; complementary pairs add controlled contrast.
  if(d<=22) return 8;
  if(d<=48) return 7.5;
  if(d<=78) return 6.5;
  if(d>=155 && d<=205) return contrast>.22?8:7;
  if(d>=125 && d<155) return 6.5;
  return 5.5;
}
function itemColorHarmony(top,bottom){
  const scores=[];
  getItemColors(top).forEach(a=>getItemColors(bottom).forEach(b=>scores.push(colorPair(a,b))));
  if(!scores.length) return 0;
  scores.sort((a,b)=>b-a);
  // ให้สีหลักที่เข้ากันมีน้ำหนักมาก แต่ไม่มองข้ามสีอื่นในลายผ้า
  const best=scores[0], avg=scores.reduce((x,y)=>x+y,0)/scores.length;
  return best*.72+avg*.28;
}
const CATEGORY_COMPAT = {
  'เสื้อยืด':['ยีนส์','กางเกงขายาว','กางเกงขาสั้น','กระโปรงสั้น','กระโปรงยาว','วอร์ม/จ็อกเกอร์'],
  'เสื้อเชิ้ต':['สแล็ค','กางเกงขายาว','ยีนส์','ชิโน่','กระโปรงยาว','กระโปรงสั้น','กางเกงขาสั้น'],
  'เสื้อโปโล':['สแล็ค','กางเกงขายาว','ยีนส์','ชิโน่','กางเกงขาสั้น','กระโปรงสั้น'],
  'เสื้อเบลาส์':['สแล็ค','กางเกงขายาว','ยีนส์','กระโปรงสั้น','กระโปรงยาว'],
  'ครอป/สายเดี่ยว':['กางเกงขายาว','ยีนส์','กางเกงขาสั้น','กระโปรงสั้น','กระโปรงยาว'],
  'ไหมพรม':['ยีนส์','สแล็ค','กางเกงขายาว','กระโปรงสั้น','กระโปรงยาว'],
  'ฮู้ด/สเวตเตอร์':['ยีนส์','วอร์ม/จ็อกเกอร์','กางเกงขายาว','กางเกงขาสั้น'],
  'เสื้อกีฬา':['กางเกงขาสั้น','วอร์ม/จ็อกเกอร์','กางเกงขายาว'],
  'แจ็กเก็ต/เบลเซอร์':['สแล็ค','กางเกงขายาว','ชิโน่','ยีนส์','กระโปรงยาว']
};
function categoryHarmony(t,b){
  const tc=t.category||'', bc=b.category||'';
  if(!tc||!bc) return {score:0,reason:''};
  if((CATEGORY_COMPAT[tc]||[]).includes(bc)) return {score:5,reason:'ประเภทเสื้อและท่อนล่างเข้ากันได้'};
  return {score:-3,reason:'รูปแบบเสื้อกับท่อนล่างอาจไปคนละแนว'};
}
function pairScore(t, b, styleName){
  const why = [], T = state.feels ?? state.temp;
  const style = STYLES[styleName], occ = OCCASIONS[$('occasionPref').value];
  const items = b ? [t, b] : [t], colors = items.flatMap(getItemColors);
  let s = 0;
  if(b){
    if(t.setId && b.setId && t.setId===b.setId){
      s += 38;
      why.push('เป็นชุดเซ็ตเดียวกันที่คุณระบุไว้ จึงจับคู่ชิ้นนี้เข้าด้วยกันก่อน');
    } else if(t.setId && b.setId && t.setId!==b.setId){
      s -= 10;
      why.push('เสื้อผ้าสองชิ้นมาจากคนละชุดเซ็ต');
    }
    const harmony=itemColorHarmony(t,b);
    s += harmony;
    if(harmony>=7.5) why.push('คู่สีอยู่ในกลุ่มสีที่กลมกลืนหรือมีคอนทราสต์อย่างสมดุล');
    else if(harmony<5.8) why.push('คู่สีอาจไม่กลมกลืนที่สุดในตู้');
    const loud = new Set(colors.filter(x => !NEUTRAL.includes(x)));
    if(loud.size > 2){ s -= 3; why.push('มีหลายสีเด่นพร้อมกัน ลองลดสีที่แย่งจุดสนใจ'); }
    const thasPattern=!!(t.pattern && !['พื้น','สีพื้น','ไม่มี'].includes(t.pattern));
    const bhasPattern=!!(b.pattern && !['พื้น','สีพื้น','ไม่มี'].includes(b.pattern));
    if(thasPattern&&bhasPattern) { s-=3; why.push('ทั้งสองชิ้นมีลวดลายเด่น ควรระวังลายชนกัน'); }
    else if(thasPattern!==bhasPattern) { s+=2; why.push('ใช้ชิ้นมีลายคู่กับชิ้นสีพื้น ช่วยให้ลุคไม่แน่นเกินไป'); }
    const compat=categoryHarmony(t,b); s+=compat.score;
    if(compat.reason) why.push(compat.reason);
    const tl = t.fit === FITS[1], bl = b.fit === FITS[1];
    if(t.fit && b.fit && tl !== bl){ s += 3; why.push(tl ? 'เสื้อหลวมคู่กับท่อนล่างพอดี ช่วยบาลานซ์ทรง' : 'เสื้อพอดีตัวคู่กับท่อนล่างหลวม ช่วยบาลานซ์ทรง'); }
    else if(t.fit && b.fit && tl===bl){ s += 1; why.push('ทรงไปในทิศทางเดียวกัน ให้ลุคที่ตั้งใจ'); }
  }
  items.forEach(it => {
    if(occ){
      if(occ.good.includes(it.category)){ s += 4; why.push(it.category + 'เหมาะกับ' + $('occasionPref').value); }
      if(occ.bad.includes(it.category)){ s -= 12; why.push(it.category + 'อาจไม่เหมาะกับ' + $('occasionPref').value); }
    }
    if(style){
      if(style.colors.includes(primaryColor(it))) s += 2;
      if(style.cats.includes(it.category)) s += 3;
      if(style.loose && it.fit === FITS[1]) s += 1;
    }
    if(T >= 30 && ['ไหมพรม','ฮู้ด/สเวตเตอร์'].includes(it.category)){ s -= 8; why.push(it.category + 'อาจร้อนไปสำหรับวันนี้'); }
  });
  if (state.outfitAudience !== 'all') s += items.filter(item => item.audience === state.outfitAudience).length;
  if (/(?:ชอบ|อยากได้)เสื้อหลวม/.test($('styleNotes').value) && t.fit === FITS[1]) s += 4;
  if(style && items.every(it => style.colors.includes(primaryColor(it)))) why.push('โทนสีเข้ากับสไตล์ ' + styleName);
  if(state.tone && itemFit(t) === 2){ s += 2; why.push('สีเสื้อใกล้ใบหน้าเข้ากับโทนสีที่เลือก'); }
  if(!why.length) why.push('จับคู่จากสีและรูปแบบเสื้อผ้า');
  return {s, why:[...new Set(why)]};
}
function itemLabel(item) {
  return [item.category || (TYPES[item.type]), colorText(item), item.pattern, item.fit]
    .filter(Boolean).join(' · ');
}

function canWearTogether(top, bottom) {
  return top.audience === 'unisex' || bottom.audience === 'unisex' || top.audience === bottom.audience;
}

function outfitChoices() {
  const notes = $('styleNotes').value;
  const noSkirts = /ไม่(?:ชอบ|ใส่|เอา)\s*กระโปรง/.test(notes);
  const noShorts = /ไม่(?:ชอบ|ใส่|เอา)\s*(?:กางเกง)?ขาสั้น/.test(notes);
  const items = state.wardrobe.filter(item =>
    (state.outfitAudience === 'all' || item.audience === 'unisex' || item.audience === state.outfitAudience)
    && !(noSkirts && item.category?.startsWith('กระโปรง'))
    && !(noShorts && item.category === 'กางเกงขาสั้น'));
  const legacyLayer = item => item.type === 'top' && item.category === 'แจ็กเก็ต/เบลเซอร์';
  const tops = items.filter(item => (item.type === 'top' && !legacyLayer(item)) || item.category === 'บอดี้สูท');
  const bottoms = items.filter(item => item.type === 'bottom');
  const extras = [
    items.filter(item => item.type === 'layer' || legacyLayer(item)),
    items.filter(item => item.type === 'footwear' && !['ถุงเท้า', 'ถุงน่อง'].includes(item.category)),
    items.filter(item => item.type === 'footwear' && ['ถุงเท้า', 'ถุงน่อง'].includes(item.category)),
    items.filter(item => item.type === 'accessory'),
  ];
  const bases = tops.flatMap(top => {
    const matching = bottoms.filter(bottom => canWearTogether(top, bottom));
    return matching.length ? matching.map(bottom => [top, bottom]) : [[top, null]];
  });
  bases.push(...items.filter(item => item.type === 'dress' && item.category !== 'บอดี้สูท').map(item => [item, null]));
  const preference = $('stylePref').value;
  const styles = STYLE_GUIDE[preference] ? [preference] : Object.keys(STYLE_GUIDE);
  const seen = new Set();
  const usage = new Map();
  const looks = [];
  for (let index = 0; index < 6; index++) {
    let best;
    const candidateStyles = styles.length === 1 ? styles : styles.filter(style => !looks.some(look => look.style === style));
    for (const style of candidateStyles) {
      const guide = STYLE_GUIDE[style];
      for (const [top, bottom] of bases) {
        const pieces = [top, bottom].filter(Boolean);
        const { s, why } = pairScore(top, bottom, style);
        const ideas = [];
        let score = s + (top.type === 'dress' && top.category !== 'บอดี้สูท' || bottom ? 6 : 0);
        for (const [slot, pool] of extras.entries()) {
          const ranked = pool.filter(item => pieces.every(piece => canWearTogether(piece, item)))
            .map(item => ({
              item,
              score: itemColorHarmony(top, item)
                + (STYLES[style].colors.includes(primaryColor(item)) ? 3 : 0)
                + (guide[slot === 3 ? 2 : slot]?.includes(item.category || '—') ? 4 : 0)
                - 4 * (usage.get(item.itemId) ?? 0),
            })).sort((a, b) => b.score - a.score);
          if (ranked.length && (slot !== 0 || (state.feels ?? state.temp) < 31 || top.category === 'เสื้อกล้าม')) {
            pieces.push(ranked[0].item);
            score += Math.max(0, ranked[0].score) / 5;
          } else if (slot !== 2) {
            ideas.push(guide[slot === 3 ? 2 : slot]);
          }
        }
        if (!bottom && (top.type === 'top' || top.category === 'บอดี้สูท')) ideas.unshift('เพิ่มท่อนล่างเข้าชุด เช่น กางเกงขายาวสีพื้น');
        if (top.category === 'เสื้อกล้าม' && !pieces.some(item => item.type === 'layer' || legacyLayer(item))) {
          ideas.unshift((state.feels ?? state.temp) >= 30 ? 'คลุมเสื้อกล้ามด้วยเชิ้ตลินินบาง ๆ เปิดกระดุม' : 'คลุมเสื้อกล้ามด้วยคาร์ดิแกนหรือแจ็กเก็ตยีนส์');
        }
        const key = pieces.map(item => item.itemId).sort().join(',');
        score -= pieces.reduce((penalty, item) => penalty + 8 * (usage.get(item.itemId) ?? 0), 0);
        if (!seen.has(key) && (!best || score > best.score)) best = { key, pieces, style, why, ideas, score };
      }
    }
    if (!best) break;
    seen.add(best.key);
    best.pieces.forEach(item => usage.set(item.itemId, (usage.get(item.itemId) ?? 0) + 1));
    looks.push(best);
  }
  return looks;
}

function noOutfitText() {
  return wardrobeReady
    ? 'เพิ่มเสื้อ เดรส หรือบอดี้สูทที่ตรงกับลุคที่เลือกเพื่อเริ่มจัดชุด'
    : 'เปิดตู้เสื้อผ้าก่อนเริ่มจัดชุด';
}

function textList(lines, className = '') {
  const list = document.createElement('ul');
  list.className = className;
  for (const message of lines) {
    const row = document.createElement('li');
    row.textContent = message;
    list.appendChild(row);
  }
  return list;
}

function recommend() {
  const result = $('result');
  const tips = $('tips');
  result.replaceChildren();
  tips.replaceChildren();
  const combinations = outfitChoices();
  result.className = combinations.length ? '' : 'small';
  if (!combinations.length) {
    result.textContent = noOutfitText();
  } else {
    const toneNote = document.createElement('div');
    toneNote.className = 'note';
    if (state.tone) {
      toneNote.textContent = 'โทนของคุณ: ' + toneLabels[state.tone] + ' เปลี่ยนได้ที่แท็บโทนสีผิว';
    } else {
      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'ghost';
      open.textContent = 'วิเคราะห์โทนสีผิว';
      open.onclick = () => go('p3');
      toneNote.append('เพิ่มโทนสีผิวเพื่อใช้ประกอบการจับคู่ ', open);
    }
    result.appendChild(toneNote);
    combinations.forEach(({ pieces: items, why, style, ideas }, index) => {
      const card = document.createElement('div');
      card.className = index === 0 ? 'outfit best' : 'outfit';
      if (index === 0) {
        const badge = document.createElement('span');
        badge.className = 'badge';
        badge.textContent = 'แนะนำที่สุด';
        card.appendChild(badge);
      }
      const previews = document.createElement('div');
      previews.className = 'sw';
      previews.append(...items.map(item => itemImage(item, 'outfit-preview')));
      const details = document.createElement('div');
      const heading = document.createElement('strong');
      heading.textContent = style + ' · ' + items.map(itemLabel).join(' + ');
      details.append(heading, textList([...why.slice(0, 2), ...ideas.map(idea => 'ลองเพิ่ม ' + idea)]));
      card.append(previews, details);
      result.appendChild(card);
    });

  }

  const temp = state.feels ?? state.temp;
  const messages = [];
  if (temp >= 33) messages.push('ร้อนจัด เลือกผ้าบางระบายอากาศ เช่น ผ้าลินิน คอตตอน');
  else if (temp >= 28) messages.push('อากาศร้อน ใส่ผ้าเบา ๆ แขนสั้นได้');
  else if (temp >= 24) messages.push('อากาศสบาย ใส่ได้ตามปกติ');
  else messages.push('อากาศเย็น พกเสื้อคลุมหรือแจ็กเก็ตด้วย');
  if (state.hum >= 80) messages.push('ความชื้นสูง เลี่ยงผ้าหนาและผ้าที่อมเหงื่อ');
  if (state.rain >= 50) messages.push('มีโอกาสฝนตก ' + state.rain + '% พกร่มหรือเสื้อกันฝน');
  if (state.uv >= 8) messages.push('UV สูง (' + state.uv + ') แนะนำเสื้อแขนยาวบาง ๆ หรือหมวก');
  for (const message of messages) {
    const tip = document.createElement('div');
    tip.className = 'tip';
    tip.textContent = message;
    tips.appendChild(tip);
  }
}

let stylistRun = 0;

function renderStylist(looks, suggestions) {
  const host = $('aiOutfits');
  host.replaceChildren();
  looks.forEach(({ pieces, why, style, ideas }, index) => {
    const card = document.createElement('article');
    card.className = 'ai-card';
    const heading = document.createElement('h3');
    heading.textContent = style;
    const grid = document.createElement('div');
    grid.className = 'ai-items';
    for (const item of pieces) {
      const tile = document.createElement('div');
      tile.className = 'ai-item';
      const label = document.createElement('b');
      label.textContent = itemLabel(item);
      tile.append(itemImage(item, 'stylist-preview'), label);
      grid.appendChild(tile);
    }
    const advice = suggestions?.[index] || [...why.slice(0, 2), ...ideas.map(idea => 'ลองเพิ่ม ' + idea)];
    card.append(heading, grid, textList(advice, 'ai-why'));
    host.appendChild(card);
  });
}

function refreshOutfits() {
  stylistRun++;
  $('aiStyleBtn').disabled = false;
  $('aiOutfits').replaceChildren();
  $('aiStatus').textContent = 'AI ช่วยแนะนำวิธีแต่งและไอเท็มเพิ่มเติมจากลุคที่จับคู่ได้';
  recommend();
}

function renderAll() {
  renderTone();
  renderWardrobe();
  refreshOutfits();
}

$('addBtn').onclick = () => mutateWardrobe(async () => {
  const item = await addGarment({ ...garmentFields(), colors: [$('addColor').value] });
  setWardrobeStatus('เพิ่มเสื้อผ้าลงตู้แล้ว');
  void logSheet('add', item.type + '-' + colorText(item));
});
$('wardrobeRetry').onclick = loadWardrobe;
$('testBtn').onclick = () => logSheet('test', 'ทดสอบจากเว็บ', true);
$('clearBtn').onclick = () => {
  if (!confirm('ลบเสื้อผ้าทั้งหมดในตู้?')) return;
  return mutateWardrobe(async () => {
    await wardrobeRequest('DELETE');
    state.wardrobe = [];
    setWardrobeStatus('ล้างตู้เสื้อผ้าแล้ว');
  });
};
function validSheetUrl(url) {
  return /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(url);
}

$('saveBtn').onclick = () => {
  const sheetUrl = $('sheetUrl').value.trim();
  if (sheetUrl && !validSheetUrl(sheetUrl)) {
    toast('ใส่ลิงก์ Web app ของ Google Apps Script ที่ลงท้าย /exec');
    return;
  }
  state.token = $('token').value.trim();
  state.sheetUrl = sheetUrl;
  const sheetSaved = store.set('sheetUrl', sheetUrl);
  const tokenSaved = store.set('token', state.token);
  toast(sheetSaved && tokenSaved ? 'บันทึกการตั้งค่าแล้ว' : 'ใช้การตั้งค่าได้ในหน้านี้ แต่เบราว์เซอร์เก็บค่าไม่ได้');
  setupEnv();
};

// ---------- สภาพอากาศ: API (Open-Meteo) / ESP32 (Blynk) / จำลอง ----------
let timer = null, btnTimer = null;
function showEnv(){
  $('tVal').textContent = (+state.temp).toFixed(1);
  $('hVal').textContent = Math.round(state.hum);
  const x = [];
  if(state.feels != null) x.push('รู้สึกเหมือน ' + (+state.feels).toFixed(1) + '°C');
  if(state.rain != null) x.push('โอกาสฝน ' + state.rain + '%');
  if(state.uv != null) x.push('UV สูงสุด ' + state.uv);
  $('extra').textContent = x.join(' | ');
  recommend();
}
let weatherRequest = 0;
async function fetchWeather(){
  const request = ++weatherRequest;
  try{
    const u = `https://api.open-meteo.com/v1/forecast?latitude=${state.lat}&longitude=${state.lon}`
      + `&current=temperature_2m,relative_humidity_2m,apparent_temperature`
      + `&daily=precipitation_probability_max,uv_index_max&timezone=auto&forecast_days=1`;
    const response = await fetch(u, { signal: AbortSignal.timeout?.(12_000) });
    if (!response.ok) throw new Error('Weather unavailable');
    const d = await response.json();
    if (request !== weatherRequest || state.src !== 'api') return;
    state.temp = d.current.temperature_2m; state.hum = d.current.relative_humidity_2m;
    state.feels = d.current.apparent_temperature;
    state.rain = d.daily.precipitation_probability_max[0]; state.uv = d.daily.uv_index_max[0];
    $('envSrc').textContent = '(จากอินเทอร์เน็ต)'; showEnv();
  }catch(e){
    if (request === weatherRequest && state.src === 'api') $('envSrc').textContent = '(ดึงข้อมูลอากาศไม่ได้)';
  }
}
// อ่าน Blynk: V0=อุณหภูมิ, V1=ความชื้น, V2=ปุ่มบน ESP32 (ทำงานทุกโหมดถ้ามี token)
async function pollBlynk(){
  try{
    const r = await fetch(`https://blynk.cloud/external/api/get?token=${encodeURIComponent(state.token)}&v0&v1&v2`);
    if (!r.ok) throw new Error('Blynk unavailable');
    const d = await r.json();
    if(state.src === 'esp'){
      if(d.v0 != null) state.temp = +d.v0;
      if(d.v1 != null) state.hum = +d.v1;
      $('envSrc').textContent = '(จาก ESP32)'; showEnv();
    }
    if(+d.v2 === 1 && $('p3').classList.contains('on') && !$('shotBtn').disabled){
      const reset = await fetch(`https://blynk.cloud/external/api/update?token=${encodeURIComponent(state.token)}&v2=0`);
      if (reset.ok && $('p3').classList.contains('on')) $('shotBtn').click();
    }
  }catch(e){ if(state.src === 'esp') $('envSrc').textContent = '(เชื่อมต่อ Blynk ไม่ได้)'; }
}
function simUpd(){ state.temp = +$('tSim').value; state.hum = +$('hSim').value; showEnv(); }
$('tSim').oninput = simUpd; $('hSim').oninput = simUpd;
let locationRequest = 0;
$('srcSel').onchange = () => { locationRequest++; state.src = $('srcSel').value; store.set('src', state.src); setupEnv(); };
$('locBtn').onclick = () => {
  if(!navigator.geolocation){ $('envSrc').textContent = '(เครื่องนี้ไม่รองรับตำแหน่ง)'; return; }
  const request = ++locationRequest;
  $('envSrc').textContent = '(กำลังขอตำแหน่ง)';
  navigator.geolocation.getCurrentPosition(p => {
    if (request !== locationRequest) return;
    state.lat = p.coords.latitude; state.lon = p.coords.longitude;
    store.set('lat', state.lat); store.set('lon', state.lon);
    state.src = 'api'; store.set('src', 'api'); setupEnv();
  }, error => {
    if (request !== locationRequest) return;
    $('envSrc').textContent = error.code === 1 ? '(ไม่ได้รับอนุญาตใช้ตำแหน่ง)' : '(หาตำแหน่งไม่ได้ ลองอีกครั้ง)';
  }, { timeout: 10_000 });
};
function setupEnv(){
  weatherRequest++;
  clearInterval(timer); clearInterval(btnTimer);
  $('srcSel').value = state.src;
  $('sim').style.display = state.src === 'sim' ? '' : 'none';
  if(state.src !== 'api'){ state.feels = state.rain = state.uv = null; }
  if(state.token){ pollBlynk(); btnTimer = setInterval(pollBlynk, 5000); }
  if(state.src === 'api'){ fetchWeather(); timer = setInterval(fetchWeather, 600000); }
  else if(state.src === 'esp'){ if(!state.token){ $('envSrc').textContent = '(ยังไม่ได้ใส่ Blynk token)'; showEnv(); } }
  else { $('envSrc').textContent = '(โหมดจำลอง)'; simUpd(); }
}

const swEl = $('swatches');
function markSw(){ [...swEl.children].forEach(b => b.classList.toggle('on', b.title === $('addColor').value)); $('colorName').textContent = $('addColor').value; }
Object.keys(COLORS).forEach(c => {
  const b = document.createElement('button'); b.type = 'button'; b.className = 'swb'; b.title = c; b.setAttribute('aria-label', c);
  b.style.background = COLORS[c].hex; b.onclick = () => { $('addColor').value = c; markSw(); }; swEl.appendChild(b);
});
markSw();
$('sampleBtn').onclick = () => mutateWardrobe(async () => {
  const examples = [
    ['top', 'ขาว', 'เสื้อยืด', 'unisex'],
    ['top', 'ฟ้า', 'เสื้อเชิ้ต', 'men'],
    ['top', 'ครีม', 'เสื้อเบลาส์', 'women'],
    ['bottom', 'น้ำเงิน', 'ยีนส์', 'unisex'],
    ['bottom', 'น้ำตาล', 'ชิโน่', 'men'],
    ['bottom', 'ดำ', 'กระโปรงยาว', 'women'],
    ['top', 'ดำ', 'เสื้อกล้าม', 'unisex'],
    ['layer', 'ฟ้า', 'แจ็กเก็ตยีนส์', 'unisex'],
    ['dress', 'น้ำเงิน', 'เดรสยาว', 'women'],
    ['footwear', 'ขาว', 'สนีกเกอร์', 'unisex'],
    ['accessory', 'น้ำตาล', 'กระเป๋า', 'unisex'],
  ];
  setWardrobeStatus('กำลังเพิ่มตัวอย่าง…');
  for (const [type, color, category, audience] of examples) {
    await addGarment({ type, colors: [color], category, audience });
  }
  setWardrobeStatus('เพิ่มตัวอย่างสำหรับทั้งสามลุคแล้ว');
});

function fileToImg(file){
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => { URL.revokeObjectURL(url); resolve(image); };
    image.onerror = () => { URL.revokeObjectURL(url); reject(new Error('เปิดรูปนี้ไม่ได้ ลองเลือกไฟล์ JPG, PNG หรือ WebP')); };
    image.src = url;
  });
}
// ตรวจจับสีเสื้อผ้า: ตัดพื้นหลังที่ติดขอบภาพออก แล้วให้แต่ละพิกเซล "โหวต" ว่าเป็นสีอะไร
// ยังเป็นการประเมินจากพิกเซล ควรถ่ายบนพื้นเรียบที่สีต่างจากเสื้อผ้า
function classifyColor(r,g,b){
  const max=Math.max(r,g,b), min=Math.min(r,g,b), d=max-min;
  const v=max/255, s=max?d/max:0;
  let h=0;
  if(d){
    if(max===r) h=((g-b)/d+6)%6;
    else if(max===g) h=(b-r)/d+2;
    else h=(r-g)/d+4;
    h*=60;
  }
  // สีกลาง (ดำ ขาว เทา ครีม)
  if(v<0.2 || (v<0.3 && s<0.4)) return 'ดำ';
  if(h>=20 && h<65 && s>=0.09 && s<0.35 && v>0.72) return 'ครีม';
  if(s<0.14) return v>0.72 ? 'ขาว' : 'เทา';
  if(s<0.22 && v<0.72 && h>=180 && h<260) return 'เทา';
  // สีสด
  if(h>=345 || h<12){
    if(v>0.72 && s<0.6) return 'ชมพู';
    return (h>=5 && h<12 && v<0.75) ? 'แดงอิฐ' : 'แดง';
  }
  if(h<45){
    if(s<0.5 && v>0.72) return 'ครีม';
    if(h<22 && s>0.55 && v>=0.45 && v<0.8) return 'แดงอิฐ';
    return v<0.72 ? 'น้ำตาล' : 'ส้ม';
  }
  if(h<68) return v<0.65 ? 'เขียวมะกอก' : (s<0.4 ? 'ครีม' : 'เหลือง');
  if(h<100) return 'เขียวมะกอก';
  if(h<185) return 'เขียวมรกต';
  if(h<255) return (v>=0.66 && s<0.7) ? 'ฟ้า' : 'น้ำเงิน';
  if(h<295) return 'ม่วง';
  return (v<0.5) ? 'ม่วง' : 'ชมพู';
}
function guessColors(cv, context){
  const w=cv.width, h=cv.height;
  const data=context.getImageData(0,0,w,h).data;
  const step=Math.max(1,Math.ceil(Math.max(w,h)/160));
  const gw=Math.ceil(w/step), gh=Math.ceil(h/step), n=gw*gh;
  if(!n) return { colors: ['เทา'], shades: [] };
  const rgb=[], lab=[];
  for(let y=0;y<gh;y++) for(let x=0;x<gw;x++){
    const i=(y*step*w+x*step)*4, p=[data[i],data[i+1],data[i+2]];
    rgb.push(p); lab.push(rgbToLab(p[0],p[1],p[2]));
  }
  // ให้น้ำหนักความสว่างน้อยลง เงาบนพื้นหลังจะได้ไม่ถูกนับเป็นเสื้อ
  const dist=(a,b)=>Math.hypot((a.lightness-b.lightness)*0.6,a.red-b.red,a.yellow-b.yellow);

  // 1) หาสีพื้นหลังจากขอบภาพ
  const border=[];
  for(let i=0;i<n;i++){ const x=i%gw, y=Math.floor(i/gw); if(x<2||y<2||x>=gw-2||y>=gh-2) border.push(i); }
  const bins={};
  for (const index of border) {
    const { lightness, red, yellow } = lab[index];
    const key = [Math.round(lightness / 14), Math.round(red / 12), Math.round(yellow / 12)].join();
    const bin = bins[key] ??= { lightness: 0, red: 0, yellow: 0, n: 0 };
    bin.lightness += lightness;
    bin.red += red;
    bin.yellow += yellow;
    bin.n += 1;
  }
  const bg = Object.values(bins).filter(bin => bin.n > border.length * 0.12).map(bin => ({
    lightness: bin.lightness / bin.n, red: bin.red / bin.n, yellow: bin.yellow / bin.n,
  }));
  const bgDist=i=>bg.reduce((m,c)=>Math.min(m,dist(lab[i],c)),Infinity);

  // 2) ไล่ลบพื้นหลังจากขอบเข้าไป
  const isBg=new Uint8Array(n), stack=[];
  border.forEach(i=>{ if(bgDist(i)<14){ isBg[i]=1; stack.push(i); } });
  while(stack.length){
    const i=stack.pop(), x=i%gw;
    for(const j of [x>0?i-1:-1, x<gw-1?i+1:-1, i-gw, i+gw]){
      if(j<0||j>=n||isBg[j]) continue;
      const d=bgDist(j);
      if(d<14 || (d<24 && dist(lab[i],lab[j])<3)){ isBg[j]=1; stack.push(j); }
    }
  }
  let fg=[];
  for(let i=0;i<n;i++) if(!isBg[i]) fg.push(i);
  // ถ้าเหลือน้อยมาก (เสื้อเต็มภาพ หรือสีเหมือนพื้นหลัง) ใช้บริเวณกลางภาพแทน
  if(fg.length<n*0.12){
    fg=[];
    for (let i = 0; i < n; i++) {
      const x = ((i % gw) + .5) / gw;
      const y = (Math.floor(i / gw) + .5) / gh;
      if (x > .3 && x < .7 && y > .3 && y < .7) fg.push(i);
    }
  }

  // 3) โหวตสี พิกเซลใกล้กลางภาพมีน้ำหนักมากกว่า
  const votes={}; const samples={}; let total=0;
  fg.forEach(i=>{
    const nx=((i%gw)+0.5)/gw-0.5, ny=(Math.floor(i/gw)+0.5)/gh-0.5;
    const wt=1+Math.max(0,1-Math.hypot(nx,ny)*2);
    const name=classifyColor(...rgb[i]);
    votes[name]=(votes[name]||0)+wt; total+=wt;
    const colorBins = samples[name] ??= {};
    const key = rgb[i].map(channel => Math.round(channel / 24)).join();
    const bin = colorBins[key] ??= { weight: 0, channels: [0, 0, 0] };
    bin.weight += wt;
    rgb[i].forEach((channel, index) => { bin.channels[index] += channel * wt; });
  });
  const ranked=Object.entries(votes).sort((a,b)=>b[1]-a[1]);
  if(!ranked.length) return { colors: ['เทา'], shades: [] };
  // สีที่มักเกิดจากเงา/แสงของสีเดียวกัน ไม่นับเป็นสีที่สอง
  const relatedColors=[['ขาว','เทา','ครีม'],['ดำ','เทา','น้ำเงิน','น้ำตาล'],['ครีม','น้ำตาล','ส้ม'],['ฟ้า','น้ำเงิน','เทา'],['แดง','แดงอิฐ','ชมพู'],['เขียวมะกอก','น้ำตาล','เหลือง']];
  const found=[ranked[0][0]];
  for(const [name,score] of ranked.slice(1)){
    if(found.length>=3 || score/total<0.22) break;
    if(!found.some(f=>relatedColors.some(g=>g.includes(f)&&g.includes(name)))) found.push(name);
  }
  const shades = found.map(name => {
    const bin = Object.values(samples[name]).reduce((best, sample) => sample.weight > best.weight ? sample : best);
    return '#' + bin.channels.map(value => Math.round(value / bin.weight).toString(16).padStart(2, '0')).join('').toUpperCase();
  });
  return { colors: found, shades };
}
async function addPhoto(file, fields) {
  const photoExtension = /\.(?:jpe?g|png|webp|avif|gif|heic|heif|bmp)$/i;
  if (!file.type.startsWith('image/') && !photoExtension.test(file.name)) {
    throw new Error('ไฟล์นี้ไม่ใช่รูปภาพ');
  }
  if (file.size > 30_000_000) throw new Error('ไฟล์ใหญ่เกิน 30 MB');
  const image = await fileToImg(file);
  const scale = Math.min(1, 960 / Math.max(image.naturalWidth, image.naturalHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('เบราว์เซอร์นี้ประมวลผลรูปไม่ได้');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  const palette = guessColors(canvas, context);
  let photo = canvas.toDataURL('image/jpeg', 0.84);
  if (photo.length > 1_333_356) photo = canvas.toDataURL('image/jpeg', 0.64);
  return addGarment({ ...fields, ...palette, photo });
}

function onFiles(files) {
  if (!files.length) return;
  const fields = garmentFields();
  return mutateWardrobe(async () => {
    let added = 0;
    const errors = [];
    let cookieBlocked = false;
    for (const [index, file] of files.entries()) {
      setWardrobeStatus('กำลังเพิ่มรูป ' + (index + 1) + ' จาก ' + files.length + ' รูป…');
      try {
        const item = await addPhoto(file, fields);
        added += 1;
        void logSheet('add', item.type + '-' + colorText(item));
      } catch (error) {
        errors.push((file.name || 'รูปภาพ') + ' · ' + wardrobeError(error));
        if (error.status === 428) {
          cookieBlocked = true;
          break;
        }
      }
    }
    const summary = added ? 'เพิ่มรูปสำเร็จ ' + added + ' ชิ้น' : 'เพิ่มรูปไม่สำเร็จ';
    const details = errors.length ? ' · ' + errors.join(' / ') : '';
    setWardrobeStatus(summary + details, !!errors.length);
    if (cookieBlocked) $('wardrobeOpen').hidden = false;
  });
}

$('addCamBtn').onclick = () => takePhoto({
  onPhoto: file => onFiles([file]),
  useDeviceCamera: () => $('fCam').click(),
});
$('addPickBtn').onclick = () => $('fPick').click();
for (const id of ['fCam', 'fPick']) {
  $(id).onchange = event => {
    const files = [...event.target.files];
    event.target.value = '';
    onFiles(files);
  };
}

const skinPanel = setupSkinTone({
  loadImage: fileToImg,
  onTone(tone) {
    state.tone = tone;
    store.set('tone', tone);
    renderTone();
    refreshOutfits();
  },
});

function go(id, noScroll){
  if(id !== 'p3' && $('p3').classList.contains('on')) skinPanel.stop();
  document.querySelectorAll('.pane').forEach(p => p.classList.toggle('on', p.id === id));
  document.querySelectorAll('[data-tab]').forEach(b => b.classList.toggle('on', b.dataset.tab === id));
  if(!noScroll) $('stage').scrollIntoView({behavior:'smooth', block:'start'});
}
document.querySelectorAll('[data-tab],[data-go]').forEach(b => b.onclick = () => go(b.dataset.tab || b.dataset.go));

for (const key of ['outfitAudience', 'stylePref', 'occasionPref', 'styleNotes']) {
  const field = $(key);
  const saved = state[key];
  if (field.tagName === 'INPUT' || [...field.options].some(option => option.value === saved)) field.value = saved;
  field.addEventListener(field.tagName === 'INPUT' ? 'input' : 'change', () => {
    state[key] = field.value;
    store.set(key, field.value);
    refreshOutfits();
  });
}
$('aiStyleBtn').onclick = async () => {
  const looks = outfitChoices();
  const status = $('aiStatus');
  const button = $('aiStyleBtn');
  renderStylist(looks);
  if (!looks.length) {
    status.textContent = noOutfitText();
    return;
  }
  const run = ++stylistRun;
  button.disabled = true;
  status.textContent = 'กำลังขอคำแนะนำจาก AI…';
  try {
    const response = await fetch('/api/stylist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(25_000),
      body: JSON.stringify({
        occasion: $('occasionPref').value,
        notes: $('styleNotes').value,
        temperature: state.feels ?? state.temp,
        looks: looks.map(({ style, pieces, ideas }) => ({
          style, pieces: pieces.map(item => TYPES[item.type] + ' · ' + itemLabel(item)), ideas,
        })),
      }),
    });
    if (!response.ok) throw new Error('AI unavailable');
    const { suggestions } = await response.json();
    if (run !== stylistRun) return;
    renderStylist(looks, suggestions);
    status.textContent = 'คำแนะนำจาก AI สำหรับ ' + looks.length + ' ลุค';
  } catch {
    if (run === stylistRun) status.textContent = 'AI ยังตอบไม่ได้ ตอนนี้แสดงคำแนะนำจากคลังสไตล์';
  } finally {
    if (run === stylistRun) button.disabled = false;
  }
};
setupEnv();
go(/^\/skin-tone\/?$/.test(location.pathname) ? 'p3' : 'p1', true);
renderTone();
loadWardrobe();
