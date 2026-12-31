import { cameraErrorText, requestCamera } from './camera.js';

export const toneLabels = {
  warm: 'Warm โทนอุ่น',
  cool: 'Cool โทนเย็น',
  neutral: 'Neutral โทนกลาง',
};

const modelPath = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.21';
const faceModel = 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';
const shades = [
  { name: 'อ่อนมาก', swatch: '#F3D3B8', minLightness: 78 },
  { name: 'อ่อน', swatch: '#D9AC8A', minLightness: 66 },
  { name: 'ปานกลาง', swatch: '#BD8A68', minLightness: 54 },
  { name: 'ปานกลางค่อนเข้ม', swatch: '#A26C4E', minLightness: 42 },
  { name: 'เข้ม', swatch: '#79503D', minLightness: 30 },
  { name: 'เข้มมาก', swatch: '#4C3027', minLightness: 0 },
];
let landmarkerPromise;

function getFaceLandmarker() {
  landmarkerPromise ??= import(`${modelPath}/vision_bundle.mjs`)
    .then(async ({ FaceLandmarker, FilesetResolver }) => {
      const files = await FilesetResolver.forVisionTasks(`${modelPath}/wasm`);
      return FaceLandmarker.createFromOptions(files, {
        baseOptions: { modelAssetPath: faceModel, delegate: 'CPU' },
        runningMode: 'IMAGE',
        numFaces: 2,
      });
    })
    .catch(() => {
      landmarkerPromise = undefined;
      throw new Error('โหลดตัวตรวจจับใบหน้าไม่ได้ ลองกดวิเคราะห์อีกครั้ง หรือเลือกโทนเอง');
    });
  return landmarkerPromise;
}

export function rgbToLab(red, green, blue) {
  const linear = channel => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  const [r, g, b] = [red, green, blue].map(linear);
  const x = (r * .4124564 + g * .3575761 + b * .1804375) / .95047;
  const y = r * .2126729 + g * .7151522 + b * .072175;
  const z = (r * .0193339 + g * .119192 + b * .9503041) / 1.08883;
  const f = value => value > 216 / 24389 ? Math.cbrt(value) : (24389 / 27 * value + 16) / 116;
  return { lightness: 116 * f(y) - 16, red: 500 * (f(x) - f(y)), yellow: 200 * (f(y) - f(z)) };
}

function sampleCheek(context, { x, y }, radius) {
  const left = Math.round(x - radius);
  const top = Math.round(y - radius);
  const size = radius * 2;
  if (left < 0 || top < 0 || left + size > context.canvas.width || top + size > context.canvas.height) {
    throw new Error('จัดให้ใบหน้าและแก้มทั้งสองข้างอยู่ในภาพ');
  }

  const { data } = context.getImageData(left, top, size, size);
  const samples = [];
  let pointCount = 0;
  for (let dy = 0; dy < size; dy++) {
    for (let dx = dy % 2; dx < size; dx += 2) {
      if ((dx + .5 - radius) ** 2 + (dy + .5 - radius) ** 2 > radius ** 2) continue;
      pointCount++;
      const index = (dy * size + dx) * 4;
      const r = data[index];
      const g = data[index + 1];
      const b = data[index + 2];
      if (data[index + 3] < 250 || Math.max(r, g, b) < 12 || Math.min(r, g, b) > 246) continue;
      samples.push({ r, g, b, ...rgbToLab(r, g, b) });
    }
  }

  if (samples.length < pointCount * .6) {
    throw new Error('บริเวณแก้มมืดหรือสว่างเกินไป ลองถ่ายในแสงธรรมชาติที่สม่ำเสมอ');
  }
  const sorted = channel => samples.map(sample => sample[channel]).sort((a, b) => a - b);
  const lightness = sorted('lightness');
  const percentile = (values, fraction) => values[Math.floor((values.length - 1) * fraction)];
  if (percentile(lightness, .9) - percentile(lightness, .1) > 25) {
    throw new Error('บริเวณแก้มมีเงาหรือแสงสะท้อนมาก ลองถ่ายใหม่โดยให้แสงตกทั่วใบหน้า');
  }

  const median = channel => percentile(sorted(channel), .5);
  return {
    lightness: percentile(lightness, .5),
    red: median('red'),
    yellow: median('yellow'),
    rgb: ['r', 'g', 'b'].map(median),
  };
}

function estimateTone(sample) {
  if (Math.hypot(sample.red, sample.yellow) < 7 || sample.red < 1.5 || sample.yellow < -3) {
    return null;
  }

  // Use hue rather than brightness. The middle band covers mixed red/yellow readings.
  const hue = Math.atan2(sample.yellow, sample.red) * 180 / Math.PI;
  if (hue > 55) return 'warm';
  if (hue < 39) return 'cool';
  return 'neutral';
}

function rgbToHex(rgb) {
  return '#' + rgb.map(channel => channel.toString(16).padStart(2, '0')).join('').toUpperCase();
}

function analyzeFace(landmarker, canvas) {
  const { faceLandmarks } = landmarker.detect(canvas);
  if (faceLandmarks.length === 0) throw new Error('ไม่พบใบหน้า ลองใช้รูปหน้าตรงที่เห็นใบหน้าชัดเจน');
  if (faceLandmarks.length > 1) throw new Error('พบหลายใบหน้า กรุณาใช้ภาพที่มีคนเดียว');

  const { width, height } = canvas;
  // MediaPipe landmarks 205 and 425 are corresponding points on the two cheeks.
  const cheeks = [205, 425].map(index => ({
    x: faceLandmarks[0][index].x * width,
    y: faceLandmarks[0][index].y * height,
  }));
  const distance = Math.hypot(cheeks[0].x - cheeks[1].x, cheeks[0].y - cheeks[1].y);
  if (distance < Math.max(36, Math.min(width, height) * .12)) {
    throw new Error('ใบหน้าเล็กเกินไป ลองขยับเข้าใกล้กล้องหรือเลือกภาพที่เห็นใบหน้าชัดขึ้น');
  }

  const context = canvas.getContext('2d');
  const radius = Math.max(4, Math.round(distance * .065));
  const [left, right] = cheeks.map(cheek => sampleCheek(context, cheek, radius));
  if (Math.abs(left.lightness - right.lightness) > 15) {
    throw new Error('แสงบนแก้มสองข้างต่างกันมาก ลองหันหน้าเข้าหาแสง');
  }
  const cheekTone = estimateTone(left);
  const undertone = cheekTone === estimateTone(right) ? cheekTone : null;
  const lightness = (left.lightness + right.lightness) / 2;
  const shade = shades.find(shade => lightness >= shade.minLightness) ?? shades.at(-1);
  const hex = rgbToHex(left.rgb.map((channel, index) => Math.round((channel + right.rgb[index]) / 2)));
  return { shade, undertone, hex, cheekHexes: [rgbToHex(left.rgb), rgbToHex(right.rgb)] };
}

function drawSource(canvas, source, width, height) {
  if (!width || !height) throw new Error('ภาพยังไม่พร้อม ลองใหม่อีกครั้ง');
  const scale = Math.min(1, 960 / Math.max(width, height));
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  canvas.getContext('2d', { willReadFrequently: true }).drawImage(source, 0, 0, canvas.width, canvas.height);
}

export function setupSkinTone({ onTone, loadImage }) {
  const byId = id => document.getElementById(id);
  const video = byId('cam');
  const photo = byId('skinPhotoPreview');
  const empty = byId('skinEmpty');
  const guide = byId('skinGuide');
  const message = byId('camMsg');
  const cameraButton = byId('camBtn');
  const flipButton = byId('flipBtn');
  const pickButton = byId('skinPickBtn');
  const analyzeButton = byId('shotBtn');
  const picker = byId('skinFile');
  const manualButtons = document.querySelectorAll('[data-tone]');
  const shadeResult = byId('shadeResult');
  const shadeCheeks = byId('shadeCheeks');
  const cheekSamples = ['shadeCheekLeft', 'shadeCheekRight'].map(byId);
  const shadeHint = byId('shadeHint');
  const shadeUndertone = byId('shadeUndertone');
  const scaleSteps = shades.map(({ name, swatch }) => {
    const item = document.createElement('li');
    const sample = document.createElement('span');
    sample.style.backgroundColor = swatch;
    sample.setAttribute('aria-hidden', 'true');
    item.append(sample, name);
    return item;
  });
  byId('shadeScale').replaceChildren(...scaleSteps);
  // ปุ่มสำรอง: ใช้แอปกล้องของเครื่องเมื่อเปิดกล้องในหน้าเว็บไม่ได้
  const deviceButton = document.createElement('button');
  deviceButton.type = 'button';
  deviceButton.className = 'ghost';
  deviceButton.textContent = 'ถ่ายด้วยแอปกล้องของเครื่อง';
  deviceButton.hidden = true;
  message.after(deviceButton);
  let facing = 'user';
  let generation = 0;
  let busy = false;

  function setStatus(text, error = false) {
    message.toggleAttribute('data-error', error);
    message.textContent = text;
  }

  function renderShade(result) {
    shadeResult.hidden = !result;
    shadeCheeks.hidden = !result;
    shadeHint.hidden = !!result;
    scaleSteps.forEach((step, index) => {
      if (shades[index] === result?.shade) step.setAttribute('aria-current', 'true');
      else step.removeAttribute('aria-current');
    });
    if (!result) return;

    byId('shadeSwatch').style.backgroundColor = result.hex;
    byId('shadeName').textContent = result.shade.name;
    byId('shadeHex').textContent = result.hex;
    const cheekHexes = !video.hidden && video.classList.contains('mirrored')
      ? [...result.cheekHexes].reverse()
      : result.cheekHexes;
    cheekSamples.forEach((sample, index) => {
      sample.style.setProperty('--sample-color', cheekHexes[index]);
      sample.textContent = cheekHexes[index];
    });
    shadeUndertone.className = 'tone ' + (result.undertone ?? 'uncertain');
    shadeUndertone.textContent = result.undertone
      ? toneLabels[result.undertone]
      : 'อันเดอร์โทนยังไม่ชัด';
  }

  function updateControls() {
    const cameraVisible = !video.hidden;
    const hasImage = cameraVisible || !photo.hidden;
    empty.hidden = hasImage;
    guide.hidden = !cameraVisible;
    cameraButton.textContent = cameraVisible ? 'ปิดกล้อง' : 'เปิดกล้อง';
    flipButton.hidden = !cameraVisible;
    cameraButton.disabled = flipButton.disabled = pickButton.disabled = busy;
    analyzeButton.disabled = busy || !hasImage;
    manualButtons.forEach(button => { button.disabled = busy; });
  }

  function stop() {
    generation += 1;
    video.srcObject?.getTracks().forEach(track => track.stop());
    video.srcObject = null;
    video.hidden = photo.hidden = true;
    photo.width = photo.height = 1;
    busy = false;
    deviceButton.hidden = true;
    updateControls();
    setStatus('');
  }

  async function startCamera() {
    stop();
    renderShade(null);
    const request = generation;
    busy = true;
    updateControls();
    setStatus('กำลังเปิดกล้อง…');
    try {
      const feed = await requestCamera(facing);
      if (request !== generation) {
        feed.getTracks().forEach(track => track.stop());
        return;
      }
      video.srcObject = feed;
      const [track] = feed.getVideoTracks();
      const activeFacing = track.getSettings().facingMode || facing;
      video.classList.toggle('mirrored', activeFacing === 'user');
      track.addEventListener('ended', () => {
        if (video.srcObject !== feed) return;
        stop();
        setStatus('กล้องหยุดทำงาน เปิดใหม่หรือเลือกรูปได้', true);
      });
      // แสดงวิดีโอก่อน play() เผื่อเบราว์เซอร์มือถือไม่เล่นวิดีโอที่ซ่อนอยู่
      video.hidden = false;
      await video.play();
      if (request !== generation) return;
      busy = false;
      updateControls();
      setStatus('กล้องพร้อมแล้ว จัดใบหน้าให้อยู่กลางภาพแล้วกดวิเคราะห์');
    } catch (error) {
      if (request !== generation) return;
      stop();
      setStatus(cameraErrorText(error), true);
      deviceButton.hidden = false;
    }
  }

  async function selectPhoto(file) {
    stop();
    renderShade(null);
    const request = generation;
    busy = true;
    updateControls();
    setStatus('กำลังเปิดรูป…');
    try {
      const image = await loadImage(file);
      if (request !== generation) return;
      drawSource(photo, image, image.naturalWidth, image.naturalHeight);
      photo.hidden = false;
      setStatus('รูปพร้อมแล้ว กดวิเคราะห์เพื่อดูเฉดสีผิว');
    } catch {
      if (request === generation) setStatus('เปิดรูปนี้ไม่ได้ ลองเลือกไฟล์ JPG, PNG หรือ WebP', true);
    } finally {
      if (request === generation) {
        busy = false;
        updateControls();
      }
    }
  }

  async function analyze() {
    const request = generation;
    busy = true;
    updateControls();
    renderShade(null);
    setStatus('กำลังตรวจจับใบหน้าและประเมินสีจากแก้มทั้งสองข้าง…');
    try {
      let frame = photo;
      if (!video.hidden) {
        frame = document.createElement('canvas');
        drawSource(frame, video, video.videoWidth, video.videoHeight);
      }
      const landmarker = await getFaceLandmarker();
      if (request !== generation) return;
      const result = analyzeFace(landmarker, frame);
      renderShade(result);
      if (result.undertone) onTone(result.undertone);
      const toneMessage = result.undertone
        ? toneLabels[result.undertone]
        : 'อันเดอร์โทนยังไม่ชัด เลือกโทนเองเพื่อแนะนำสีเสื้อผ้าได้';
      setStatus(`เฉดสีผิวจากภาพ ${result.shade.name} · ${toneMessage}`);
    } catch (error) {
      if (request === generation) setStatus(error.message || 'วิเคราะห์ไม่ได้ ลองใช้รูปอื่นหรือเลือกโทนเอง', true);
    } finally {
      if (request === generation) {
        busy = false;
        updateControls();
      }
    }
  }

  cameraButton.onclick = () => video.hidden ? startCamera() : stop();
  flipButton.onclick = () => {
    facing = facing === 'user' ? 'environment' : 'user';
    startCamera();
  };
  pickButton.onclick = () => {
    picker.removeAttribute('capture');
    picker.click();
  };
  deviceButton.onclick = () => {
    picker.setAttribute('capture', 'user');
    picker.click();
  };
  picker.onchange = () => {
    const [file] = picker.files;
    picker.value = '';
    if (file) selectPhoto(file);
  };
  analyzeButton.onclick = analyze;
  manualButtons.forEach(button => {
    button.onclick = () => {
      const { tone } = button.dataset;
      onTone(tone);
      setStatus(`เลือก ${toneLabels[tone]} แล้ว`);
    };
  });
  window.addEventListener('pagehide', stop);
  updateControls();
  return { stop };
}
