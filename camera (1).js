// เปิดกล้องในหน้าเว็บ ใช้ร่วมกันทั้งหน้าตู้เสื้อผ้าและหน้าโทนสีผิว
export function requestCamera(facing) {
  if (!navigator.mediaDevices?.getUserMedia) {
    return Promise.reject(new DOMException('', 'NotSupportedError'));
  }
  return navigator.mediaDevices.getUserMedia({
    video: { facingMode: { ideal: facing }, width: { ideal: 1280 }, height: { ideal: 720 } },
    audio: false,
  });
}

export function cameraErrorText(error) {
  if (!window.isSecureContext) return 'ต้องเปิดเว็บด้วย https:// หรือ localhost จึงจะใช้กล้องได้';
  return {
    NotAllowedError: 'กล้องถูกบล็อก อนุญาตกล้องในการตั้งค่าเว็บไซต์ของเบราว์เซอร์ แล้วลองใหม่',
    NotFoundError: 'ไม่พบกล้องในเครื่องนี้',
    NotReadableError: 'เปิดกล้องไม่ได้ ลองปิดแอปอื่นที่ใช้กล้องอยู่',
    NotSupportedError: 'เบราว์เซอร์นี้ใช้กล้องในเว็บไม่ได้ ลองเปิดลิงก์ด้วย Chrome หรือ Safari',
  }[error.name] ?? 'เปิดกล้องไม่ได้ ลองใหม่อีกครั้ง';
}

export function takePhoto({ onPhoto, useDeviceCamera }) {
  if (!navigator.mediaDevices?.getUserMedia) return useDeviceCamera();

  const dialog = document.createElement('dialog');
  dialog.setAttribute('aria-label', 'ถ่ายรูปเสื้อผ้า');
  dialog.style.cssText = 'width:min(94vw,520px);padding:12px;border:3px solid var(--gold);border-radius:24px;background:var(--cream);color:var(--cocoa)';
  dialog.innerHTML = `
    <video autoplay playsinline muted style="display:block;width:100%;min-height:200px;max-height:60vh;object-fit:contain;background:#39272e;border-radius:16px"></video>
    <p class="small" role="status"></p>
    <div class="row">
      <button type="button">ถ่าย</button>
      <button type="button" class="ghost">สลับกล้อง</button>
      <button type="button" class="ghost">ใช้แอปกล้อง</button>
      <button type="button" class="ghost">ปิด</button>
    </div>`;
  const video = dialog.querySelector('video');
  const status = dialog.querySelector('p');
  const [shot, flip, device, close] = dialog.querySelectorAll('button');
  let facing = 'environment';
  let generation = 0;

  function stop() {
    generation += 1;
    video.srcObject?.getTracks().forEach(track => track.stop());
    video.srcObject = null;
    shot.disabled = true;
  }

  async function start() {
    stop();
    const request = generation;
    status.textContent = 'กำลังเปิดกล้อง…';
    try {
      const feed = await requestCamera(facing);
      if (request !== generation) return feed.getTracks().forEach(track => track.stop());
      video.srcObject = feed;
      const mirrored = feed.getVideoTracks()[0].getSettings().facingMode === 'user';
      video.style.transform = mirrored ? 'scaleX(-1)' : '';
      await video.play();
      if (request !== generation) return;
      shot.disabled = false;
      status.textContent = 'วางเสื้อผ้าบนพื้นเรียบให้อยู่กลางภาพ แล้วกดถ่าย';
    } catch (error) {
      if (request !== generation) return;
      stop();
      status.textContent = cameraErrorText(error);
    }
  }

  shot.onclick = () => {
    shot.disabled = true;
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext('2d').drawImage(video, 0, 0);
    canvas.toBlob(blob => {
      if (!dialog.open) return;
      dialog.close();
      if (blob) onPhoto(new File([blob], 'camera.jpg', { type: 'image/jpeg' }));
    }, 'image/jpeg', 0.92);
  };
  flip.onclick = () => {
    facing = facing === 'environment' ? 'user' : 'environment';
    start();
  };
  device.onclick = () => { dialog.close(); useDeviceCamera(); };
  close.onclick = () => dialog.close();
  dialog.onclose = () => { stop(); dialog.remove(); };

  document.body.append(dialog);
  dialog.showModal();
  start();
}
