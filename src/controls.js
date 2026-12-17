/* CineSync Pro — control-bar visibility, VLC HUD, local brightness/volume. */

import { videoContainer, videoPlayer, videoControls, hudOverlay, hudIcon, hudText, hudBar,
         brightnessOverlay, volumeSlider, muteBtn, reactionTray, reactionTrayToggle } from './dom.js';
import { media, gestures } from './state.js';

export function showVLCVisualHUD(iconClass, text, percent) {
  hudIcon.className = `fa-solid ${iconClass} text-2xl text-indigo-400`;
  hudText.textContent = text;
  hudBar.style.width = `${Math.min(100, Math.max(0, percent))}%`;

  hudOverlay.classList.remove('opacity-0');
  clearTimeout(hudOverlay._timer);
  hudOverlay._timer = setTimeout(() => {
    hudOverlay.classList.add('opacity-0');
  }, 1200);
}

export function setLocalBrightness(val) {
  gestures.localBrightness = Math.max(0.2, Math.min(1.5, val));
  // Dim with an overlay (cheap); only a boost above 100% needs a CSS filter on the video.
  brightnessOverlay.style.opacity = gestures.localBrightness < 1 ? String(1 - gestures.localBrightness) : '0';
  videoPlayer.style.filter = gestures.localBrightness > 1 ? `brightness(${gestures.localBrightness})` : 'none';
  const displayPercent = Math.round(gestures.localBrightness * 100); // true percent: 100% = normal, up to 150% boost
  showVLCVisualHUD('fa-sun', `Brightness ${displayPercent}%`, (gestures.localBrightness / 1.5) * 100);
}

export function updateVolumeSliderVisual(value) {
  const percent = Math.max(0, Math.min(100, Number(value) * 100));
  volumeSlider.style.setProperty('--volume-percent', `${percent}%`);
  volumeSlider.style.background = `linear-gradient(to right, #818cf8 0%, #6366f1 ${percent}%, #334155 ${percent}%, #334155 100%)`;
  volumeSlider.setAttribute('aria-valuenow', String(Math.round(percent)));
}

export function setLocalVolume(val) {
  const vol = Math.max(0, Math.min(1, val));
  videoPlayer.volume = vol;
  volumeSlider.value = String(vol);
  updateVolumeSliderVisual(vol);
  videoPlayer.muted = (vol === 0);
  muteBtn.innerHTML = vol === 0 ? `<i class="fa-solid fa-volume-xmark"></i>` : `<i class="fa-solid fa-volume-high"></i>`;
  const displayPercent = Math.round(vol * 100);
  showVLCVisualHUD(vol === 0 ? 'fa-volume-xmark' : 'fa-volume-high', `Volume ${displayPercent}%`, displayPercent);
}

export function showPlaybackControls() {
  if (!videoContainer.classList.contains('has-video')) return;

  clearTimeout(media.controlsTimeout);

  videoControls.classList.remove('hidden', 'opacity-0', 'pointer-events-none');
  videoContainer.classList.add('controls-visible');

  autoHideControlsTimer();
}

export function hidePlaybackControls() {
  clearTimeout(media.controlsTimeout);

  if (videoPlayer.paused) return;

  videoControls.classList.add('opacity-0', 'pointer-events-none');
  videoContainer.classList.remove('controls-visible');
  reactionTray.classList.remove('open');
  reactionTray.setAttribute('aria-hidden', 'true');
  reactionTrayToggle.setAttribute('aria-expanded', 'false');
}

export function togglePlaybackControls() {
  if (videoControls.classList.contains('opacity-0')) {
    showPlaybackControls();
  } else {
    hidePlaybackControls();
  }
}

export function autoHideControlsTimer() {
  clearTimeout(media.controlsTimeout);

  if (!videoContainer.classList.contains('has-video') || videoPlayer.paused) {
    return;
  }

  media.controlsTimeout = setTimeout(() => {
    hidePlaybackControls();
  }, 2500);
}

// While playing, controls fade out; any pause brings them back.
videoPlayer.addEventListener('play', () => {
  videoContainer.classList.add('controls-visible');
  autoHideControlsTimer();
});

videoPlayer.addEventListener('pause', () => {
  clearTimeout(media.controlsTimeout);
  if (videoContainer.classList.contains('has-video')) {
    videoControls.classList.remove('hidden', 'opacity-0', 'pointer-events-none');
    videoContainer.classList.add('controls-visible');
  }
});

// Desktop: moving the mouse or clicking the player reveals the controls.
videoContainer.addEventListener('mousemove', () => {
  if (!gestures.mobileGestureDevice) showPlaybackControls();
});
videoContainer.addEventListener('pointerdown', (event) => {
  if (event.pointerType === 'mouse' && !event.target.closest('#videoControls, #reactionTray, #reactionTrayToggle, #mobileLeaveRoomBtn')) {
    showPlaybackControls();
  }
});

// Reaction button + Leave follow the control panel: both show/hide together.
['loadedmetadata', 'pause'].forEach(ev => videoPlayer.addEventListener(ev, () => {
  if (videoContainer.classList.contains('has-video')) videoContainer.classList.add('controls-visible');
}));

// Local volume UI (the slider is local-only by design).
volumeSlider.addEventListener('input', (e) => {
  updateVolumeSliderVisual(parseFloat(e.target.value));
  setLocalVolume(parseFloat(e.target.value));
});
updateVolumeSliderVisual(Number(volumeSlider.value || 1));

muteBtn.addEventListener('click', () => {
  if (videoPlayer.muted) setLocalVolume(videoPlayer.volume || 0.5);
  else setLocalVolume(0);
});

// Reserve room under the video for the control panel on phones so it never
// covers the picture.
if ('ResizeObserver' in window) {
  new ResizeObserver(() => videoContainer.style.setProperty('--ctrl-h', `${videoControls.offsetHeight}px`)).observe(videoControls);
}
