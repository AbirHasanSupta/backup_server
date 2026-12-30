import { Colors } from '@/constants/theme';
import React, { useEffect, useRef, useState } from 'react';
import { StyleSheet } from 'react-native';

type ExpoVideoModule = typeof import('expo-video');
type VideoPlayer = import('expo-video').VideoPlayer;
type VideoSource = import('expo-video').VideoSource;

let expoVideoModule: ExpoVideoModule | null = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- optional native module
  expoVideoModule = require('expo-video') as ExpoVideoModule;
} catch {
  expoVideoModule = null;
}

export const isExpoVideoAvailable = expoVideoModule !== null;

export function formatReelTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec || 0));
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, '0')}`;
}

export const reelProgressStyles = StyleSheet.create({
  track: {
    height: 3,
    width: '100%',
    borderRadius: 1.5,
    backgroundColor: 'rgba(255, 255, 255, 0.28)',
    position: 'relative',
    justifyContent: 'center',
  },
  trackActive: {
    height: 5,
    borderRadius: 2.5,
    backgroundColor: 'rgba(255, 255, 255, 0.42)',
  },
  fill: {
    height: '100%',
    borderRadius: 1.5,
    backgroundColor: Colors.white,
  },
  fillActive: {
    borderRadius: 2.5,
    backgroundColor: Colors.white,
  },
  thumb: {
    position: 'absolute',
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: Colors.white,
    top: '50%',
    marginTop: -4,
    marginLeft: -4,
    shadowColor: Colors.black,
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.65,
    shadowRadius: 2,
    elevation: 4,
  },
  thumbActive: {
    width: 14,
    height: 14,
    borderRadius: 7,
    marginTop: -7,
    marginLeft: -7,
    shadowOpacity: 0.85,
    shadowRadius: 4,
    elevation: 6,
  },
});

export type ReelVideoPlayerProps = {
  uri: string;
  isActive: boolean;
  isPlaying: boolean;
  speed: number;
  muted: boolean;
  autoScroll?: boolean;
  contentFit?: 'contain' | 'cover';
  onPlaybackComplete?: () => void;
  onProgress: (current: number, total: number) => void;
  onReady: () => void;
  onError?: () => void;
  onVideoSize?: (width: number, height: number) => void;
  playerRef?: React.RefObject<any>;
};

/**
 * Shared full-screen vertical video player used by both Reels and Saved Reels.
 * Centralizes buffering, auto-scroll end detection, playback speed/mute sync,
 * error reporting, and unmount cleanup to prevent ghost audio.
 */
export function ReelVideoPlayer({
  uri,
  isActive,
  isPlaying,
  speed,
  muted,
  autoScroll = false,
  contentFit = 'contain',
  onPlaybackComplete,
  onProgress,
  onReady,
  onError,
  onVideoSize,
  playerRef,
}: ReelVideoPlayerProps) {
  if (!expoVideoModule) return null;
  return (
    <NativeReelVideoPlayer
      videoModule={expoVideoModule}
      uri={uri}
      isActive={isActive}
      isPlaying={isPlaying}
      speed={speed}
      muted={muted}
      autoScroll={autoScroll}
      contentFit={contentFit}
      onPlaybackComplete={onPlaybackComplete}
      onProgress={onProgress}
      onReady={onReady}
      onError={onError}
      onVideoSize={onVideoSize}
      playerRef={playerRef}
    />
  );
}

function NativeReelVideoPlayer({
  videoModule,
  uri,
  isActive,
  isPlaying,
  speed,
  muted,
  autoScroll = false,
  contentFit = 'contain',
  onPlaybackComplete,
  onProgress,
  onReady,
  onError,
  onVideoSize,
  playerRef,
}: ReelVideoPlayerProps & { videoModule: ExpoVideoModule }) {
  const [player, setPlayer] = useState<VideoPlayer | null>(null);
  const [status, setStatus] = useState<string>('idle');

  const readyFiredRef = useRef(false);
  const onReadyRef = useRef(onReady);
  const onErrorRef = useRef(onError);
  const onProgressRef = useRef(onProgress);
  const onPlaybackCompleteRef = useRef(onPlaybackComplete);
  const onVideoSizeRef = useRef(onVideoSize);
  const reportedSizeKeyRef = useRef('');
  const completionFiredRef = useRef(false);
  const hasFinishedRef = useRef(false);
  const initialMutedRef = useRef(muted);
  const initialAutoScrollRef = useRef(autoScroll);
  const releaseTimersRef = useRef<ReturnType<typeof setTimeout>[]>([]);

  useEffect(() => {
    initialMutedRef.current = muted;
  }, [muted]);

  useEffect(() => {
    initialAutoScrollRef.current = autoScroll;
  }, [autoScroll]);

  useEffect(() => {
    onReadyRef.current = onReady;
    onErrorRef.current = onError;
    onProgressRef.current = onProgress;
    onPlaybackCompleteRef.current = onPlaybackComplete;
    onVideoSizeRef.current = onVideoSize;
  }, [onReady, onError, onProgress, onPlaybackComplete, onVideoSize]);

  // Create player explicitly and defer native release on cleanup so Android
  // Fabric never tries to apply 'player' prop to a detached view using an
  // already-released SharedObject ID.
  useEffect(() => {
    let alive = true;
    const source: VideoSource = {
      uri,
      useCaching: true,
      contentType: 'progressive',
    };
    let instance: VideoPlayer | null = null;
    try {
      instance = videoModule.createVideoPlayer(source);
      instance.loop = !initialAutoScrollRef.current;
      instance.muted = initialMutedRef.current;
      instance.preservesPitch = true;
      instance.bufferOptions = {
        preferredForwardBufferDuration: 25,
        minBufferForPlayback: 0.25,
        prioritizeTimeOverSizeThreshold: true,
      };
    } catch {
      if (instance) {
        try {
          instance.release();
        } catch {}
      }
      if (alive) {
        readyFiredRef.current = true;
        onErrorRef.current?.();
      }
      return;
    }

    const activeInstance = instance;
    readyFiredRef.current = false;
    completionFiredRef.current = false;
    hasFinishedRef.current = false;
    reportedSizeKeyRef.current = '';

    const reportVideoSize = (track: any) => {
      const w = Number(track?.size?.width || 0);
      const h = Number(track?.size?.height || 0);
      if (w > 0 && h > 0) {
        const key = `${w}x${h}`;
        if (key !== reportedSizeKeyRef.current) {
          reportedSizeKeyRef.current = key;
          onVideoSizeRef.current?.(w, h);
        }
      }
    };

    const statusSub = (activeInstance as any)?.addListener?.('statusChange', (payload: { status?: string }) => {
      if (alive && payload?.status) {
        setStatus(payload.status);
        if (payload.status === 'readyToPlay') {
          try { reportVideoSize((activeInstance as any).videoTrack); } catch {}
        }
      }
    });
    const videoTrackSub = (activeInstance as any)?.addListener?.('videoTrackChange', (payload: { videoTrack?: any }) => {
      if (alive) {
        reportVideoSize(payload?.videoTrack);
      }
    });

    if (playerRef) {
      playerRef.current = activeInstance;
    }
    setPlayer(activeInstance);
    try {
      setStatus(activeInstance.status ?? 'idle');
      reportVideoSize((activeInstance as any).videoTrack);
    } catch {
      setStatus('idle');
    }

    return () => {
      alive = false;
      try {
        statusSub?.remove?.();
      } catch {}
      try {
        videoTrackSub?.remove?.();
      } catch {}
      if (playerRef && playerRef.current === activeInstance) {
        playerRef.current = null;
      }
      try {
        activeInstance.muted = true;
        activeInstance.pause();
      } catch {}
      const timer = setTimeout(() => {
        try {
          activeInstance.release();
        } catch {}
      }, 450);
      releaseTimersRef.current.push(timer);
    };
  }, [uri, videoModule, playerRef]);

  useEffect(() => {
    return () => {
      // Keep deferred releases queued briefly even after unmount; they are
      // tiny one-shot native cleanups that must run after Fabric detaches.
      releaseTimersRef.current = [];
    };
  }, []);

  useEffect(() => {
    if (!player) return;
    try {
      player.loop = !autoScroll;
    } catch {}
  }, [autoScroll, player]);

  useEffect(() => {
    if (!player || !autoScroll || !isActive) return;
    const sub = (player as any)?.addListener?.('playToEnd', () => {
      hasFinishedRef.current = true;
      if (!completionFiredRef.current) {
        completionFiredRef.current = true;
        onPlaybackCompleteRef.current?.();
      }
    });
    return () => {
      try {
        sub?.remove?.();
      } catch {}
    };
  }, [player, autoScroll, isActive]);

  useEffect(() => {
    if (!player) return;
    if (status === 'readyToPlay') {
      if (!readyFiredRef.current) {
        readyFiredRef.current = true;
        onReadyRef.current();
      }
      if (isActive && isPlaying) {
        try {
          const dur = player.duration || 0;
          const cur = player.currentTime || 0;
          if (hasFinishedRef.current || (dur > 0 && cur >= dur - 0.5)) {
            player.currentTime = 0;
            hasFinishedRef.current = false;
          }
          player.play();
        } catch {}
      }
    } else if (status === 'error' && !readyFiredRef.current) {
      readyFiredRef.current = true;
      onErrorRef.current?.();
    }
  }, [status, isActive, isPlaying, player]);

  useEffect(() => {
    if (!player || !isActive || !isPlaying) return;
    const interval = setInterval(() => {
      try {
        const dur = player.duration || 0;
        const cur = player.currentTime || 0;
        if (dur > 0) {
          onProgressRef.current(cur, dur);
          if (autoScroll && dur > 1.0 && cur >= dur - 0.25) {
            hasFinishedRef.current = true;
            if (!completionFiredRef.current) {
              completionFiredRef.current = true;
              onPlaybackCompleteRef.current?.();
            }
          }
          if (cur < dur - 1.0) {
            completionFiredRef.current = false;
            hasFinishedRef.current = false;
          }
        }
      } catch {}
    }, 200);
    return () => clearInterval(interval);
  }, [player, isActive, isPlaying, autoScroll]);

  useEffect(() => {
    if (!player) return;
    try {
      player.preservesPitch = true;
      player.playbackRate = speed;
      if (isActive && isPlaying) {
        completionFiredRef.current = false;
        const dur = player.duration || 0;
        const cur = player.currentTime || 0;
        if (hasFinishedRef.current || (dur > 0 && cur >= dur - 0.5)) {
          player.currentTime = 0;
          hasFinishedRef.current = false;
        }
        player.play();
      } else {
        player.pause();
        const dur = player.duration || 0;
        const cur = player.currentTime || 0;
        if (dur > 0 && cur >= dur - 0.5) {
          hasFinishedRef.current = true;
        }
      }
    } catch {}
  }, [isActive, isPlaying, speed, player]);

  useEffect(() => {
    if (!player) return;
    try {
      player.muted = muted;
    } catch {}
  }, [muted, player]);

  if (!player) return null;

  return (
    <videoModule.VideoView
      player={player}
      style={StyleSheet.absoluteFill}
      contentFit={contentFit}
      nativeControls={false}
      surfaceType="textureView"
    />
  );
}
