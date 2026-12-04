import { buildUpiUri, parseUpiUri } from './upi.js';
import { renderQrToCanvas } from './qr.js';
import {
  computeWorkingDimensions,
  embedWatermark,
  extractWatermark,
} from './watermark.js';

const $ = (id) => document.getElementById(id);

const state = {
  sourceImage: null,
  sourceObjectUrl: null,
  scanObjectUrl: null,
  watermarkedCanvas: null,
  lastFileName: 'facepay-portrait.png',
  decodedUpi: null,
  deferredInstallPrompt: null,
  cameraStream: null,
  cameraTimer: null,
  cameraFacing: 'environment',
};

// --- Tab Switching ---
const tabCreate = $('tab-create');
const tabScan = $('tab-scan');
const panelCreate = $('panel-create');
const panelScan = $('panel-scan');

function switchMode(mode, { autoCamera = true } = {}) {
  const isCreate = mode === 'create';
  if (isCreate && typeof stopCamera === 'function') {
    stopCamera();
  }
  tabCreate.classList.toggle('is-active', isCreate);
  tabScan.classList.toggle('is-active', !isCreate);
  tabCreate.setAttribute('aria-selected', String(isCreate));
  tabScan.setAttribute('aria-selected', String(!isCreate));
  panelCreate.hidden = !isCreate;
  panelScan.hidden = isCreate;
  panelCreate.classList.toggle('is-active', isCreate);
  panelScan.classList.toggle('is-active', !isCreate);

  if (!isCreate && autoCamera && typeof startCamera === 'function') {
    startCamera();
  }
}

tabCreate.addEventListener('click', () => switchMode('create'));
tabScan.addEventListener('click', () => switchMode('scan'));

// --- Helpers ---
function showAlert(el, message, type = 'error') {
  el.textContent = message;
  el.classList.remove('hidden', 'alert-error', 'alert-success');
  el.classList.add(type === 'success' ? 'alert-success' : 'alert-error');
}

function hideAlert(el) {
  el.classList.add('hidden');
  el.textContent = '';
}

function loadImageFromFile(file) {
  return new Promise((resolve, reject) => {
    if (!file || (file.type && !file.type.startsWith('image/'))) {
      reject(new Error('Please select a valid image file (PNG, JPG, or WebP).'));
      return;
    }
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => resolve({ img, url });
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Could not decode the selected image.'));
    };
    img.src = url;
  });
}

function bindDropzone({ dropzone, input, onFile }) {
  const openPicker = () => input.click();

  dropzone.addEventListener('click', (e) => {
    if (e.target.closest('button')) return;
    openPicker();
  });

  dropzone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      openPicker();
    }
  });

  input.addEventListener('change', () => {
    if (input.files && input.files[0]) {
      onFile(input.files[0]);
      input.value = '';
    }
  });

  dropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropzone.classList.add('is-dragover');
  });

  dropzone.addEventListener('dragleave', () => {
    dropzone.classList.remove('is-dragover');
  });

  dropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropzone.classList.remove('is-dragover');
    const file = e.dataTransfer?.files?.[0];
    if (file) onFile(file);
  });
}

// --- Create Flow ---
const createError = $('create-error');
const createResult = $('create-result');

async function handleCreateFile(file) {
  hideAlert(createError);
  try {
    const { img, url } = await loadImageFromFile(file);
    if (state.sourceObjectUrl) URL.revokeObjectURL(state.sourceObjectUrl);
    state.sourceImage = img;
    state.sourceObjectUrl = url;

    const baseName = file.name.replace(/\.[^.]+$/, '') || 'portrait';
    state.lastFileName = `${baseName}-facepay.png`;

    $('create-thumb').src = url;
    $('create-drop-empty').classList.add('hidden');
    $('create-drop-preview').classList.remove('hidden');
  } catch (err) {
    showAlert(createError, err.message);
  }
}

bindDropzone({
  dropzone: $('create-dropzone'),
  input: $('create-file-input'),
  onFile: handleCreateFile,
});

$('create-change-btn').addEventListener('click', (e) => {
  e.stopPropagation();
  $('create-file-input').click();
});

$('create-form').addEventListener('submit', (e) => {
  e.preventDefault();
  hideAlert(createError);

  if (!state.sourceImage) {
    showAlert(createError, 'Please upload a portrait photograph first.');
    return;
  }

  let upiUri;
  try {
    upiUri = buildUpiUri({
      pa: $('upi-id').value,
      pn: $('recipient-name').value,
      cu: 'INR',
    });
  } catch (err) {
    showAlert(createError, err.message);
    return;
  }

  const { width, height } = computeWorkingDimensions(
    state.sourceImage.naturalWidth,
    state.sourceImage.naturalHeight
  );

  const origCanvas = $('canvas-original');
  origCanvas.width = width;
  origCanvas.height = height;
  const origCtx = origCanvas.getContext('2d', { willReadFrequently: true });
  origCtx.drawImage(state.sourceImage, 0, 0, width, height);
  const origData = origCtx.getImageData(0, 0, width, height);

  try {
    const { imageData, psnr, repetitions } = embedWatermark(origData, upiUri);

    const wmCanvas = $('canvas-watermarked');
    wmCanvas.width = width;
    wmCanvas.height = height;
    wmCanvas.getContext('2d').putImageData(imageData, 0, 0);
    state.watermarkedCanvas = wmCanvas;

    renderQrToCanvas($('canvas-qr'), upiUri, { scale: 4, margin: 2 });
    $('upi-uri-display').textContent = upiUri;
    $('embed-metrics').textContent = `${width}×${height}px · ${psnr.toFixed(1)} dB PSNR · ${repetitions}× DCT redundancy`;

    createResult.classList.remove('hidden');
    createResult.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  } catch (err) {
    showAlert(createError, err.message);
  }
});

$('download-btn').addEventListener('click', () => {
  if (!state.watermarkedCanvas) return;
  state.watermarkedCanvas.toBlob((blob) => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = state.lastFileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, 'image/png');
});

$('test-scan-btn').addEventListener('click', () => {
  if (!state.watermarkedCanvas) return;
  state.watermarkedCanvas.toBlob((blob) => {
    if (!blob) return;
    const file = new File([blob], state.lastFileName, { type: 'image/png' });
    switchMode('scan', { autoCamera: false });
    handleScanFile(file);
  }, 'image/png');
});

// --- Scan & Pay Flow ---
const scanStatus = $('scan-status');
const scanResultCard = $('scan-result-card');
const payAmountInput = $('pay-amount');
const confirmCheckbox = $('confirm-checkbox');
const proceedPayBtn = $('proceed-pay-btn');
const payError = $('pay-error');

function resetScanResult() {
  state.decodedUpi = null;
  scanResultCard.classList.add('hidden');
  payAmountInput.value = '';
  confirmCheckbox.checked = false;
  $('pay-qr-wrap').classList.add('hidden');
  setPayLinksEnabled(false);
  hideAlert(payError);
}

function setPayLinksEnabled(enabled, params = null) {
  const appPills = document.querySelectorAll('.app-pill');
  const allLinks = [proceedPayBtn, ...appPills];

  for (const link of allLinks) {
    link.classList.toggle('is-disabled', !enabled);
    link.setAttribute('aria-disabled', String(!enabled));
    if (enabled && params) {
      const scheme = link.dataset.scheme || 'upi://pay';
      link.href = buildUpiUri({ ...params, scheme });
    } else {
      link.href = '#';
    }
  }
}

function updatePayButtonState() {
  const amt = Number(payAmountInput.value);
  const validAmt = Number.isFinite(amt) && amt > 0;
  const ready = Boolean(state.decodedUpi && validAmt && confirmCheckbox.checked);

  if (ready) {
    const params = {
      pa: state.decodedUpi.pa,
      pn: state.decodedUpi.pn,
      am: payAmountInput.value,
      cu: state.decodedUpi.cu || 'INR',
      tn: state.decodedUpi.tn,
    };
    setPayLinksEnabled(true, params);
    renderQrToCanvas($('canvas-pay-qr'), buildUpiUri(params), { scale: 3, margin: 2 });
    $('pay-qr-wrap').classList.remove('hidden');
  } else {
    setPayLinksEnabled(false);
    $('pay-qr-wrap').classList.add('hidden');
  }
}

payAmountInput.addEventListener('input', () => {
  hideAlert(payError);
  updatePayButtonState();
});

confirmCheckbox.addEventListener('change', () => {
  hideAlert(payError);
  updatePayButtonState();
});

function extractFromSource(source, width, height) {
  const offscreen = document.createElement('canvas');
  offscreen.width = width;
  offscreen.height = height;
  const ctx = offscreen.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(source, 0, 0, width, height);

  let extraction = extractWatermark(ctx.getImageData(0, 0, width, height));
  if (!extraction.found) {
    const target = computeWorkingDimensions(width, height);
    if (target.width !== width || target.height !== height) {
      offscreen.width = target.width;
      offscreen.height = target.height;
      ctx.drawImage(source, 0, 0, target.width, target.height);
      extraction = extractWatermark(ctx.getImageData(0, 0, target.width, target.height));
    }
  }
  return extraction;
}

function applyDecodedPayload(payload) {
  const parsed = parseUpiUri(payload);
  if (!parsed.valid) {
    showAlert(scanStatus, parsed.error || 'Extracted data is not a valid UPI payload.');
    return false;
  }

  state.decodedUpi = parsed;
  $('decoded-name').textContent = parsed.pn;
  $('decoded-upi').textContent = parsed.pa;
  if (parsed.am) {
    payAmountInput.value = parsed.am;
  }

  showAlert(scanStatus, 'Embedded UPI payment data extracted and verified.', 'success');
  scanResultCard.classList.remove('hidden');
  updatePayButtonState();
  return true;
}

async function handleScanFile(file) {
  stopCamera();
  hideAlert(scanStatus);
  resetScanResult();

  try {
    const { img, url } = await loadImageFromFile(file);
    if (state.scanObjectUrl) URL.revokeObjectURL(state.scanObjectUrl);
    state.scanObjectUrl = url;

    $('scan-thumb').src = url;
    $('scan-drop-empty').classList.add('hidden');
    $('scan-drop-preview').classList.remove('hidden');

    const extraction = extractFromSource(img, img.naturalWidth, img.naturalHeight);
    if (!extraction.found) {
      showAlert(
        scanStatus,
        'No FacePay watermark detected. Ensure the image is an unmodified FacePay PNG (compressed or resized images may lose embedded data).'
      );
      return;
    }

    applyDecodedPayload(extraction.payload);
  } catch (err) {
    showAlert(scanStatus, err.message);
  }
}

// --- Live Camera Auto-Scanning ---
const scanVideo = $('scan-video');
const cameraBadge = $('camera-badge');
let isScanningFrame = false;

function stopCamera() {
  if (state.cameraTimer) {
    clearInterval(state.cameraTimer);
    state.cameraTimer = null;
  }
  if (state.cameraStream) {
    for (const track of state.cameraStream.getTracks()) {
      track.stop();
    }
    state.cameraStream = null;
  }
  scanVideo.srcObject = null;
  isScanningFrame = false;
}

function scanCurrentVideoFrame() {
  if (isScanningFrame || !state.cameraStream || scanVideo.readyState < 2) return;
  const vw = scanVideo.videoWidth;
  const vh = scanVideo.videoHeight;
  if (!vw || !vh) return;

  isScanningFrame = true;
  try {
    // 1. Try full frame
    let extraction = extractFromSource(scanVideo, vw, vh);

    // 2. Try center reticle crop ratios (72% matching reticle, and 58%)
    if (!extraction.found) {
      const cropCanvas = document.createElement('canvas');
      const cropCtx = cropCanvas.getContext('2d', { willReadFrequently: true });
      for (const ratio of [0.72, 0.58]) {
        const cw = Math.round(vw * ratio);
        const ch = Math.round(vh * ratio);
        const sx = Math.round((vw - cw) / 2);
        const sy = Math.round((vh - ch) / 2);
        const target = computeWorkingDimensions(cw, ch);
        cropCanvas.width = target.width;
        cropCanvas.height = target.height;
        cropCtx.drawImage(scanVideo, sx, sy, cw, ch, 0, 0, target.width, target.height);
        extraction = extractWatermark(
          cropCtx.getImageData(0, 0, target.width, target.height)
        );
        if (extraction.found) break;
      }
    }

    if (extraction.found && applyDecodedPayload(extraction.payload)) {
      cameraBadge.textContent = 'Decoded!';
      stopCamera();
    }
  } finally {
    isScanningFrame = false;
  }
}

async function startCamera() {
  hideAlert(scanStatus);
  resetScanResult();
  stopCamera();

  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    cameraBadge.textContent = 'Camera unavailable';
    showAlert(
      scanStatus,
      'Live camera requires HTTPS or localhost. You can still upload a FacePay image below.'
    );
    return;
  }

  cameraBadge.textContent = 'Starting camera…';
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: { ideal: state.cameraFacing },
        width: { ideal: 1280 },
        height: { ideal: 1280 },
      },
      audio: false,
    });
    state.cameraStream = stream;
    scanVideo.srcObject = stream;
    await scanVideo.play();
    cameraBadge.textContent = 'Auto-scanning…';

    state.cameraTimer = setInterval(scanCurrentVideoFrame, 500);
  } catch (err) {
    const msg =
      err.name === 'NotAllowedError'
        ? 'Camera permission denied. Allow camera access or upload a FacePay image below.'
        : 'Could not start camera. You can upload a FacePay image below.';
    showAlert(scanStatus, msg);
    cameraBadge.textContent = 'Camera unavailable';
  }
}

bindDropzone({
  dropzone: $('scan-dropzone'),
  input: $('scan-file-input'),
  onFile: handleScanFile,
});

$('scan-change-btn').addEventListener('click', (e) => {
  e.stopPropagation();
  $('scan-file-input').click();
});

for (const link of [proceedPayBtn, ...document.querySelectorAll('.app-pill')]) {
  link.addEventListener('click', (e) => {
    hideAlert(payError);
    if (link.classList.contains('is-disabled') || !state.decodedUpi) {
      e.preventDefault();
      showAlert(payError, 'Please enter a valid amount and confirm the details above before proceeding.');
    }
  });
}

// --- Installable PWA Support ---
const installBtn = $('install-btn');

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  state.deferredInstallPrompt = e;
  installBtn.classList.remove('hidden');
});

installBtn.addEventListener('click', async () => {
  if (!state.deferredInstallPrompt) return;
  state.deferredInstallPrompt.prompt();
  await state.deferredInstallPrompt.userChoice;
  state.deferredInstallPrompt = null;
  installBtn.classList.add('hidden');
});

window.addEventListener('appinstalled', () => {
  state.deferredInstallPrompt = null;
  installBtn.classList.add('hidden');
});

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {
      // Service worker requires HTTP(S) or localhost; ignore on file://
    });
  });
}
