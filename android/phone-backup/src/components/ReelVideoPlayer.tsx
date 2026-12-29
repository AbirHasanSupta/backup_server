import { Colors } from '@/constants/theme';
import React, { useEffect, useMemo, useRef } from 'react';
import { StyleSheet } from 'react-native';
import { useEvent } from 'expo';

type ExpoVideoModule = typeof import('expo-video');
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
    height: 2.5,
    width: '100%',
    backgroundColor: 'rgba(255, 255, 255, 0.25)',
    position: 'relative',
    justifyContent: 'center',
  },
  trackActive: {
    height: 6,
    backgroundColor: 'rgba(255, 255, 255, 0.4)',
  },
  fill: {
    height: '100%',
    backgroundColor: Colors.white,
  },
  fillActive: {
    backgroundColor: Colors.white,
  },
  thumb: {
    position: 'absolute',
    width: 14,
    height: 14,
    borderRadius: 7,
    backgroundColor: Colors.white,
    top: '50%',
    marginTop: -7,
    marginLeft: -7,
    shadowColor: Colors.black,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.8,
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
  onPlaybackComplete?: () => void;
  onProgress: (current: number, total: number) => void;
  onReady: () => void;
  onError?: () => void;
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
  onPlaybackComplete,
  onProgress,
  onReady,
  onError,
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
      onPlaybackComplete={onPlaybackComplete}
      onProgress={onProgress}
      onReady={onReady}
      onError={onError}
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
  onPlaybackComplete,
  onProgress,
  onReady,
  onError,
  playerRef,
}: ReelVideoPlayerProps & { videoModule: ExpoVideoModule }) {
  const source = useMemo<VideoSource>(() => ({
    uri,
    useCaching: true,
    contentType: 'progressive',
  }), [uri]);

  const player = videoModule.useVideoPlayer(source, (p) => {
    p.loop = !autoScroll;
    p.muted = muted;
    p.preservesPitch = true;
    p.bufferOptions = {
      preferredForwardBufferDuration: 25,
      minBufferForPlayback: 0.25,
      prioritizeTimeOverSizeThreshold: true,
    };
  });

  const { status } = useEvent(player, 'statusChange', { status: player.status });

  const readyFiredRef = useRef(false);
  const onReadyRef = useRef(onReady);
  const onErrorRef = useRef(onError);
  const onProgressRef = useRef(onProgress);
  const onPlaybackCompleteRef = useRef(onPlaybackComplete);
  const completionFiredRef = useRef(false);
  const hasFinishedRef = useRef(false);

  useEffect(() => {
    if (playerRef) {
      playerRef.current = player;
    }
  }, [player, playerRef]);

  useEffect(() => {
    onReadyRef.current = onReady;
    onErrorRef.current = onError;
    onProgressRef.current = onProgress;
    onPlaybackCompleteRef.current = onPlaybackComplete;
  }, [onReady, onError, onProgress, onPlaybackComplete]);

  useEffect(() => {
    try {
      player.loop = !autoScroll;
    } catch {}
  }, [autoScroll, player]);

  useEffect(() => {
    readyFiredRef.current = false;
    completionFiredRef.current = false;
    hasFinishedRef.current = false;
  }, [uri]);

  useEffect(() => {
    if (!autoScroll || !isActive) return;
    const sub = (player as any)?.addListener?.('playToEnd', () => {
      hasFinishedRef.current = true;
      if (!completionFiredRef.current) {
        completionFiredRef.current = true;
        onPlaybackCompleteRef.current?.();
      }
    });
    return () => {
      sub?.remove?.();
    };
  }, [player, autoScroll, isActive]);

  useEffect(() => {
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
    if (!isActive || !isPlaying) return;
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
    try {
      player.muted = muted;
    } catch {}
  }, [muted, player]);

  // Belt-and-suspenders unmount cleanup so recycled cards never leak audio.
  useEffect(() => {
    return () => {
      try {
        player.pause();
      } catch {}
    };
  }, [player]);

  return (
    <videoModule.VideoView
      player={player}
      style={StyleSheet.absoluteFill}
      contentFit="contain"
      nativeControls={false}
    />
  );
}
