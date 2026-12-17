/* CineSync Pro — subtitle engine: SRT/VTT parsing, embedded tracks, delay,
   per-frame rendering into the overlay. */

import { audioTrackSelect, subTrackSelect, subtitleOverlay, subtitleText, subDelayControls,
         subDelayValueDisplay, subDelayMinusBtn, subDelayPlusBtn, subDelayResetBtn,
         subtitleFileInput, videoPlayer } from './dom.js';
import { media } from './state.js';
import { showToast } from './util.js';
import { emit } from './bus.js';

// Track Switchers
export function detectAndPopulateMediaTracks() {
  audioTrackSelect.innerHTML = '';
  const audioTracks = videoPlayer.audioTracks;

  if (audioTracks && audioTracks.length > 0) {
    for (let i = 0; i < audioTracks.length; i++) {
      const tr = audioTracks[i];
      const opt = document.createElement('option');
      opt.value = i;
      opt.textContent = `Audio: ${tr.label || tr.language || 'Stream ' + (i + 1)}`;
      if (tr.enabled) opt.selected = true;
      audioTrackSelect.appendChild(opt);
    }
  } else {
    const opt = document.createElement('option');
    opt.value = "0";
    opt.textContent = "Audio: Main Track";
    audioTrackSelect.appendChild(opt);
  }

  populateSubtitleDropdown();
}

export function populateSubtitleDropdown() {
  subTrackSelect.innerHTML = '';

  const optOff = document.createElement('option');
  optOff.value = 'off';
  optOff.textContent = 'Subtitles: OFF';
  subTrackSelect.appendChild(optOff);

  if (media.subtitleCues.length > 0) {
    const optCustom = document.createElement('option');
    optCustom.value = 'custom';
    optCustom.textContent = `File: ${media.loadedSubFileName || 'Custom (.srt)'}`;
    subTrackSelect.appendChild(optCustom);
  }

  const textTracks = videoPlayer.textTracks;
  if (textTracks && textTracks.length > 0) {
    for (let i = 0; i < textTracks.length; i++) {
      const track = textTracks[i];
      track.mode = 'hidden';

      const opt = document.createElement('option');
      opt.value = `embedded_${i}`;
      opt.textContent = `Embedded: ${track.label || track.language || 'Track ' + (i + 1)}`;
      subTrackSelect.appendChild(opt);

      track.oncuechange = () => {
        if (media.activeSubTrackMode === `embedded_${i}`) {
          media.activeEmbeddedSubText = Array.from(track.activeCues || []).map(c => String(c.text).replace(/<[^>]*>/g, '')).join('\n');
          renderSubtitles();
        }
      };
    }
  }

  subTrackSelect.value = media.activeSubTrackMode;
}

audioTrackSelect.addEventListener('change', (e) => {
  const selectedIndex = parseInt(e.target.value);
  const audioTracks = videoPlayer.audioTracks;

  if (audioTracks && audioTracks[selectedIndex]) {
    for (let i = 0; i < audioTracks.length; i++) {
      audioTracks[i].enabled = (i === selectedIndex);
    }
    const label = audioTracks[selectedIndex].label || audioTracks[selectedIndex].language || `Stream ${selectedIndex + 1}`;
    showToast(`Switched Audio Track: ${label}`, 'info');
  }
});

subTrackSelect.addEventListener('change', (e) => {
  media.activeSubTrackMode = e.target.value;

  const textTracks = videoPlayer.textTracks;
  if (textTracks) {
    for (let i = 0; i < textTracks.length; i++) {
      textTracks[i].mode = 'hidden';
    }
  }

  if (media.activeSubTrackMode === 'off') {
    subtitleOverlay.classList.add('hidden');
    subDelayControls.classList.add('hidden');
    showToast("Subtitles OFF", "info");
  } else if (media.activeSubTrackMode === 'custom') {
    subDelayControls.classList.remove('hidden');
    subDelayControls.classList.add('flex');
    showToast("Switched to Custom Subtitles", "success");
    renderSubtitles();
  } else if (media.activeSubTrackMode.startsWith('embedded_')) {
    const trackIdx = parseInt(media.activeSubTrackMode.split('_')[1]);
    subDelayControls.classList.add('hidden');
    showToast(`Switched to Embedded Track #${trackIdx + 1}`, "info");
    renderSubtitles();
  }
});

// Subtitle File Engine
export function handleSubtitleFileUpload(file) {
  const reader = new FileReader();
  reader.onload = function (e) {
    const text = e.target.result;
    media.subtitleCues = parseSubtitleText(text);

    if (media.subtitleCues.length > 0) {
      media.loadedSubFileName = file.name;
      media.activeSubTrackMode = 'custom';

      populateSubtitleDropdown();
      subTrackSelect.value = 'custom';

      subDelayControls.classList.remove('hidden');
      subDelayControls.classList.add('flex');

      showToast(`Loaded ${media.subtitleCues.length} subtitles!`, 'success');
      emit('system-msg', { text: `Loaded subtitles: "${file.name}" 💬` });
      renderSubtitles();
    } else {
      showToast("Could not parse subtitle file.", "error");
    }
  };
  reader.readAsText(file);
}

export function parseSubtitleText(text) {
  const cues = [];
  const stripped = text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text; // drop UTF-8 BOM
  const normalized = stripped.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const blocks = normalized.split(/\n\n+/);

  blocks.forEach(block => {
    const lines = block.trim().split('\n');
    if (lines.length >= 2) {
      let timeLineIndex = lines.findIndex(l => l.includes('-->'));
      if (timeLineIndex !== -1) {
        const timeMatch = lines[timeLineIndex].match(/((?:\d{1,2}:)?\d{1,2}:\d{2}[.,]\d{1,3})\s*-->\s*((?:\d{1,2}:)?\d{1,2}:\d{2}[.,]\d{1,3})/);
        if (timeMatch) {
          const start = parseTimestampToSeconds(timeMatch[1]);
          const end = parseTimestampToSeconds(timeMatch[2]);
          const cueText = lines.slice(timeLineIndex + 1).map(l => l.replace(/<[^>]*>/g, '').replace(/\{\\an?\d\}/g, '').trim()).filter(Boolean).join('\n');

          if (!isNaN(start) && !isNaN(end) && cueText) {
            cues.push({ start, end, text: cueText });
          }
        }
      }
    }
  });

  return cues.sort((a, b) => a.start - b.start);
}

function parseTimestampToSeconds(str) {
  const p = str.replace(',', '.').split(':').map(parseFloat);
  if (p.some(Number.isNaN)) return NaN;
  return p.length === 3 ? p[0] * 3600 + p[1] * 60 + p[2] : p.length === 2 ? p[0] * 60 + p[1] : NaN;
}

export function hideSubs() { subtitleOverlay.classList.add('hidden'); media.lastSubText = null; }
export function setSubtitleText(text) {
  if (text !== media.lastSubText) {
    media.lastSubText = text;
    subtitleText.replaceChildren();
    text.split('\n').forEach((line, i) => {
      if (i) subtitleText.appendChild(document.createElement('br'));
      subtitleText.appendChild(document.createTextNode(line));
    });
  }
  subtitleOverlay.classList.remove('hidden');
}

export function renderSubtitles() {
  if (media.activeSubTrackMode === 'off') {
    if (media.lastSubText !== null || !subtitleOverlay.classList.contains('hidden')) hideSubs();
    return;
  }
  let text = '';
  if (media.activeSubTrackMode === 'custom') {
    const t = videoPlayer.currentTime - media.subtitleDelay;
    let c = media.subtitleCues[media.cueIdx];
    if (!c || t < c.start || t > c.end) {
      media.cueIdx = media.subtitleCues.findIndex(cue => t >= cue.start && t <= cue.end);
      c = media.cueIdx >= 0 ? media.subtitleCues[media.cueIdx] : null;
      if (media.cueIdx < 0) media.cueIdx = 0;
    }
    text = c ? c.text : '';
  } else if (media.activeSubTrackMode.startsWith('embedded_')) {
    text = media.activeEmbeddedSubText;
  }
  if (text) setSubtitleText(text);
  else if (media.lastSubText !== null) hideSubs();
}

// Subtitle Delay Offset Controls
subDelayMinusBtn.addEventListener('click', () => {
  media.subtitleDelay -= 0.5;
  subDelayValueDisplay.textContent = `${media.subtitleDelay >= 0 ? '+' : ''}${media.subtitleDelay.toFixed(1)}s`;
});

subDelayPlusBtn.addEventListener('click', () => {
  media.subtitleDelay += 0.5;
  subDelayValueDisplay.textContent = `${media.subtitleDelay >= 0 ? '+' : ''}${media.subtitleDelay.toFixed(1)}s`;
});

subDelayResetBtn.addEventListener('click', () => {
  media.subtitleDelay = 0;
  subDelayValueDisplay.textContent = `0.0s`;
});

subtitleFileInput.addEventListener('change', (e) => {
  if (e.target.files[0]) handleSubtitleFileUpload(e.target.files[0]);
});
