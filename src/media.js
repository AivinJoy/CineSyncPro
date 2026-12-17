/* CineSync Pro — local media: file load/unload, seek bar, tracks, fullscreen,
   keyboard shortcuts, playback buttons. */

import { SEEK_SECONDS } from './config.js';
import { session, media, sync as S } from './state.js';
import { roomScreen, videoContainer, videoPlayer, videoControls, noVideoOverlay, dropZone,
         videoFileInput, sampleMovieBtn, playPauseBtn, unloadVideoBtn, seekBarContainer, seekBar, seekBarFill,
         seekTooltip, currentTimeDisplay, durationDisplay, speedSelect, fullscreenBtn, audioTrackSelect,
         subTrackSelect, subtitleOverlay, subDelayControls, muteBtn, syncStatusText, syncPulseDot } from './dom.js';
import { showToast, formatTime } from './util.js';
import { on, emit } from './bus.js';
import { attachVideoEventLogging } from './debug.js';
import { broadcastData } from './net.js';
import { emitPlaybackAction, cancelBarrier } from './sync.js';
import { showPlaybackControls, autoHideControlsTimer, setLocalVolume, showVLCVisualHUD } from './controls.js';
import { detectAndPopulateMediaTracks, renderSubtitles, handleSubtitleFileUpload } from './subtitles.js';
import { toggleReactionTray } from './social.js';

// ---- File loading ----
export function handleVideoFileSelect(file) {
  if (media.videoObjectUrl) URL.revokeObjectURL(media.videoObjectUrl);

  media.loadedFileName = file.name;
  media.videoObjectUrl = URL.createObjectURL(file);
  videoPlayer.src = media.videoObjectUrl;
  videoContainer.classList.add('has-video');
  videoControls.classList.remove('hidden');
  videoControls.classList.remove('opacity-0', 'pointer-events-none');
  videoContainer.classList.add('controls-visible');
  noVideoOverlay.classList.add('hidden');
  unloadVideoBtn.classList.remove('hidden');

  showToast(`Opened movie: ${file.name}`, 'info');
  emit('system-msg', { text: `Selected movie: "${file.name}" 🎬` });
}

// Warn when someone's local copy can't be the same file as the host's —
// otherwise sync corrections silently fight them forever.
function checkFileMatch() {
  if (session.isHost || !media.hostFileInfo || !Number.isFinite(media.hostFileInfo.duration) ||
      !Number.isFinite(videoPlayer.duration) || !videoPlayer.duration) return;
  const key = `${Math.round(media.hostFileInfo.duration * 10)}:${Math.round(videoPlayer.duration * 10)}`;
  if (media.durationWarnedFor === key) return;
  if (Math.abs(videoPlayer.duration - media.hostFileInfo.duration) > 2) {
    media.durationWarnedFor = key;
    showToast(`Your movie runs ${formatTime(videoPlayer.duration)}, the host's runs ${formatTime(media.hostFileInfo.duration)} — different file?`, 'error');
    emit('system-msg', { text: '⚠️ File lengths differ — make sure everyone loaded the same movie.' });
  }
}

// What the host is playing — flag mismatched local copies.
on('file-info', ({ file }) => {
  if (!file) return;
  media.hostFileInfo = file;
  const key = `${file.name}|${file.duration}`;
  if (media.announcedFileInfo !== key) {
    media.announcedFileInfo = key;
    if (file.name) {
      emit('system-msg', { text: `Host is playing "${file.name}"${Number.isFinite(file.duration) ? ` (${formatTime(file.duration)})` : ''}` });
    }
  }
  checkFileMatch();
});

export function unloadVideo() {
  if (videoPlayer) {
    videoPlayer.pause();
    videoPlayer.removeAttribute('src');
    videoPlayer.load();
  }
  if (media.videoObjectUrl) {
    URL.revokeObjectURL(media.videoObjectUrl);
    media.videoObjectUrl = null;
  }
  media.loadedFileName = '';

  noVideoOverlay.classList.remove('hidden');
  unloadVideoBtn.classList.add('hidden');

  audioTrackSelect.innerHTML = '<option value="default">Audio: Default</option>';
  subTrackSelect.innerHTML = '<option value="off">Subtitles: OFF</option>';
  subtitleOverlay.classList.add('hidden');
  subDelayControls.classList.add('hidden');

  videoContainer.classList.remove('has-video', 'controls-visible');

  videoControls.classList.add('hidden');
  videoControls.classList.remove('opacity-0', 'pointer-events-none');
  clearTimeout(media.controlsTimeout);

  seekBar.value = 0;
  setFill(0); media.lastShownSec = -1; media.lastShownDur = -1;
  currentTimeDisplay.textContent = '00:00:00';
  durationDisplay.textContent = '00:00:00';

  showToast('Movie removed from player.', 'info');
  emit('system-msg', { text: 'Movie was unloaded from player 🗑️' });
}

videoPlayer.addEventListener('loadedmetadata', () => {
  detectAndPopulateMediaTracks();
  updateSeekBarProgress();
  if (session.isHost) {
    // Tell everyone what's playing so mismatched copies get flagged.
    media.hostFileInfo = { name: (media.loadedFileName || '').slice(0, 80), duration: Math.round(videoPlayer.duration * 10) / 10 };
    broadcastData({ type: 'FILE_INFO', file: media.hostFileInfo });
  } else {
    checkFileMatch();
  }
});

// Unsupported files (e.g. .mkv on Safari, HEVC almost anywhere) used to fail
// silently — tell the user what will actually play.
videoPlayer.addEventListener('error', () => {
  if (!videoPlayer.error || !videoPlayer.getAttribute('src')) return;
  showToast("This browser can't decode that file — MP4 (H.264/AAC) plays everywhere.", 'error');
});

attachVideoEventLogging();

// ---- Seek Bar Controls ----
export function setFill(p) { seekBarFill.style.transform = `scaleX(${Math.max(0, Math.min(100, p)) / 100})`; }

function updateSeekBarProgress() {
  const d = videoPlayer.duration;
  if (media.isSeeking || !Number.isFinite(d) || d <= 0) return;
  const t = videoPlayer.currentTime;
  const percent = (t / d) * 100;
  seekBar.value = percent;
  setFill(percent);
  const sec = Math.floor(t);
  if (sec !== media.lastShownSec) { media.lastShownSec = sec; currentTimeDisplay.textContent = formatTime(t); }
  if (Math.floor(d) !== media.lastShownDur) { media.lastShownDur = Math.floor(d); durationDisplay.textContent = formatTime(d); }
}

let uiRaf = 0;
function uiLoop() {
  updateSeekBarProgress();
  renderSubtitles();
  uiRaf = videoPlayer.paused ? 0 : requestAnimationFrame(uiLoop);
}
videoPlayer.addEventListener('play', () => { if (!uiRaf) uiRaf = requestAnimationFrame(uiLoop); });
['timeupdate', 'pause', 'seeked', 'ended'].forEach(ev =>
  videoPlayer.addEventListener(ev, () => { updateSeekBarProgress(); renderSubtitles(); }));

videoPlayer.addEventListener('seeked', () => {
  // Keep the requested position authoritative for a short settling window.
  if (Date.now() < S.seekSyncHoldUntil) {
    syncStatusText.textContent = 'SYNCED';
    syncPulseDot.className = 'w-2 h-2 rounded-full bg-emerald-400 animate-pulse';
  }
  updateSeekBarProgress();
});

seekBar.addEventListener('pointerdown', () => {
  media.isSeeking = true;
  clearTimeout(media.controlsTimeout);
  videoControls.classList.remove('opacity-0', 'pointer-events-none');
});
seekBar.addEventListener('input', () => {
  if (Number.isFinite(videoPlayer.duration) && videoPlayer.duration > 0) {
    const targetTime = (Number(seekBar.value) / 100) * videoPlayer.duration;
    setFill(Number(seekBar.value));
    currentTimeDisplay.textContent = formatTime(targetTime);
    // Preview only while dragging; committing every input event repeatedly
    // restarts decoder seeks and can make playback stutter or jump.
    seekBar.setAttribute('aria-valuetext', formatTime(targetTime));
  }
});
function finishSeeking() {
  if (!media.isSeeking) return;
  media.isSeeking = false;
  if (Number.isFinite(videoPlayer.duration) && videoPlayer.duration > 0) {
    const targetTime = Math.max(0, Math.min(videoPlayer.duration, (Number(seekBar.value) / 100) * videoPlayer.duration));
    videoPlayer.currentTime = targetTime;
    emitPlaybackAction('SEEK', { currentTime: targetTime });
    S.seekSyncHoldUntil = Date.now() + 1800;
    updateSeekBarProgress();
  }
  autoHideControlsTimer();
}
seekBar.addEventListener('change', finishSeeking);
seekBar.addEventListener('pointerup', () => seekBar.blur()); // so arrow keys go back to the player shortcuts
seekBar.addEventListener('pointerup', finishSeeking);
seekBar.addEventListener('pointercancel', finishSeeking);
seekBar.addEventListener('blur', finishSeeking);

seekBarContainer.addEventListener('mousemove', (e) => {
  const rect = seekBarContainer.getBoundingClientRect();
  const posPercent = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));

  if (!isNaN(videoPlayer.duration) && videoPlayer.duration > 0) {
    const hoverTime = posPercent * videoPlayer.duration;
    seekTooltip.textContent = formatTime(hoverTime);
    seekTooltip.style.left = `${posPercent * 100}%`;
  }
});

// ---- Playback Buttons ----
export function togglePlayback() {
  if (!videoPlayer.getAttribute('src')) return;
  if (videoPlayer.paused) {
    videoPlayer.play().catch(() => {});
    emitPlaybackAction('PLAY');
  } else {
    videoPlayer.pause();
    emitPlaybackAction('PAUSE');
  }
}
playPauseBtn.addEventListener('click', togglePlayback);

videoPlayer.addEventListener('play', () => {
  playPauseBtn.innerHTML = `<i class="fa-solid fa-pause text-xs sm:text-sm"></i>`;
});
videoPlayer.addEventListener('pause', () => {
  playPauseBtn.innerHTML = `<i class="fa-solid fa-play text-xs sm:text-sm ml-0.5"></i>`;
});

speedSelect.addEventListener('change', (e) => {
  const rate = parseFloat(e.target.value);
  S.baseRate = rate;
  videoPlayer.playbackRate = rate;
  emitPlaybackAction('RATE', { rate });
});

// ---- Fullscreen ----
fullscreenBtn.addEventListener('click', async () => {
  try {
    if (!document.fullscreenElement) {
      await videoContainer.requestFullscreen();
      try {
        if (screen.orientation?.lock) {
          await screen.orientation.lock('landscape');
        }
      } catch {
        // Some Android browsers do not allow orientation locking.
      }
    } else {
      await document.exitFullscreen();
    }
  } catch (error) {
    showToast('Fullscreen is unavailable in this browser.', 'info');
  }
});

document.addEventListener('fullscreenchange', () => {
  if (!document.fullscreenElement) {
    screen.orientation?.unlock?.();
  }
});

// ---- Drag and Drop Zone ----
dropZone.addEventListener('dragover', (e) => {
  e.preventDefault();
  dropZone.classList.add('drag-active');
});
dropZone.addEventListener('dragleave', () => {
  dropZone.classList.remove('drag-active');
});
dropZone.addEventListener('drop', (e) => {
  e.preventDefault();
  dropZone.classList.remove('drag-active');
  const files = e.dataTransfer.files;
  if (files.length > 0) {
    if (files[0].type.startsWith('video/') || files[0].name.endsWith('.mkv')) {
      handleVideoFileSelect(files[0]);
    } else if (files[0].name.endsWith('.srt') || files[0].name.endsWith('.vtt')) {
      handleSubtitleFileUpload(files[0]);
    }
  }
});

videoFileInput.addEventListener('change', (e) => {
  if (e.target.files[0]) handleVideoFileSelect(e.target.files[0]);
});

sampleMovieBtn.addEventListener('click', () => {
  media.loadedFileName = 'Demo clip (Big Buck Bunny)';
  videoPlayer.src = "https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/BigBuckBunny.mp4";
  videoContainer.classList.add('has-video', 'controls-visible');
  videoControls.classList.remove('hidden', 'opacity-0', 'pointer-events-none');
  noVideoOverlay.classList.add('hidden');
  unloadVideoBtn.classList.remove('hidden');
  showToast("Loaded Sample Demo Clip", 'info');
});

unloadVideoBtn.addEventListener('click', unloadVideo);

// ---- Native video-track selector (browser-dependent) ----
function refreshNativeVideoTracks() {
  const tracks = videoPlayer.videoTracks;
  if (!tracks || !tracks.length) return;
  let select = document.getElementById('videoTrackSelect');
  if (!select) {
    select = document.createElement('select');
    select.id = 'videoTrackSelect';
    select.className = 'bg-slate-900/90 border border-slate-700 text-slate-200 text-[10px] sm:text-xs rounded-lg px-1.5 py-1 outline-none max-w-[120px]';
    select.setAttribute('aria-label', 'Video track');
    speedSelect.parentElement.insertBefore(select, speedSelect);
  }
  select.replaceChildren();
  Array.from(tracks).forEach((track, index) => {
    const option = document.createElement('option');
    option.value = String(index);
    option.textContent = track.label || `Video ${index + 1}`;
    option.selected = !!track.selected;
    select.appendChild(option);
  });
  select.onchange = () => {
    Array.from(tracks).forEach((track, index) => { track.selected = index === Number(select.value); });
  };
}
videoPlayer.addEventListener('loadedmetadata', refreshNativeVideoTracks);
videoPlayer.addEventListener('play', refreshNativeVideoTracks);

// ---- Keyboard shortcuts (disabled while typing into form controls) ----
document.addEventListener('keydown', event => {
  const target = event.target;
  const typing = target instanceof HTMLElement &&
    (target.isContentEditable || /^(TEXTAREA|SELECT)$/.test(target.tagName) ||
     (target.tagName === 'INPUT' && target.type !== 'range'));
  if (typing || event.altKey || event.ctrlKey || event.metaKey) return;
  if (!roomScreen || roomScreen.classList.contains('hidden')) return;

  const key = event.key.toLowerCase();
  if (key === ' ' || key === 'arrowleft' || key === 'arrowright' ||
      key === 'arrowup' || key === 'arrowdown') event.preventDefault();

  if (key === ' ') {
    togglePlayback();
  } else if (key === 'arrowright' || key === 'arrowleft') {
    const direction = key === 'arrowright' ? 1 : -1;
    const duration = Number.isFinite(videoPlayer.duration) ? videoPlayer.duration : Infinity;
    const targetTime = Math.max(0, Math.min(duration, videoPlayer.currentTime + direction * 10));
    videoPlayer.currentTime = targetTime;
    emitPlaybackAction('SEEK', { currentTime: targetTime, source: 'keyboard' });
    showVLCVisualHUD(direction > 0 ? 'fa-forward' : 'fa-backward', `${direction > 0 ? '+' : '-'}10 seconds`, 100);
  } else if (key === 'arrowup' || key === 'arrowdown') {
    const direction = key === 'arrowup' ? 1 : -1;
    setLocalVolume(videoPlayer.volume + direction * 0.05);
  } else if (key === 'f') {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else videoContainer.requestFullscreen?.().catch(() => showToast('Fullscreen unavailable.', 'info'));
  } else if (key === 'm') {
    videoPlayer.muted = !videoPlayer.muted;
    muteBtn.innerHTML = videoPlayer.muted
      ? '<i class="fa-solid fa-volume-xmark"></i>'
      : '<i class="fa-solid fa-volume-high"></i>';
    showVLCVisualHUD(videoPlayer.muted ? 'fa-volume-xmark' : 'fa-volume-high',
      videoPlayer.muted ? 'Muted' : `Volume ${Math.round(videoPlayer.volume * 100)}%`,
      videoPlayer.muted ? 0 : videoPlayer.volume * 100);
  } else if (key === 'escape') {
    toggleReactionTray(false);
  }
}, { passive: false });

// Space on a focused button fires on key-up; keydown already handled it (avoids double toggle).
document.addEventListener('keyup', e => {
  if (e.key === ' ' && roomScreen && !roomScreen.classList.contains('hidden') &&
      !/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName || '')) e.preventDefault();
});
