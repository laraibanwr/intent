import Hls from 'hls.js';
import {
  Captions,
  Maximize,
  Minimize,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  PLAYBACK_SPEEDS,
  VIDEO_QUALITIES,
  type AudioStreamOption,
  type DefaultQuality,
  type PlaybackSpeed,
  type StreamOption,
  type VideoDetail,
  type VideoQualityOption,
} from '../types/intent';
import { formatDuration } from '../utils/format';
import { PlayerLoadingOverlay } from './PlayerLoadingOverlay';

interface MinimalPlayerProps {
  video: VideoDetail;
  thumbnailUrl?: string;
  defaultQuality: DefaultQuality;
  defaultSpeed: PlaybackSpeed;
  initialTime?: number;
  initialSpeed?: PlaybackSpeed;
  initialQuality?: VideoQualityOption;
  onRetryStream?: () => void;
  onProgressUpdate?: (watchedSeconds: number, durationSeconds: number) => void;
  onPlaybackStateChange?: (state: {
    currentTime: number;
    speed: PlaybackSpeed;
    quality: VideoQualityOption;
  }) => void;
}

interface WebkitHTMLVideoElement extends HTMLVideoElement {
  webkitEnterFullscreen?: () => void;
  webkitSupportsFullscreen?: boolean;
  webkitDisplayingFullscreen?: boolean;
}

type ActiveMenu = 'none' | 'speed' | 'quality';
type PlayerMode = 'dual' | 'hls' | 'muxed';
type BufferingPreview = 'frame' | 'thumbnail';
type VideoSlot = 0 | 1;

const TARGET_HEIGHT: Record<Exclude<VideoQualityOption, 'auto'>, number> = {
  '360p': 360,
  '480p': 480,
  '720p': 720,
  '1080p': 1080,
};

function normalizeLevelHeight(width: number, height: number): number {
  const effective = Math.max(
    height,
    width > 0 ? Math.round((width * 9) / 16) : 0,
  );
  if (effective >= 1000) return 1080;
  if (effective >= 680) return 720;
  if (effective >= 450) return 480;
  if (effective >= 340) return 360;
  if (effective >= 220) return 240;
  return 144;
}

function isHlsStream(stream: StreamOption): boolean {
  return (
    stream.format.toUpperCase() === 'HLS' ||
    stream.mimeType.toLowerCase().includes('mpegurl') ||
    stream.url.toLowerCase().includes('.m3u8')
  );
}

function getVideoOnlyPool(streams: StreamOption[]): StreamOption[] {
  const videoOnly = streams.filter((s) => s.videoOnly && !isHlsStream(s));
  const h264Mp4 = videoOnly.filter((s) => {
    const mime = s.mimeType.toLowerCase();
    return mime.includes('mp4') && mime.includes('avc1');
  });
  if (h264Mp4.length > 0) {
    return h264Mp4;
  }
  const mp4Pool = videoOnly.filter((s) =>
    s.mimeType.toLowerCase().includes('mp4'),
  );
  return mp4Pool.length > 0 ? mp4Pool : videoOnly;
}

function findBestVideoOnlyStream(
  streams: StreamOption[],
  quality: VideoQualityOption,
): StreamOption | null {
  const pool = getVideoOnlyPool(streams);
  if (pool.length === 0) {
    return null;
  }
  const target = quality === 'auto' ? 720 : TARGET_HEIGHT[quality];
  const exactMatches = pool
    .filter((s) => s.height === target || s.quality.includes(`${target}p`))
    .sort((a, b) => b.bitrate - a.bitrate);
  if (exactMatches.length > 0) {
    return exactMatches[0];
  }

  const sortedByClosest = [...pool].sort((a, b) => {
    const aH = a.height ?? 360;
    const bH = b.height ?? 360;
    const diffA = Math.abs(aH - target);
    const diffB = Math.abs(bH - target);
    if (diffA !== diffB) {
      return diffA - diffB;
    }
    return b.bitrate - a.bitrate;
  });
  return sortedByClosest[0];
}

function orderAudioStreams(
  audioStreams: AudioStreamOption[],
): AudioStreamOption[] {
  const m4a = audioStreams
    .filter(
      (a) =>
        a.format.toUpperCase() === 'M4A' ||
        a.mimeType.toLowerCase().includes('mp4'),
    )
    .sort((a, b) => b.bitrate - a.bitrate);
  const others = audioStreams
    .filter(
      (a) =>
        a.format.toUpperCase() !== 'M4A' &&
        !a.mimeType.toLowerCase().includes('mp4'),
    )
    .sort((a, b) => b.bitrate - a.bitrate);

  const seen = new Set<string>();
  const ordered: AudioStreamOption[] = [];
  for (const item of [...m4a, ...others]) {
    if (!seen.has(item.url)) {
      seen.add(item.url);
      ordered.push(item);
    }
  }
  return ordered;
}

function findMuxedStreamForQuality(
  streams: StreamOption[],
  quality: VideoQualityOption,
): StreamOption | null {
  const muxed = streams.filter((s) => !s.videoOnly && !isHlsStream(s));
  if (muxed.length === 0) {
    return null;
  }
  const target = quality === 'auto' ? 720 : TARGET_HEIGHT[quality];
  const exact = muxed.find(
    (s) => s.height === target || s.quality.includes(`${target}p`),
  );
  return exact ?? muxed[0];
}

function waitForVideoAtPosition(
  video: HTMLVideoElement,
  getPosition: () => number,
  isPlaying: () => boolean,
  onReady: () => void,
): () => void {
  const target = () => Math.min(
    getPosition(),
    Number.isFinite(video.duration) ? video.duration : Number.POSITIVE_INFINITY,
  );
  const check = () => {
    if (
      !video.seeking &&
      video.readyState >= (isPlaying() ? 3 : 2) &&
      Math.abs(video.currentTime - target()) <= 0.1
    ) {
      onReady();
    }
  };
  const seek = () => {
    if (Math.abs(video.currentTime - target()) > 0.08) {
      video.currentTime = target();
    }
    check();
  };

  video.addEventListener('loadedmetadata', seek);
  video.addEventListener('loadeddata', check);
  video.addEventListener('seeked', check);
  video.addEventListener('canplay', check);
  return () => {
    video.removeEventListener('loadedmetadata', seek);
    video.removeEventListener('loadeddata', check);
    video.removeEventListener('seeked', check);
    video.removeEventListener('canplay', check);
  };
}

function hasBufferedPosition(media: HTMLMediaElement, time: number): boolean {
  for (let i = 0; i < media.buffered.length; i += 1) {
    if (media.buffered.start(i) <= time && media.buffered.end(i) >= time + 0.15) {
      return true;
    }
  }
  return false;
}

export function MinimalPlayer({
  video,
  thumbnailUrl = video.thumbnailUrl,
  defaultQuality,
  defaultSpeed,
  initialTime,
  initialSpeed,
  initialQuality,
  onRetryStream,
  onProgressUpdate,
  onPlaybackStateChange,
}: MinimalPlayerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<WebkitHTMLVideoElement>(null);
  const videoSlotsRef = useRef<[WebkitHTMLVideoElement | null, WebkitHTMLVideoElement | null]>([null, null]);
  const activeVideoSlotRef = useRef<VideoSlot>(0);
  const standbyCleanupRef = useRef<(() => void) | null>(null);
  const [activeVideoSlot, setActiveVideoSlot] = useState<VideoSlot>(0);
  const bindVideoSlot = useCallback((slot: VideoSlot, element: WebkitHTMLVideoElement | null) => {
    videoSlotsRef.current[slot] = element;
    if (activeVideoSlotRef.current === slot) videoRef.current = element;
  }, []);
  const bindFirstVideo = useCallback((element: WebkitHTMLVideoElement | null) => {
    bindVideoSlot(0, element);
  }, [bindVideoSlot]);
  const bindSecondVideo = useCallback((element: WebkitHTMLVideoElement | null) => {
    bindVideoSlot(1, element);
  }, [bindVideoSlot]);
  const qualityFrameRef = useRef<HTMLCanvasElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const hlsRef = useRef<Hls | null>(null);
  const hideTimerRef = useRef<number | null>(null);
  const isDraggingScrubberRef = useRef(false);
  const totalPlayedSecondsRef = useRef(0);
  const initialResumeTime =
    typeof initialTime === 'number' && Number.isFinite(initialTime) && initialTime > 1
      ? initialTime
      : 0;
  const lastPlaybackTimeRef = useRef(initialResumeTime);
  const lastReportedAtRef = useRef(0);
  const lastStatePersistAtRef = useRef(0);
  const prevVideoIdRef = useRef(video.id);
  const pendingInitialSeekRef = useRef<number | null>(
    initialResumeTime > 0 ? initialResumeTime : null,
  );
  const pendingVideoSeekRef = useRef<number | null>(initialResumeTime > 0 ? initialResumeTime : null);
  const videoResyncPendingRef = useRef(false);
  const handoffCleanupRef = useRef<(() => void) | null>(null);
  const activeAudioUrlRef = useRef<string | null>(null);
  const activeVideoUrlRef = useRef<string | null>(null);
  const hasAutoStartedRef = useRef(false);
  const positionChangePendingRef = useRef(false);
  const positionChangeShouldPlayRef = useRef(false);
  const requestedPositionRef = useRef<number | null>(null);

  const [quality, setQuality] = useState<VideoQualityOption>(
    initialQuality ?? defaultQuality,
  );
  const [audioCandidateIndex, setAudioCandidateIndex] = useState(0);
  const [videoCandidateIndex, setVideoCandidateIndex] = useState(0);
  const [forceHlsFallback, setForceHlsFallback] = useState(false);

  const orderedAudioStreams = useMemo(
    () => orderAudioStreams(video.audioStreams),
    [video.audioStreams],
  );
  const orderedVideoOnlyStreams = useMemo(() => {
    const pool = getVideoOnlyPool(video.videoStreams);
    if (pool.length === 0) return [];
    const target = quality === 'auto' ? 360 : TARGET_HEIGHT[quality];
    return [...pool].sort((a, b) => {
      const aH = a.height ?? 360;
      const bH = b.height ?? 360;
      const diffA = Math.abs(aH - target);
      const diffB = Math.abs(bH - target);
      if (diffA !== diffB) {
        return diffA - diffB;
      }
      return quality === 'auto' ? a.bitrate - b.bitrate : b.bitrate - a.bitrate;
    });
  }, [quality, video.videoStreams]);

  const orderedVideoOnlyStreamsRef = useRef(orderedVideoOnlyStreams);
  useEffect(() => {
    orderedVideoOnlyStreamsRef.current = orderedVideoOnlyStreams;
  }, [orderedVideoOnlyStreams]);

  const bestAudioStream =
    orderedAudioStreams[audioCandidateIndex] ?? orderedAudioStreams[0] ?? null;
  const currentVideoOnlyStream =
    orderedVideoOnlyStreams[videoCandidateIndex] ?? null;
  const hasSeparateDualTracks = Boolean(
    !forceHlsFallback && bestAudioStream && currentVideoOnlyStream,
  );
  const dualAvailableHeights = useMemo(() => {
    const pool = getVideoOnlyPool(video.videoStreams);
    return Array.from(
      new Set(
        pool
          .map((s) => s.height ?? 0)
          .filter((h) => Number.isFinite(h) && h > 0),
      ),
    ).sort((a, b) => a - b);
  }, [video.videoStreams]);

  const effectiveHlsUrl = useMemo(
    () =>
      video.hlsUrl ??
      video.videoStreams.find((s) => isHlsStream(s))?.url ??
      null,
    [video.hlsUrl, video.videoStreams],
  );

  const playerMode: PlayerMode = hasSeparateDualTracks
    ? 'dual'
    : effectiveHlsUrl
      ? 'hls'
      : 'muxed';

  const [isPlaying, setIsPlaying] = useState(false);
  const [isBuffering, setIsBuffering] = useState(true);
  const [isVideoBuffering, setIsVideoBuffering] = useState(true);
  const [hasVideoFrame, setHasVideoFrame] = useState(false);
  const [hasStartedPlayback, setHasStartedPlayback] = useState(false);
  const [bufferingPreview, setBufferingPreview] = useState<
    BufferingPreview | null
  >(null);
  const [currentTime, setCurrentTime] = useState(initialResumeTime);
  const [scrubTime, setScrubTime] = useState<number | null>(null);
  const [duration, setDuration] = useState(video.durationSeconds || 0);
  const [bufferedEnd, setBufferedEnd] = useState(0);
  const [speed, setSpeed] = useState<PlaybackSpeed>(initialSpeed ?? defaultSpeed);
  const speedRef = useRef(speed);
  const [captionsEnabled, setCaptionsEnabled] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [activeMenu, setActiveMenu] = useState<ActiveMenu>('none');
  const [playerError, setPlayerError] = useState<string | null>(null);
  const [hlsHeights, setHlsHeights] = useState<number[]>([]);

  const primarySubtitle = useMemo(() => {
    if (video.subtitles.length === 0) {
      return null;
    }
    const english = video.subtitles.find((s) =>
      s.code.toLowerCase().startsWith('en'),
    );
    return english ?? video.subtitles[0];
  }, [video.subtitles]);

  const cancelPendingHandoff = useCallback(() => {
    if (handoffCleanupRef.current) {
      handoffCleanupRef.current();
      handoffCleanupRef.current = null;
    }
    videoResyncPendingRef.current = false;
    positionChangePendingRef.current = false;
    requestedPositionRef.current = null;
  }, []);

  const cancelStandby = useCallback(() => {
    standbyCleanupRef.current?.();
    standbyCleanupRef.current = null;
  }, []);

  useEffect(() => {
    const inactive = videoSlotsRef.current[activeVideoSlot === 0 ? 1 : 0];
    if (inactive?.hasAttribute('src') && !standbyCleanupRef.current) {
      inactive.removeAttribute('src');
      inactive.load();
    }
  }, [activeVideoSlot]);

  useEffect(() => {
    if (captionsEnabled) cancelStandby();
  }, [captionsEnabled, cancelStandby]);

  const clearHideTimer = useCallback(() => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }, []);

  const scheduleHideControls = useCallback(() => {
    clearHideTimer();
    if (!isPlaying || activeMenu !== 'none') {
      return;
    }
    hideTimerRef.current = window.setTimeout(() => {
      setControlsVisible(false);
    }, 3000);
  }, [activeMenu, clearHideTimer, isPlaying]);

  const revealControls = useCallback(() => {
    setControlsVisible(true);
    scheduleHideControls();
  }, [scheduleHideControls]);

  useEffect(() => {
    scheduleHideControls();
    return clearHideTimer;
  }, [isPlaying, activeMenu, scheduleHideControls, clearHideTimer]);

  const getMasterElement = useCallback((): HTMLMediaElement | null => {
    return playerMode === 'dual' ? audioRef.current : videoRef.current;
  }, [playerMode]);

  // Reset UI state cleanly when switching to a different video
  useEffect(() => {
    if (prevVideoIdRef.current === video.id) {
      return;
    }
    prevVideoIdRef.current = video.id;
    pendingInitialSeekRef.current = null;
    pendingVideoSeekRef.current = null;
    isDraggingScrubberRef.current = false;
    totalPlayedSecondsRef.current = 0;
    lastPlaybackTimeRef.current = 0;
    lastReportedAtRef.current = 0;
    lastStatePersistAtRef.current = 0;
    hasAutoStartedRef.current = false;
    positionChangeShouldPlayRef.current = false;
    cancelPendingHandoff();
    cancelStandby();

    const timer = window.setTimeout(() => {
      setAudioCandidateIndex(0);
      setVideoCandidateIndex(0);
      setForceHlsFallback(false);
      setHasStartedPlayback(false);
      setHasVideoFrame(false);
      setIsPlaying(false);
      setIsBuffering(true);
      setIsVideoBuffering(true);
      setBufferingPreview(null);
      setScrubTime(null);
      setSpeed(defaultSpeed);
      setQuality(defaultQuality);
      setCaptionsEnabled(false);
      setCurrentTime(0);
      setDuration(video.durationSeconds || 0);
      setBufferedEnd(0);
      setPlayerError(null);
      setActiveMenu('none');
      setControlsVisible(false);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [
    video.id,
    video.durationSeconds,
    defaultQuality,
    defaultSpeed,
    cancelPendingHandoff,
    cancelStandby,
  ]);

  // Initialize playback pipeline:
  // Primary: Dual synchronized (<audio> master + muted <video> canvas) for background/lockscreen audio
  // Fallback: Combined HLS (hls.js / Safari native HLS) or progressive muxed <video>
  useEffect(() => {
    const videoEl = videoRef.current;
    const audioEl = audioRef.current;
    const videoSlots = [...videoSlotsRef.current];
    if (!videoEl) {
      return;
    }

    let cancelled = false;
    cancelPendingHandoff();

    if (hlsRef.current) {
      hlsRef.current.destroy();
      hlsRef.current = null;
    }

    const startTimeout = window.setTimeout(() => {
      if (cancelled) {
        return;
      }
      setHlsHeights([]);
      setPlayerError(null);
      const activeEl = playerMode === 'dual' ? audioEl : videoEl;
      setIsBuffering(!activeEl || activeEl.readyState < 3);
    }, 0);

    if (playerMode === 'dual' && audioEl && bestAudioStream) {
      const initialVideoStream =
        orderedVideoOnlyStreamsRef.current[0] ??
        findBestVideoOnlyStream(video.videoStreams, defaultQuality);

      if (activeAudioUrlRef.current !== bestAudioStream.url) {
        activeAudioUrlRef.current = bestAudioStream.url;
        audioEl.src = bestAudioStream.url;
        audioEl.playbackRate = speed;
        audioEl.muted = isMuted;
      }

      if (initialVideoStream) {
        videoEl.muted = true;
        if (activeVideoUrlRef.current !== initialVideoStream.url) {
          activeVideoUrlRef.current = initialVideoStream.url;
          videoEl.src = initialVideoStream.url;
          videoEl.playbackRate = speed;
        }
      }
    } else {
      activeAudioUrlRef.current = null;
      if (audioEl) {
        audioEl.pause();
      }
      videoEl.muted = isMuted;

      const canUseNativeHls =
        videoEl.canPlayType('application/vnd.apple.mpegurl') !== '';

      if (effectiveHlsUrl && Hls.isSupported()) {
        activeVideoUrlRef.current = null;
        const hls = new Hls({
          autoStartLoad: false,
          enableWorker: true,
          lowLatencyMode: false,
          startFragPrefetch: true,
          maxBufferLength: 30,
          maxMaxBufferLength: 60,
          backBufferLength: 30,
          fragLoadingMaxRetry: 4,
        });
        hlsRef.current = hls;
        let networkRetryCount = 0;

        hls.on(Hls.Events.MANIFEST_PARSED, (_event, data) => {
          if (cancelled) {
            return;
          }
          const heights = Array.from(
            new Set(
              data.levels
                .map((lvl) => normalizeLevelHeight(lvl.width, lvl.height))
                .filter((h) => Number.isFinite(h) && h > 0),
            ),
          ).sort((a, b) => a - b);
          setHlsHeights(heights);

          if (quality !== 'auto') {
            const target = TARGET_HEIGHT[quality];
            const idx = data.levels.findIndex(
              (lvl) => normalizeLevelHeight(lvl.width, lvl.height) === target,
            );
            if (idx !== -1) {
              hls.startLevel = idx;
              hls.loadLevel = idx;
            }
          }
          hls.startLoad(pendingInitialSeekRef.current ?? -1);
        });

        hls.on(Hls.Events.ERROR, (_event, data) => {
          if (cancelled || !data.fatal) {
            return;
          }
          if (
            data.type === Hls.ErrorTypes.NETWORK_ERROR &&
            networkRetryCount < 2
          ) {
            networkRetryCount += 1;
            hls.startLoad();
          } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
            hls.recoverMediaError();
          } else {
            setPlayerError(
              'Unable to play this video stream. Tap Retry to reload.',
            );
            setIsBuffering(false);
          }
        });

        hls.loadSource(effectiveHlsUrl);
        hls.attachMedia(videoEl);
      } else if (effectiveHlsUrl && canUseNativeHls) {
        activeVideoUrlRef.current = effectiveHlsUrl;
        videoEl.src = effectiveHlsUrl;
      } else {
        const muxed = findMuxedStreamForQuality(
          video.videoStreams,
          quality,
        );
        if (muxed) {
          activeVideoUrlRef.current = muxed.url;
          videoEl.src = muxed.url;
        } else {
          window.setTimeout(() => {
            if (!cancelled) {
              setPlayerError(
                'No compatible video stream was found for this video.',
              );
              setIsBuffering(false);
            }
          }, 0);
        }
      }
    }

    return () => {
      cancelled = true;
      window.clearTimeout(startTimeout);
      cancelPendingHandoff();
      cancelStandby();
      activeAudioUrlRef.current = null;
      activeVideoUrlRef.current = null;
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
      if (audioEl) {
        audioEl.pause();
      }
      videoSlots.forEach((element) => element?.pause());
    };
    // Re-initialize only when video payload, playerMode, master audio, or HLS fallback changes.
    // Video quality changes swap videoEl seamlessly without resetting master <audio>.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [video, playerMode, bestAudioStream?.url, effectiveHlsUrl, forceHlsFallback]);

  // Fallback video candidate advance on video element error (keeps master <audio> intact)
  useEffect(() => {
    if (playerMode !== 'dual' || videoCandidateIndex === 0) {
      return;
    }
    const videoEl = videoRef.current;
    const candidate = orderedVideoOnlyStreamsRef.current[videoCandidateIndex];
    if (!videoEl || !candidate || activeVideoUrlRef.current === candidate.url) {
      return;
    }
    activeVideoUrlRef.current = candidate.url;
    videoEl.muted = true;
    videoEl.src = candidate.url;
    videoEl.playbackRate = speed;
  }, [playerMode, videoCandidateIndex, speed]);

  // Apply mute state without resetting playback
  useEffect(() => {
    if (playerMode === 'dual') {
      if (audioRef.current) {
        audioRef.current.muted = isMuted;
      }
      if (videoRef.current) {
        videoRef.current.muted = true;
      }
    } else if (videoRef.current) {
      videoRef.current.muted = isMuted;
    }
  }, [isMuted, playerMode]);

  // Apply playback speed cleanly to active elements
  useEffect(() => {
    speedRef.current = speed;
    if (audioRef.current) {
      audioRef.current.playbackRate = speed;
    }
    if (videoRef.current) {
      videoRef.current.playbackRate = speed;
    }
  }, [speed]);

  const startDualPlaybackWhenReady = useCallback(() => {
    const audioEl = audioRef.current;
    const videoEl = videoRef.current;
    if (
      playerMode !== 'dual' ||
      hasAutoStartedRef.current ||
      positionChangePendingRef.current ||
      document.visibilityState !== 'visible' ||
      !audioEl ||
      audioEl.seeking ||
      audioEl.readyState < 3 ||
      !videoEl ||
      videoEl.seeking ||
      videoEl.readyState < 3
    ) {
      return;
    }

    if (Math.abs(videoEl.currentTime - audioEl.currentTime) > 0.1) {
      const targetTime = Number.isFinite(videoEl.duration)
        ? Math.min(audioEl.currentTime, videoEl.duration)
        : audioEl.currentTime;
      if (Math.abs(videoEl.currentTime - targetTime) > 0.08) {
        videoEl.currentTime = targetTime;
        return;
      }
    }

    hasAutoStartedRef.current = true;
    void audioEl.play().catch(() => {
      setHasStartedPlayback(true);
      setControlsVisible(true);
    });
  }, [playerMode]);

  const switchToHlsFallback = useCallback(() => {
    const audioEl = audioRef.current;
    pendingInitialSeekRef.current = requestedPositionRef.current ??
      (audioEl?.currentTime || pendingInitialSeekRef.current);
    if ((audioEl && !audioEl.paused) || positionChangeShouldPlayRef.current) {
      hasAutoStartedRef.current = false;
    }
    setIsBuffering(true);
    setForceHlsFallback(true);
  }, []);

  const handleDualVideoUnavailable = useCallback(() => {
    if (document.visibilityState !== 'visible') return;
    if (effectiveHlsUrl && !forceHlsFallback) {
      switchToHlsFallback();
      return;
    }
    cancelPendingHandoff();
    audioRef.current?.pause();
    setIsPlaying(false);
    setIsVideoBuffering(false);
    setPlayerError('Video stream failed to load. Tap Retry to reload.');
  }, [cancelPendingHandoff, effectiveHlsUrl, forceHlsFallback, switchToHlsFallback]);

  // Smooth foreground drift correction against master <audio>
  const syncVideoToMasterAudio = useCallback(() => {
    if (playerMode !== 'dual') {
      return;
    }
    const audioEl = audioRef.current;
    const videoEl = videoRef.current;
    if (!audioEl || !videoEl) {
      return;
    }
    if (
      document.visibilityState !== 'visible' ||
      videoResyncPendingRef.current
    ) {
      return;
    }

    if (audioEl.paused) {
      if (!videoEl.paused) {
        videoEl.pause();
      }
      if (
        !videoEl.seeking &&
        videoEl.readyState >= 1 &&
        pendingInitialSeekRef.current === null &&
        Math.abs(audioEl.currentTime - videoEl.currentTime) > 0.25
      ) {
        videoEl.currentTime = audioEl.currentTime;
      }
      return;
    }

    if (videoEl.readyState < 2 || videoEl.seeking) {
      return;
    }

    const drift = audioEl.currentTime - videoEl.currentTime;
    const absDrift = Math.abs(drift);

    if (absDrift > 0.25) {
      videoEl.currentTime = audioEl.currentTime;
      videoEl.playbackRate = speed;
      return;
    }

    if (videoEl.paused) {
      void videoEl.play().catch(() => {});
    }
    if (absDrift > 0.03) {
      const nudge = drift > 0 ? 1.03 : 0.97;
      videoEl.playbackRate = Math.min(2.5, Math.max(0.5, speed * nudge));
    } else if (absDrift <= 0.02 && videoEl.playbackRate !== speed) {
      videoEl.playbackRate = speed;
    }
  }, [playerMode, speed]);

  // High-frequency foreground drift check (ensures micro-nudges settle promptly without audio interruption)
  useEffect(() => {
    if (playerMode !== 'dual' || !isPlaying) {
      return;
    }
    const interval = window.setInterval(() => {
      syncVideoToMasterAudio();
    }, 250);
    return () => window.clearInterval(interval);
  }, [playerMode, isPlaying, syncVideoToMasterAudio]);

  // Seamless Lock / Unlock & Background / Foreground Handoff
  useEffect(() => {
    if (playerMode !== 'dual') {
      return;
    }

    const onVisibilityChange = (): void => {
      const audioEl = audioRef.current;
      const videoEl = videoRef.current;
      if (!audioEl || !videoEl) {
        return;
      }

      if (document.visibilityState === 'hidden') {
        const wasSwitching = positionChangePendingRef.current;
        const resumeSwitchingAudio =
          wasSwitching && positionChangeShouldPlayRef.current;
        cancelPendingHandoff();
        setBufferingPreview(null);
        if (wasSwitching) {
          setIsBuffering(audioEl.readyState < 3);
        }
        // Pause muted video canvas to save battery/CPU while audio master plays uninterrupted
        videoEl.pause();
        if (resumeSwitchingAudio && audioEl.paused) {
          setIsPlaying(true);
          setIsBuffering(false);
          void audioEl.play().catch(() => {});
        }
        return;
      }

      if (videoEl.error && videoEl.error.code !== MediaError.MEDIA_ERR_ABORTED) {
        handleDualVideoUnavailable();
        return;
      }

      // Returned to foreground (visible): do not pause or reset audioEl.
      setIsPlaying(!audioEl.paused);
      setCurrentTime(audioEl.currentTime);

      if (audioEl.paused) {
        if (
          videoEl.readyState >= 1 &&
          Math.abs(audioEl.currentTime - videoEl.currentTime) > 0.1
        ) {
          videoEl.currentTime = audioEl.currentTime;
        }
        videoEl.playbackRate = audioEl.playbackRate;
        startDualPlaybackWhenReady();
        return;
      }

      cancelPendingHandoff();
      if (
        !videoEl.seeking &&
        videoEl.readyState >= 3 &&
        Math.abs(videoEl.currentTime - audioEl.currentTime) <= 0.15
      ) {
        setIsVideoBuffering(false);
        videoEl.playbackRate = audioEl.playbackRate;
        void videoEl.play().catch(() => {});
        return;
      }
      videoResyncPendingRef.current = true;
      setIsVideoBuffering(true);

      const maxTime =
        Number.isFinite(audioEl.duration) && audioEl.duration > 0
          ? audioEl.duration
          : Number.MAX_SAFE_INTEGER;
      const targetTime = Math.min(maxTime, audioEl.currentTime + 0.25);

      let seekCompleted = false;
      let frameReady = false;

      const cleanup = (): void => {
        videoEl.removeEventListener('seeked', onSeeked);
        videoEl.removeEventListener('canplay', onCanPlay);
      };

      const maybeResumeVideo = (): void => {
        if (!seekCompleted || !frameReady) {
          return;
        }
        cleanup();
        handoffCleanupRef.current = null;
        videoResyncPendingRef.current = false;
        setIsVideoBuffering(false);
        if (document.visibilityState !== 'visible' || audioEl.paused) {
          return;
        }
        videoEl.playbackRate = audioEl.playbackRate;
        void videoEl.play().catch(() => {});
      };

      const onSeeked = (): void => {
        seekCompleted = true;
        if (videoEl.readyState >= 3) {
          frameReady = true;
        }
        maybeResumeVideo();
      };

      const onCanPlay = (): void => {
        frameReady = true;
        if (Math.abs(videoEl.currentTime - targetTime) < 0.08) {
          seekCompleted = true;
        }
        maybeResumeVideo();
      };

      handoffCleanupRef.current = cleanup;
      videoEl.addEventListener('seeked', onSeeked);
      videoEl.addEventListener('canplay', onCanPlay);
      videoEl.currentTime = targetTime;
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      cancelPendingHandoff();
    };
  }, [playerMode, cancelPendingHandoff, handleDualVideoUnavailable, startDualPlaybackWhenReady]);

  const captureFramePreview = useCallback((): BufferingPreview => {
    const videoEl = videoRef.current;
    const canvas = qualityFrameRef.current;
    if (bufferingPreview === 'frame') {
      return 'frame';
    }
    if (!canvas || !videoEl || videoEl.readyState < 2 || !videoEl.videoWidth) {
      return 'thumbnail';
    }

    const context = canvas.getContext('2d');
    if (!context) {
      return 'thumbnail';
    }

    canvas.width = Math.min(videoEl.videoWidth, 640);
    canvas.height = Math.max(1, Math.round(
      (videoEl.videoHeight * canvas.width) / videoEl.videoWidth,
    ));
    try {
      context.drawImage(videoEl, 0, 0, canvas.width, canvas.height);
      return 'frame';
    } catch {
      return 'thumbnail';
    }
  }, [bufferingPreview]);

  const stageDualQuality = useCallback((stream: StreamOption, requestedQuality: VideoQualityOption) => {
    const audioEl = audioRef.current;
    const active = videoRef.current;
    const slot = activeVideoSlotRef.current === 0 ? 1 : 0;
    const standby = videoSlotsRef.current[slot];
    if (
      playerMode !== 'dual' || !audioEl || audioEl.paused || !active ||
      active.readyState < 3 || active.webkitDisplayingFullscreen || captionsEnabled ||
      !standby || standbyCleanupRef.current || videoResyncPendingRef.current ||
      activeVideoUrlRef.current === stream.url || document.visibilityState !== 'visible'
    ) {
      return false;
    }

    const checkFrame = () => {
      if (
        document.visibilityState !== 'visible' ||
        active.webkitDisplayingFullscreen || videoResyncPendingRef.current ||
        audioEl.seeking || standby.seeking || standby.readyState < 1
      ) return;

      const position = Math.min(audioEl.currentTime, standby.duration || audioEl.currentTime);
      if (Math.abs(standby.currentTime - position) > 0.25) {
        standby.currentTime = position;
        return;
      }
      if (standby.readyState < (audioEl.paused ? 2 : 3)) return;

      detach();
      standbyCleanupRef.current = null;
      active.pause();
      activeVideoSlotRef.current = slot;
      activeVideoUrlRef.current = stream.url;
      videoRef.current = standby;
      standby.playbackRate = speedRef.current;
      setActiveVideoSlot(slot);
      setHasVideoFrame(true);
      setIsVideoBuffering(false);
      setVideoCandidateIndex(0);
      setQuality(requestedQuality);
      if (!audioEl.paused) void standby.play().catch(() => {});
    };

    const events = ['loadedmetadata', 'loadeddata', 'seeked', 'canplay'] as const;
    const detach = () => {
      window.clearTimeout(timeout);
      events.forEach((event) => standby.removeEventListener(event, checkFrame));
      standby.removeEventListener('error', cancelStandby);
      audioEl.removeEventListener('timeupdate', checkFrame);
      document.removeEventListener('visibilitychange', checkFrame);
    };
    const timeout = window.setTimeout(cancelStandby, 15000);
    standbyCleanupRef.current = () => {
      detach();
      standby.removeAttribute('src');
      standby.load();
    };
    events.forEach((event) => standby.addEventListener(event, checkFrame));
    standby.addEventListener('error', cancelStandby);
    audioEl.addEventListener('timeupdate', checkFrame);
    document.addEventListener('visibilitychange', checkFrame);
    standby.muted = true;
    standby.preload = 'auto';
    standby.src = stream.url;
    return true;
  }, [captionsEnabled, cancelStandby, playerMode]);

  useEffect(() => {
    if (playerMode !== 'dual' || quality !== 'auto' || !isPlaying || video.isLive) return;
    const timer = window.setTimeout(() => {
      const initial = videoRef.current;
      const upgraded = findBestVideoOnlyStream(video.videoStreams, '720p');
      const playing = video.videoStreams.find((stream) => stream.url === activeVideoUrlRef.current);
      if (!initial || !upgraded || !playing || (upgraded.height ?? 0) <= (playing.height ?? 0)) return;
      for (let i = 0; i < initial.buffered.length; i += 1) {
        if (initial.buffered.start(i) <= initial.currentTime && initial.buffered.end(i) - initial.currentTime >= 4) {
          stageDualQuality(upgraded, 'auto');
          break;
        }
      }
    }, 1800);
    return () => window.clearTimeout(timer);
  }, [isPlaying, playerMode, quality, stageDualQuality, video.isLive, video.videoStreams]);

  // Apply video quality switch seamlessly: buffer at current position and resume from there
  const handleSelectQuality = useCallback(
    (nextQuality: VideoQualityOption) => {
      setActiveMenu('none');
      cancelStandby();
      if (nextQuality === quality) {
        revealControls();
        return;
      }
      if (playerMode === 'hls' && hlsRef.current) {
        setQuality(nextQuality);
        const hls = hlsRef.current;
        let nextIdx = -1;

        if (nextQuality !== 'auto') {
          const target = TARGET_HEIGHT[nextQuality];
          const exactIdx = hls.levels.findIndex(
            (lvl) => normalizeLevelHeight(lvl.width, lvl.height) === target,
          );
          if (exactIdx !== -1) {
            nextIdx = exactIdx;
          } else {
            let bestDiff = Number.POSITIVE_INFINITY;
            hls.levels.forEach((lvl, idx) => {
              const diff = Math.abs(
                normalizeLevelHeight(lvl.width, lvl.height) - target,
              );
              if (diff < bestDiff) {
                bestDiff = diff;
                nextIdx = idx;
              }
            });
          }
        }

        // Keep the current fragment while the next quality loads.
        hls.nextLevel = nextIdx;
        revealControls();
        return;
      }

      const videoEl = videoRef.current;
      const masterEl = getMasterElement();
      const stream = playerMode === 'dual'
        ? findBestVideoOnlyStream(video.videoStreams, nextQuality)
        : findMuxedStreamForQuality(video.videoStreams, nextQuality);
      if (!videoEl || !masterEl || !stream || activeVideoUrlRef.current === stream.url) {
        setQuality(nextQuality);
        revealControls();
        return;
      }
      if (stageDualQuality(stream, nextQuality)) {
        revealControls();
        return;
      }

      setQuality(nextQuality);

      const resumeAt = requestedPositionRef.current ?? masterEl.currentTime;
      const wasPlaying = positionChangePendingRef.current
        ? positionChangeShouldPlayRef.current
        : !masterEl.paused;

      cancelPendingHandoff();
      positionChangePendingRef.current = true;
      positionChangeShouldPlayRef.current = wasPlaying;
      requestedPositionRef.current = resumeAt;
      videoResyncPendingRef.current = playerMode === 'dual';
      setBufferingPreview(captureFramePreview());
      setIsBuffering(true);
      masterEl.pause();
      if (masterEl !== videoEl) {
        videoEl.pause();
      }

      const finishSwitch = () => {
        const shouldPlay = positionChangeShouldPlayRef.current;
        const targetTime = requestedPositionRef.current ?? resumeAt;
        cancelPendingHandoff();
        positionChangeShouldPlayRef.current = false;
        setIsBuffering(false);
        setIsVideoBuffering(false);

        if (masterEl !== videoEl && Math.abs(masterEl.currentTime - targetTime) > 0.08) {
          masterEl.currentTime = targetTime;
        }
        masterEl.playbackRate = speedRef.current;
        videoEl.playbackRate = speedRef.current;
        setIsPlaying(shouldPlay);
        if (shouldPlay) {
          void masterEl.play().catch(() => setIsPlaying(false));
          if (masterEl !== videoEl && document.visibilityState === 'visible') {
            void videoEl.play().catch(() => {});
          }
        }
        revealControls();
      };

      const removeListeners = waitForVideoAtPosition(
        videoEl,
        () => requestedPositionRef.current ?? resumeAt,
        () => positionChangeShouldPlayRef.current,
        finishSwitch,
      );
      const timeout = window.setTimeout(() => {
        cancelPendingHandoff();
        setIsBuffering(false);
        setIsPlaying(false);
        setPlayerError('The selected video stream timed out. Tap Retry to reload.');
      }, 15000);
      handoffCleanupRef.current = () => {
        removeListeners();
        window.clearTimeout(timeout);
        setBufferingPreview(null);
      };

      if (playerMode === 'dual') {
        setVideoCandidateIndex(0);
      }
      activeVideoUrlRef.current = stream.url;
      videoEl.src = stream.url;
    },
    [
      playerMode,
      quality,
      video.videoStreams,
      cancelPendingHandoff,
      cancelStandby,
      captureFramePreview,
      getMasterElement,
      revealControls,
      stageDualQuality,
    ],
  );

  // Sync subtitle track visibility
  useEffect(() => {
    const videoEl = videoRef.current;
    if (!videoEl) {
      return;
    }
    const tracks = videoEl.textTracks;
    for (let i = 0; i < tracks.length; i += 1) {
      tracks[i].mode = captionsEnabled && i === 0 ? 'showing' : 'hidden';
    }
  }, [captionsEnabled, video.id]);

  // Listen for fullscreen changes
  useEffect(() => {
    const onFsChange = (): void => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const togglePlay = useCallback(() => {
    if (positionChangePendingRef.current) {
      const nextIntent = !positionChangeShouldPlayRef.current;
      positionChangeShouldPlayRef.current = nextIntent;
      setIsPlaying(nextIntent);
      revealControls();
      return;
    }
    const masterEl = getMasterElement();
    const videoEl = videoRef.current;
    if (!masterEl) {
      return;
    }

    if (masterEl.paused) {
      hasAutoStartedRef.current = true;
      void masterEl.play().catch(() => {
        setPlayerError('Playback was blocked. Tap play to retry.');
      });
      if (
        playerMode === 'dual' &&
        videoEl &&
        document.visibilityState === 'visible' &&
        !videoResyncPendingRef.current &&
        videoEl.readyState >= 2
      ) {
        if (Math.abs(masterEl.currentTime - videoEl.currentTime) > 0.25) {
          videoEl.currentTime = masterEl.currentTime;
        }
        videoEl.playbackRate = speed;
        void videoEl.play().catch(() => {});
      }
    } else {
      masterEl.pause();
      if (playerMode === 'dual' && videoEl) {
        videoEl.pause();
      }
    }
    revealControls();
  }, [getMasterElement, playerMode, revealControls, speed]);

  const holdUnbufferedSeek = useCallback((audio: HTMLMediaElement, videoEl: HTMLVideoElement, time: number) => {
    cancelPendingHandoff();
    positionChangePendingRef.current = true;
    positionChangeShouldPlayRef.current = true;
    requestedPositionRef.current = time;
    videoResyncPendingRef.current = true;
    setBufferingPreview(captureFramePreview());
    setIsBuffering(true);
    audio.pause();
    videoEl.pause();

    const onReady = () => {
      if (audio.seeking || videoEl.seeking || audio.readyState < 3 || videoEl.readyState < 3) return;
      const shouldPlay = positionChangeShouldPlayRef.current;
      cancelPendingHandoff();
      positionChangeShouldPlayRef.current = false;
      setIsBuffering(false);
      setIsVideoBuffering(false);
      setIsPlaying(shouldPlay);
      if (shouldPlay) {
        void audio.play().catch(() => setIsPlaying(false));
        if (document.visibilityState === 'visible') void videoEl.play().catch(() => {});
      }
    };

    const timeout = window.setTimeout(() => {
      cancelPendingHandoff();
      setIsPlaying(false);
      setIsBuffering(false);
      setPlayerError('Unable to buffer this position. Tap Retry to reload.');
    }, 15000);
    const tracks = [audio, videoEl];
    tracks.forEach((element) => {
      element.addEventListener('seeked', onReady);
      element.addEventListener('canplay', onReady);
    });
    handoffCleanupRef.current = () => {
      window.clearTimeout(timeout);
      tracks.forEach((element) => {
        element.removeEventListener('seeked', onReady);
        element.removeEventListener('canplay', onReady);
      });
      setBufferingPreview(null);
    };
  }, [cancelPendingHandoff, captureFramePreview]);

  const commitSeek = useCallback(
    (nextTime: number) => {
      const masterEl = getMasterElement();
      const videoEl = videoRef.current;
      if (!masterEl) {
        return;
      }

      const maxTime = Number.isFinite(masterEl.duration)
        ? masterEl.duration
        : duration;
      const clamped = Math.min(
        Math.max(0, nextTime),
        maxTime || Number.MAX_SAFE_INTEGER,
      );

      const seekBothTracks = playerMode === 'dual' && videoEl && document.visibilityState === 'visible';
      if (
        seekBothTracks && !positionChangePendingRef.current && !masterEl.paused &&
        clamped < maxTime - 0.15 &&
        (!hasBufferedPosition(masterEl, clamped) || !hasBufferedPosition(videoEl, clamped))
      ) {
        holdUnbufferedSeek(masterEl, videoEl, clamped);
      }

      if (positionChangePendingRef.current) {
        requestedPositionRef.current = clamped;
        if (masterEl !== videoEl) {
          masterEl.currentTime = clamped;
        }
        if (videoEl && videoEl.readyState >= 1) {
          videoEl.currentTime = clamped;
        }
      } else {
        masterEl.currentTime = clamped;
      }

      if (
        seekBothTracks && !positionChangePendingRef.current
      ) {
        cancelPendingHandoff();
        videoEl.currentTime = clamped;
        videoEl.playbackRate = speed;
        if (!masterEl.paused && videoEl.readyState >= 2 && videoEl.paused) {
          void videoEl.play().catch(() => {});
        }
      }

      setCurrentTime(clamped);
      setScrubTime(null);
      revealControls();
    },
    [
      duration,
      getMasterElement,
      holdUnbufferedSeek,
      playerMode,
      revealControls,
      speed,
      cancelPendingHandoff,
    ],
  );

  const skipBy = useCallback(
    (deltaSeconds: number) => {
      const masterEl = getMasterElement();
      if (!masterEl) {
        return;
      }
      const position = requestedPositionRef.current ?? masterEl.currentTime;
      commitSeek(position + deltaSeconds);
    },
    [commitSeek, getMasterElement],
  );

  const toggleMute = useCallback(() => {
    setIsMuted((prev) => !prev);
    revealControls();
  }, [revealControls]);

  const toggleFullscreen = useCallback(() => {
    const container = containerRef.current;
    const videoEl = videoRef.current;
    if (!container || !videoEl) {
      return;
    }

    if (document.fullscreenElement) {
      void document.exitFullscreen();
      return;
    }

    if (typeof container.requestFullscreen === 'function') {
      void container.requestFullscreen().catch(() => {
        if (typeof videoEl.webkitEnterFullscreen === 'function') {
          videoEl.webkitEnterFullscreen();
        }
      });
    } else if (typeof videoEl.webkitEnterFullscreen === 'function') {
      videoEl.webkitEnterFullscreen();
    }
  }, []);

  const playerModeRef = useRef(playerMode);
  const getMasterElementRef = useRef(getMasterElement);
  const skipByRef = useRef(skipBy);
  const commitSeekRef = useRef(commitSeek);

  useEffect(() => {
    playerModeRef.current = playerMode;
    getMasterElementRef.current = getMasterElement;
    skipByRef.current = skipBy;
    commitSeekRef.current = commitSeek;
  }, [playerMode, getMasterElement, skipBy, commitSeek]);

  // Lock Screen / Control Center Media Session API wired directly to master element.
  // Keep handlers backed by refs so playback toggles or menu opens never reset iOS Now Playing.
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) {
      return;
    }

    const ms = navigator.mediaSession;
    try {
      ms.metadata = new MediaMetadata({
        title: video.title,
        artist: video.channelName,
        album: 'Intent',
        artwork: video.thumbnailUrl
          ? [{ src: video.thumbnailUrl, sizes: '512x512', type: 'image/jpeg' }]
          : [],
      });
    } catch {
      // Ignore MediaMetadata errors on older browsers
    }

    const handlePlay = (): void => {
      const masterEl = getMasterElementRef.current();
      const videoEl = videoRef.current;
      if (!masterEl) return;
      hasAutoStartedRef.current = true;
      if (positionChangePendingRef.current) {
        positionChangeShouldPlayRef.current = true;
        setIsPlaying(true);
        return;
      }
      void masterEl.play().catch(() => {});
      if (
        playerModeRef.current === 'dual' &&
        videoEl &&
        document.visibilityState === 'visible' &&
        !videoResyncPendingRef.current
      ) {
        videoEl.playbackRate = speedRef.current;
        void videoEl.play().catch(() => {});
      }
    };

    const handlePause = (): void => {
      const masterEl = getMasterElementRef.current();
      const videoEl = videoRef.current;
      if (positionChangePendingRef.current) {
        positionChangeShouldPlayRef.current = false;
        setIsPlaying(false);
      }
      if (masterEl) {
        masterEl.pause();
      }
      if (playerModeRef.current === 'dual' && videoEl) {
        videoEl.pause();
      }
    };

    const handleSeekBackward = (details: MediaSessionActionDetails): void => {
      skipByRef.current(-(details.seekOffset ?? 10));
    };

    const handleSeekForward = (details: MediaSessionActionDetails): void => {
      skipByRef.current(details.seekOffset ?? 10);
    };

    const handleSeekTo = (details: MediaSessionActionDetails): void => {
      if (typeof details.seekTime === 'number') {
        commitSeekRef.current(details.seekTime);
      }
    };

    const safeSetHandler = (
      action: MediaSessionAction,
      handler: MediaSessionActionHandler | null,
    ): void => {
      try {
        ms.setActionHandler(action, handler);
      } catch {
        // Unsupported action handler in browser
      }
    };

    safeSetHandler('play', handlePlay);
    safeSetHandler('pause', handlePause);
    safeSetHandler('seekbackward', handleSeekBackward);
    safeSetHandler('seekforward', handleSeekForward);
    safeSetHandler('seekto', handleSeekTo);

    return () => {
      safeSetHandler('play', null);
      safeSetHandler('pause', null);
      safeSetHandler('seekbackward', null);
      safeSetHandler('seekforward', null);
      safeSetHandler('seekto', null);
    };
  }, [video.id, video.title, video.channelName, video.thumbnailUrl]);

  // Keep Lock Screen playbackState & positionState synced
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) {
      return;
    }
    const ms = navigator.mediaSession;
    try {
      ms.playbackState = isPlaying ? 'playing' : 'paused';
      if (
        typeof ms.setPositionState === 'function' &&
        Number.isFinite(duration) &&
        duration > 0
      ) {
        ms.setPositionState({
          duration,
          playbackRate: speed,
          position: Math.min(Math.max(0, currentTime), duration),
        });
      }
    } catch {
      // Ignore invalid position state errors
    }
  }, [isPlaying, duration, currentTime, speed]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (e.key === ' ' || e.key.toLowerCase() === 'k') {
        e.preventDefault();
        togglePlay();
      } else if (e.key === 'ArrowLeft' || e.key.toLowerCase() === 'j') {
        e.preventDefault();
        skipBy(-10);
      } else if (e.key === 'ArrowRight' || e.key.toLowerCase() === 'l') {
        e.preventDefault();
        skipBy(10);
      } else if (e.key.toLowerCase() === 'f') {
        e.preventDefault();
        toggleFullscreen();
      } else if (e.key.toLowerCase() === 'm') {
        e.preventDefault();
        toggleMute();
      } else if (e.key.toLowerCase() === 'c' && primarySubtitle) {
        e.preventDefault();
        setCaptionsEnabled((prev) => !prev);
      }
    },
    [primarySubtitle, skipBy, toggleFullscreen, toggleMute, togglePlay],
  );

  const availableQualities = useMemo<readonly VideoQualityOption[]>(() => {
    const heights =
      playerMode === 'hls' ? hlsHeights : dualAvailableHeights;
    if (heights.length > 0) {
      return VIDEO_QUALITIES.filter((q) => {
        if (q === 'auto') {
          return true;
        }
        const h = TARGET_HEIGHT[q];
        return heights.some((lvl) => Math.abs(lvl - h) <= 40);
      });
    }
    return VIDEO_QUALITIES;
  }, [playerMode, hlsHeights, dualAvailableHeights]);

  const applyPendingInitialSeek = useCallback((el: HTMLMediaElement) => {
    const target = pendingInitialSeekRef.current;
    if (target === null || !Number.isFinite(target) || target <= 0) {
      pendingInitialSeekRef.current = null;
      return;
    }
    pendingInitialSeekRef.current = null;
    const maxTime =
      Number.isFinite(el.duration) && el.duration > 1
        ? Math.max(0, el.duration - 1)
        : target;
    const clamped = Math.min(target, maxTime);
    el.currentTime = clamped;
    lastPlaybackTimeRef.current = clamped;
    setCurrentTime(clamped);
  }, []);

  const emitPlaybackState = useCallback(
    (timeOverride?: number) => {
      if (!onPlaybackStateChange) {
        return;
      }
      const el = getMasterElement();
      const rawTime =
        typeof timeOverride === 'number'
          ? timeOverride
          : el && Number.isFinite(el.currentTime)
            ? el.currentTime
            : lastPlaybackTimeRef.current;
      onPlaybackStateChange({
        currentTime: Math.max(0, rawTime),
        speed,
        quality,
      });
    },
    [getMasterElement, onPlaybackStateChange, quality, speed],
  );

  useEffect(() => {
    emitPlaybackState();
  }, [speed, quality, emitPlaybackState]);

  useEffect(() => {
    const flushPlayback = (): void => {
      if (document.visibilityState === 'hidden') {
        emitPlaybackState();
      }
    };
    const onPageHide = (): void => emitPlaybackState();
    document.addEventListener('visibilitychange', flushPlayback);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      document.removeEventListener('visibilitychange', flushPlayback);
      window.removeEventListener('pagehide', onPageHide);
    };
  }, [emitPlaybackState]);

  const handleMasterProgressTick = useCallback(
    (el: HTMLMediaElement) => {
      if (!isDraggingScrubberRef.current) {
        setCurrentTime(el.currentTime);
      }
      if (!el.paused) {
        const delta = el.currentTime - lastPlaybackTimeRef.current;
        if (delta > 0 && delta <= 2.5) {
          totalPlayedSecondsRef.current += delta;
        }
      }
      lastPlaybackTimeRef.current = el.currentTime;

      const now = Date.now();
      if (onPlaybackStateChange && now - lastStatePersistAtRef.current >= 2000) {
        lastStatePersistAtRef.current = now;
        onPlaybackStateChange({
          currentTime: Math.max(0, el.currentTime),
          speed,
          quality,
        });
      }

      if (onProgressUpdate && totalPlayedSecondsRef.current >= 2) {
        if (now - lastReportedAtRef.current >= 4000) {
          lastReportedAtRef.current = now;
          const totalDur =
            Number.isFinite(el.duration) && el.duration > 0
              ? el.duration
              : duration;
          onProgressUpdate(totalPlayedSecondsRef.current, totalDur);
        }
      }
      if (el.buffered.length > 0) {
        setBufferedEnd(el.buffered.end(el.buffered.length - 1));
      }
    },
    [duration, onPlaybackStateChange, onProgressUpdate, quality, speed],
  );

  const displayTime = scrubTime ?? currentTime;
  const progressPercent =
    duration > 0 ? Math.min(100, (displayTime / duration) * 100) : 0;
  const bufferedPercent =
    duration > 0 ? Math.min(100, (bufferedEnd / duration) * 100) : 0;
  const showBuffering =
    isBuffering ||
    bufferingPreview !== null ||
    (playerMode === 'dual' && isVideoBuffering);
  const showLoadingThumbnail =
    bufferingPreview === 'thumbnail' ||
    (bufferingPreview === null && !hasVideoFrame);

  const handleSurfaceClick = useCallback(() => {
    if (activeMenu !== 'none') {
      setActiveMenu('none');
      revealControls();
      return;
    }
    if (!hasStartedPlayback) {
      return;
    }
    if (controlsVisible) {
      clearHideTimer();
      setControlsVisible(false);
    } else {
      revealControls();
    }
  }, [activeMenu, clearHideTimer, controlsVisible, hasStartedPlayback, revealControls]);

  const renderVideo = (slot: VideoSlot) => {
    const active = slot === activeVideoSlot;
    return (
      <video
        ref={slot === 0 ? bindFirstVideo : bindSecondVideo}
        aria-hidden={!active}
        poster={thumbnailUrl || undefined}
        playsInline
        muted={playerMode === 'dual' ? true : isMuted}
        preload={active ? 'auto' : 'none'}
        crossOrigin={captionsEnabled && primarySubtitle ? 'anonymous' : undefined}
        className={`absolute inset-0 h-full w-full object-contain ${active ? '' : 'invisible pointer-events-none'}`}
        onClick={active ? handleSurfaceClick : undefined}
        onLoadStart={active ? () => {
          setHasVideoFrame(false);
          if (playerMode === 'dual') {
            setIsVideoBuffering(true);
          }
        } : undefined}
        onError={active ? (event) => {
          const el = event.currentTarget;
          const expectedUrl = activeVideoUrlRef.current;
          if (el !== videoRef.current || !expectedUrl || el.getAttribute('src') !== expectedUrl) {
            return;
          }
          if (el.error?.code === MediaError.MEDIA_ERR_ABORTED) {
            return;
          }
          if (playerMode === 'dual') {
            if (videoCandidateIndex + 1 < orderedVideoOnlyStreams.length) {
              setVideoCandidateIndex((idx) => idx + 1);
              return;
            }
            handleDualVideoUnavailable();
            return;
          }
          cancelPendingHandoff();
          setIsBuffering(false);
          setIsPlaying(false);
          setPlayerError('Video stream failed to load. Tap Retry to reload.');
        } : undefined}
        onPlay={active ? () => {
          if (playerMode === 'dual') return;
          if (!positionChangePendingRef.current) {
            setIsPlaying(true);
            setHasStartedPlayback(true);
          }
        } : undefined}
        onPause={active ? () => {
          if (playerMode === 'dual') return;
          if (positionChangePendingRef.current) {
            return;
          }
          setIsPlaying(false);
          setControlsVisible(true);
          const el = videoRef.current;
          if (el) {
            emitPlaybackState(el.currentTime);
          }
          if (el && onProgressUpdate && totalPlayedSecondsRef.current > 0) {
            const totalDur =
              Number.isFinite(el.duration) && el.duration > 0
                ? el.duration
                : duration;
            onProgressUpdate(totalPlayedSecondsRef.current, totalDur);
          }
        } : undefined}
        onWaiting={active ? () => {
          if (playerMode === 'dual') {
            setIsVideoBuffering(true);
          } else {
            setIsBuffering(true);
          }
        } : undefined}
        onPlaying={active ? () => {
          setHasVideoFrame(true);
          setIsVideoBuffering(false);
          if (playerMode === 'dual') return;
          setHasStartedPlayback(true);
          if (!positionChangePendingRef.current) {
            setIsBuffering(false);
          }
        } : undefined}
        onCanPlay={active ? () => {
          setHasVideoFrame(true);
          if (playerMode === 'dual') {
            if (!videoResyncPendingRef.current) setIsVideoBuffering(false);
            startDualPlaybackWhenReady();
            syncVideoToMasterAudio();
            return;
          }
          if (!positionChangePendingRef.current) {
            setIsBuffering(false);
          }
          if (
            !hasAutoStartedRef.current &&
            document.visibilityState === 'visible'
          ) {
            hasAutoStartedRef.current = true;
            void videoRef.current?.play().catch(() => {
              setHasStartedPlayback(true);
              setControlsVisible(true);
            });
          }
        } : undefined}
        onSeeked={active ? () => {
          const el = videoRef.current;
          emitPlaybackState(el?.currentTime);
          if (playerMode === 'dual') {
            if (!videoResyncPendingRef.current && el && el.readyState >= 3) {
              setIsVideoBuffering(false);
            }
            startDualPlaybackWhenReady();
            syncVideoToMasterAudio();
          }
        } : undefined}
        onTimeUpdate={active ? () => {
          if (playerMode === 'dual') return;
          const el = videoRef.current;
          if (el) {
            handleMasterProgressTick(el);
          }
        } : undefined}
        onLoadedMetadata={active ? () => {
          if (playerMode === 'dual') {
            const audioEl = audioRef.current;
            const videoEl = videoRef.current;
            if (audioEl && videoEl && !positionChangePendingRef.current) {
              const desiredTime = pendingVideoSeekRef.current ?? audioEl.currentTime;
              pendingVideoSeekRef.current = null;
              const targetTime = Number.isFinite(videoEl.duration)
                ? Math.min(desiredTime, Math.max(0, videoEl.duration - 1))
                : desiredTime;
              if (Math.abs(targetTime - videoEl.currentTime) > 0.08) {
                videoEl.currentTime = targetTime;
              }
            }
            return;
          }
          const el = videoRef.current;
          if (el) {
            if (Number.isFinite(el.duration) && el.duration > 0) {
              setDuration(el.duration);
            }
            applyPendingInitialSeek(el);
          }
        } : undefined}
        onEnded={active ? () => {
          if (playerMode === 'dual') return;
          setIsPlaying(false);
          setControlsVisible(true);
          const el = videoRef.current;
          if (el && onProgressUpdate) {
            const totalDur =
              Number.isFinite(el.duration) && el.duration > 0
                ? el.duration
                : duration;
            const watched =
              totalPlayedSecondsRef.current > 0
                ? totalPlayedSecondsRef.current
                : totalDur;
            onProgressUpdate(watched, totalDur);
          }
        } : undefined}
      >
        {active && primarySubtitle && (
          <track
            kind="subtitles"
            src={primarySubtitle.url}
            srcLang={primarySubtitle.code}
            label={primarySubtitle.name}
          />
        )}
      </video>
    );
  };

  return (
    <div
      ref={containerRef}
      tabIndex={0}
      onKeyDown={handleKeyDown}
      onPointerMove={(e) => {
        if (e.pointerType === 'mouse' && hasStartedPlayback) {
          revealControls();
        }
      }}
      className="group relative aspect-video w-full select-none overflow-hidden rounded-none bg-black outline-none ring-0 md:rounded-2xl md:ring-1 md:ring-zinc-900/10 dark:md:ring-white/10"
    >
      {renderVideo(0)}
      {renderVideo(1)}

      {/* Master Audio Element (Single Source of Truth in Dual Mode for Background & Lockscreen Playback) */}
      <audio
        ref={audioRef}
        preload="auto"
        className="sr-only"
        onLoadedMetadata={() => {
          if (playerMode !== 'dual') return;
          const el = audioRef.current;
          if (el) {
            if (Number.isFinite(el.duration) && el.duration > 0) {
              setDuration(el.duration);
            }
            applyPendingInitialSeek(el);
          }
        }}
        onPlay={() => {
          if (playerMode !== 'dual') return;
          if (!positionChangePendingRef.current) {
            setIsPlaying(true);
            setHasStartedPlayback(true);
          }
          syncVideoToMasterAudio();
        }}
        onPause={() => {
          if (playerMode !== 'dual') return;
          if (positionChangePendingRef.current) {
            return;
          }
          setIsPlaying(false);
          setControlsVisible(true);
          videoRef.current?.pause();
          const el = audioRef.current;
          if (el) {
            emitPlaybackState(el.currentTime);
          }
          if (el && onProgressUpdate && totalPlayedSecondsRef.current > 0) {
            const totalDur =
              Number.isFinite(el.duration) && el.duration > 0
                ? el.duration
                : duration;
            onProgressUpdate(totalPlayedSecondsRef.current, totalDur);
          }
        }}
        onWaiting={() => {
          if (playerMode !== 'dual') return;
          setIsBuffering(true);
          videoRef.current?.pause();
        }}
        onPlaying={() => {
          if (playerMode !== 'dual') return;
          setHasStartedPlayback(true);
          if (!positionChangePendingRef.current) {
            setIsBuffering(false);
          }
          syncVideoToMasterAudio();
        }}
        onCanPlay={() => {
          if (playerMode !== 'dual') return;
          if (!positionChangePendingRef.current) {
            setIsBuffering(false);
          }
          startDualPlaybackWhenReady();
          syncVideoToMasterAudio();
        }}
        onSeeked={() => {
          if (playerMode !== 'dual') return;
          emitPlaybackState(audioRef.current?.currentTime);
          startDualPlaybackWhenReady();
          syncVideoToMasterAudio();
        }}
        onTimeUpdate={() => {
          if (playerMode !== 'dual') return;
          const el = audioRef.current;
          if (!el) return;
          handleMasterProgressTick(el);
          syncVideoToMasterAudio();
        }}
        onEnded={() => {
          if (playerMode !== 'dual') return;
          setIsPlaying(false);
          setControlsVisible(true);
          videoRef.current?.pause();
          const el = audioRef.current;
          if (el) {
            emitPlaybackState(el.currentTime);
          }
          if (el && onProgressUpdate) {
            const totalDur =
              Number.isFinite(el.duration) && el.duration > 0
                ? el.duration
                : duration;
            const watched =
              totalPlayedSecondsRef.current > 0
                ? totalPlayedSecondsRef.current
                : totalDur;
            onProgressUpdate(watched, totalDur);
          }
        }}
        onError={() => {
          if (playerMode !== 'dual') return;
          const el = audioRef.current;
          const expectedUrl = activeAudioUrlRef.current;
          if (!el || !expectedUrl || el.getAttribute('src') !== expectedUrl) {
            return;
          }
          if (el.error?.code === MediaError.MEDIA_ERR_ABORTED) {
            return;
          }
          if (audioCandidateIndex + 1 < orderedAudioStreams.length) {
            setAudioCandidateIndex((idx) => idx + 1);
            return;
          }
          if (effectiveHlsUrl && !forceHlsFallback) {
            switchToHlsFallback();
            return;
          }
          cancelPendingHandoff();
          setIsBuffering(false);
          setIsPlaying(false);
          videoRef.current?.pause();
          setPlayerError('Audio stream failed to load. Tap Retry to reload.');
        }}
      />

      {/* Center buffering / error state */}
      <canvas
        ref={qualityFrameRef}
        aria-hidden="true"
        hidden={bufferingPreview !== 'frame' || Boolean(playerError)}
        className="pointer-events-none absolute inset-0 h-full w-full bg-black object-contain"
      />
      {showBuffering && !playerError && (
        <PlayerLoadingOverlay
          thumbnailUrl={showLoadingThumbnail ? thumbnailUrl : undefined}
        />
      )}

      {playerError && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/80 px-6 text-center text-white">
          <p className="text-sm text-zinc-200">{playerError}</p>
          <button
            type="button"
            onClick={() => {
              if (onRetryStream) {
                onRetryStream();
              } else {
                getMasterElement()?.load();
                togglePlay();
              }
            }}
            className="rounded-full bg-white px-4 py-1.5 text-xs font-medium text-zinc-950 transition hover:bg-zinc-200"
          >
            Retry
          </button>
        </div>
      )}

      {/* Center play/skip controls (only once started & not buffering) */}
      {!playerError && hasStartedPlayback && !showBuffering && (
        <div
          onClick={handleSurfaceClick}
          className={`absolute inset-0 flex items-center justify-center gap-8 transition-opacity duration-200 ${
            controlsVisible ? 'opacity-100' : 'pointer-events-none opacity-0'
          }`}
        >
          <button
            type="button"
            aria-label="Skip back 10 seconds"
            onClick={(e) => {
              e.stopPropagation();
              skipBy(-10);
            }}
            className="flex h-11 w-11 items-center justify-center rounded-full border border-white/15 bg-black/45 text-white shadow-lg backdrop-blur-md [-webkit-backdrop-filter:blur(12px)] transition hover:bg-black/65 active:scale-95"
          >
            <RotateCcw className="h-5 w-5" />
          </button>

          <button
            type="button"
            aria-label={isPlaying ? 'Pause' : 'Play'}
            onClick={(e) => {
              e.stopPropagation();
              togglePlay();
            }}
            className="flex h-14 w-14 items-center justify-center rounded-full bg-white/95 text-zinc-950 shadow-xl transition hover:scale-105 active:scale-95"
          >
            {isPlaying ? (
              <Pause className="h-6 w-6 fill-current" />
            ) : (
              <Play className="ml-0.5 h-6 w-6 fill-current" />
            )}
          </button>

          <button
            type="button"
            aria-label="Skip forward 10 seconds"
            onClick={(e) => {
              e.stopPropagation();
              skipBy(10);
            }}
            className="flex h-11 w-11 items-center justify-center rounded-full border border-white/15 bg-black/45 text-white shadow-lg backdrop-blur-md [-webkit-backdrop-filter:blur(12px)] transition hover:bg-black/65 active:scale-95"
          >
            <RotateCw className="h-5 w-5" />
          </button>
        </div>
      )}

      {/* Bottom minimalist control bar */}
      <div
        onClick={(e) => e.stopPropagation()}
        className={`absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/85 via-black/45 to-transparent px-3 pb-2.5 pt-8 transition-opacity duration-200 sm:px-4 sm:pb-3 ${
          hasStartedPlayback && controlsVisible
            ? 'opacity-100'
            : 'pointer-events-none opacity-0'
        }`}
      >
        {/* Scrubbable progress bar */}
        <div className="relative mb-2 flex h-4 items-center">
          <div className="relative h-1 w-full overflow-hidden rounded-full bg-white/25">
            <div
              className="absolute inset-y-0 left-0 bg-white/40"
              style={{ width: `${bufferedPercent}%` }}
            />
            <div
              className="absolute inset-y-0 left-0 bg-white"
              style={{ width: `${progressPercent}%` }}
            />
          </div>
          <input
            type="range"
            aria-label="Seek video"
            min={0}
            max={duration > 0 ? duration : 100}
            step={0.5}
            value={Math.min(displayTime, duration > 0 ? duration : 100)}
            onPointerDown={() => {
              isDraggingScrubberRef.current = true;
            }}
            onChange={(e) => {
              const val = Number(e.target.value);
              if (isDraggingScrubberRef.current) {
                setScrubTime(val);
                revealControls();
              } else {
                commitSeek(val);
              }
            }}
            onPointerUp={(e) => {
              isDraggingScrubberRef.current = false;
              const val = Number((e.currentTarget as HTMLInputElement).value);
              commitSeek(val);
            }}
            onPointerCancel={() => {
              isDraggingScrubberRef.current = false;
              setScrubTime(null);
            }}
            className="intent-range absolute inset-0 h-full w-full"
          />
        </div>

        {/* Control row */}
        <div className="flex items-center justify-between gap-2 text-white">
          <div className="flex items-center gap-2 sm:gap-3">
            <button
              type="button"
              aria-label={isPlaying ? 'Pause' : 'Play'}
              onClick={togglePlay}
              className="rounded-lg p-1.5 transition hover:bg-white/15"
            >
              {isPlaying ? (
                <Pause className="h-4 w-4 fill-current" />
              ) : (
                <Play className="h-4 w-4 fill-current" />
              )}
            </button>

            <span className="font-mono text-xs tabular-nums text-zinc-200">
              {formatDuration(displayTime)}
              <span className="mx-1 text-zinc-400">/</span>
              {formatDuration(duration)}
            </span>

            <button
              type="button"
              aria-label={isMuted ? 'Unmute' : 'Mute'}
              onClick={toggleMute}
              className="rounded-lg p-1.5 text-zinc-200 transition hover:bg-white/15 hover:text-white"
            >
              {isMuted ? (
                <VolumeX className="h-4 w-4" />
              ) : (
                <Volume2 className="h-4 w-4" />
              )}
            </button>
          </div>

          <div className="relative flex items-center gap-1 sm:gap-1.5">
            {/* Speed selector */}
            <div className="relative">
              <button
                type="button"
                aria-label="Playback speed"
                onClick={() =>
                  setActiveMenu((m) => (m === 'speed' ? 'none' : 'speed'))
                }
                className="rounded-lg px-2 py-1 text-xs font-medium text-zinc-100 transition hover:bg-white/15"
              >
                {speed}x
              </button>

              {activeMenu === 'speed' && (
                <div className="absolute bottom-full right-0 mb-2 w-24 overflow-hidden rounded-xl border border-white/15 bg-zinc-950/75 p-1 shadow-xl backdrop-blur-xl [-webkit-backdrop-filter:blur(20px)]">
                  {PLAYBACK_SPEEDS.map((option) => (
                    <button
                      key={option}
                      type="button"
                      onClick={() => {
                        setSpeed(option);
                        setActiveMenu('none');
                      }}
                      className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-xs transition ${
                        speed === option
                          ? 'bg-white font-medium text-zinc-950'
                          : 'text-zinc-200 hover:bg-white/10'
                      }`}
                    >
                      <span>{option}x</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Quality selector */}
            <div className="relative">
              <button
                type="button"
                aria-label="Video quality"
                onClick={() =>
                  setActiveMenu((m) => (m === 'quality' ? 'none' : 'quality'))
                }
                className="rounded-lg px-2 py-1 text-xs font-medium uppercase text-zinc-100 transition hover:bg-white/15"
              >
                {quality}
              </button>

              {activeMenu === 'quality' && (
                <div className="absolute bottom-full right-0 mb-2 w-24 overflow-hidden rounded-xl border border-white/15 bg-zinc-950/75 p-1 shadow-xl backdrop-blur-xl [-webkit-backdrop-filter:blur(20px)]">
                  {availableQualities.map((option) => (
                    <button
                      key={option}
                      type="button"
                      onClick={() => handleSelectQuality(option)}
                      className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-xs capitalize transition ${
                        quality === option
                          ? 'bg-white font-medium text-zinc-950'
                          : 'text-zinc-200 hover:bg-white/10'
                      }`}
                    >
                      <span>{option}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Subtitles toggle (if available) */}
            {primarySubtitle && (
              <button
                type="button"
                aria-label="Toggle captions"
                onClick={() => setCaptionsEnabled((prev) => !prev)}
                className={`rounded-lg p-1.5 transition ${
                  captionsEnabled
                    ? 'bg-white text-zinc-950'
                    : 'text-zinc-200 hover:bg-white/15'
                }`}
              >
                <Captions className="h-4 w-4" />
              </button>
            )}

            {/* Fullscreen toggle */}
            <button
              type="button"
              aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
              onClick={toggleFullscreen}
              className="rounded-lg p-1.5 text-zinc-200 transition hover:bg-white/15"
            >
              {isFullscreen ? (
                <Minimize className="h-4 w-4" />
              ) : (
                <Maximize className="h-4 w-4" />
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
