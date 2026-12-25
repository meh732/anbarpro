// Web Notification & Audio Alert Engine for Desktop Browsers & Mobile Devices (PWA)
import { isElectronRuntime, isTauriRuntime } from './hardwareLicense';

export type SoundType = 'notification' | 'message' | 'urgent_message' | 'cartable' | 'alert' | 'success';

class NotificationSoundEngine {
  private audioCtx: AudioContext | null = null;
  private soundEnabled: boolean = true;

  constructor() {
    try {
      const stored = localStorage.getItem('anbarmeh_sound_enabled');
      this.soundEnabled = stored !== null ? stored === 'true' : true;
    } catch {
      this.soundEnabled = true;
    }
  }

  private getAudioContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.audioCtx) {
      const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
      if (AudioContextClass) {
        this.audioCtx = new AudioContextClass();
      }
    }
    if (this.audioCtx && this.audioCtx.state === 'suspended') {
      this.audioCtx.resume().catch(() => {});
    }
    return this.audioCtx;
  }

  public setSoundEnabled(enabled: boolean) {
    this.soundEnabled = enabled;
    try {
      localStorage.setItem('anbarmeh_sound_enabled', String(enabled));
    } catch {}
  }

  public isSoundEnabled(): boolean {
    return this.soundEnabled;
  }

  /**
   * Synthesize a pristine, crystal acoustic chime without relying on external mp3 assets
   */
  public play(type: SoundType = 'notification') {
    if (!this.soundEnabled) return;
    try {
      const ctx = this.getAudioContext();
      if (!ctx) return;

      const now = ctx.currentTime;

      if (type === 'message' || type === 'urgent_message') {
        // Crisp, high-attention two-tone harmonic bell chime for incoming messages (Slack/iOS style)
        // Note 1: E5 (659.25 Hz) with harmonic overtone
        // Note 2: B5 (987.77 Hz) -> E6 (1318.51 Hz)
        const notes = [
          { freq: 659.25, time: now, duration: 0.28, gain: 0.32 },
          { freq: 987.77, time: now + 0.12, duration: 0.35, gain: 0.35 },
          { freq: 1318.51, time: now + 0.22, duration: 0.45, gain: 0.38 }
        ];

        notes.forEach(({ freq, time, duration, gain: peakGain }) => {
          // Fundamental sine wave
          const osc = ctx.createOscillator();
          const oscHarmonic = ctx.createOscillator();
          const gain = ctx.createGain();

          osc.type = 'sine';
          osc.frequency.setValueAtTime(freq, time);

          // Rich subtle chime harmonic (triangle octave up)
          oscHarmonic.type = 'triangle';
          oscHarmonic.frequency.setValueAtTime(freq * 2, time);

          gain.gain.setValueAtTime(0.001, time);
          gain.gain.exponentialRampToValueAtTime(peakGain, time + 0.02);
          gain.gain.exponentialRampToValueAtTime(0.001, time + duration);

          osc.connect(gain);
          oscHarmonic.connect(gain);
          gain.connect(ctx.destination);

          osc.start(time);
          oscHarmonic.start(time);
          osc.stop(time + duration + 0.05);
          oscHarmonic.stop(time + duration + 0.05);
        });
      } else if (type === 'cartable' || type === 'notification') {
        // Pleasant triple chime for cartable & system events (C6 -> E6 -> G6)
        const frequencies = [1046.50, 1318.51, 1567.98];
        frequencies.forEach((freq, idx) => {
          const startTime = now + (idx * 0.08);
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();

          osc.type = 'sine';
          osc.frequency.setValueAtTime(freq, startTime);

          gain.gain.setValueAtTime(0.22, startTime);
          gain.gain.exponentialRampToValueAtTime(0.001, startTime + 0.35);

          osc.connect(gain);
          gain.connect(ctx.destination);

          osc.start(startTime);
          osc.stop(startTime + 0.38);
        });
      } else if (type === 'alert') {
        // Warm dual-pulse alert for low stock or warnings
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();

        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(440, now);
        osc.frequency.setValueAtTime(370, now + 0.12);

        gain.gain.setValueAtTime(0.18, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.35);

        osc.connect(gain);
        gain.connect(ctx.destination);

        osc.start(now);
        osc.stop(now + 0.38);
      } else if (type === 'success') {
        // Bright upward chime
        [523.25, 659.25, 783.99, 1046.50].forEach((freq, idx) => {
          const startTime = now + (idx * 0.06);
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();

          osc.type = 'sine';
          osc.frequency.setValueAtTime(freq, startTime);

          gain.gain.setValueAtTime(0.18, startTime);
          gain.gain.exponentialRampToValueAtTime(0.001, startTime + 0.28);

          osc.connect(gain);
          gain.connect(ctx.destination);

          osc.start(startTime);
          osc.stop(startTime + 0.3);
        });
      }
    } catch (e) {
      console.warn('Audio playback error:', e);
    }
  }
}

export const soundEngine = new NotificationSoundEngine();

export interface BrowserNotificationOptions {
  body: string;
  icon?: string;
  badge?: string;
  tag?: string;
  linkTab?: string;
  soundType?: SoundType;
  vibrate?: number[];
  silent?: boolean;
  metadata?: Record<string, any>;
  requireInteraction?: boolean;
}

function getElectronNotifyBridge(): any | null {
  if (typeof window === 'undefined') return null;
  const bridge = (window as any).__ANBARMEH_ELECTRON__;
  return bridge && typeof bridge.showNotification === 'function' ? bridge : null;
}

function getTauriNotificationApi(): any | null {
  if (typeof window === 'undefined') return null;
  const api = (window as any).__TAURI__?.notification;
  return api && typeof api.sendNotification === 'function' ? api : null;
}

/**
 * Check if the current environment supports OS notifications (Electron, Tauri, or Web Notification API)
 */
export function isBrowserNotificationSupported(): boolean {
  if (typeof window === 'undefined') return false;
  if (getElectronNotifyBridge() || getTauriNotificationApi()) return true;
  return 'Notification' in window && window.isSecureContext;
}

/**
 * Get current notification permission status ('granted', 'denied', 'default', or 'unsupported')
 */
export function getBrowserNotificationPermission(): NotificationPermission | 'unsupported' {
  if (typeof window === 'undefined') return 'unsupported';
  // Native Electron / Tauri shells handle OS notifications directly without browser permission popups
  if (getElectronNotifyBridge() || getTauriNotificationApi()) {
    return 'granted';
  }
  if (!('Notification' in window)) {
    return 'unsupported';
  }
  // On plain non-loopback HTTP LAN browsers, native Notification API is restricted by browser policy
  if (!window.isSecureContext) {
    return 'unsupported';
  }
  return Notification.permission;
}

/**
 * Request notification permission from user (returns 'granted' immediately inside native desktop apps)
 */
export async function requestBrowserNotificationPermission(): Promise<NotificationPermission | 'unsupported'> {
  if (typeof window === 'undefined') return 'unsupported';

  if (getElectronNotifyBridge() || getTauriNotificationApi()) {
    soundEngine.play('success');
    sendNativeBrowserNotification('اعلان‌های بومی دسکتاپ فعال هستند', {
      body: 'کلیه رویدادهای کارتابل، درخواست‌ها و پیام‌ها به‌صورت مستقیم در نوتیفیکیشن ویندوز نمایش داده می‌شوند.',
      soundType: 'success',
    });
    return 'granted';
  }

  if (!('Notification' in window) || !window.isSecureContext) {
    return 'unsupported';
  }

  try {
    const permission = await Notification.requestPermission();
    if (permission === 'granted') {
      soundEngine.play('success');
      sendNativeBrowserNotification('اعلان‌های انبار‌مه فعال شدند', {
        body: 'از این پس کلیه رویدادهای کارتابل، درخواست‌ها و پیام‌ها در مرورگر و موبایل شما اعلان خواهند شد.',
        soundType: 'success',
      });
    }
    return permission;
  } catch (err) {
    console.error('Error requesting notification permission:', err);
    return Notification.permission;
  }
}

// Global listener for tab navigation on notification click
let onNotificationClickCallback: ((tabId: string, metadata?: any) => void) | null = null;
let electronClickSubscribed = false;
let swMessageSubscribed = false;

export function registerNotificationNavigationHandler(callback: (tabId: string, metadata?: any) => void) {
  onNotificationClickCallback = callback;
  const electronBridge = getElectronNotifyBridge();
  if (electronBridge && typeof electronBridge.onNotificationClick === 'function' && !electronClickSubscribed) {
    electronClickSubscribed = true;
    electronBridge.onNotificationClick((data: { linkTab?: string; metadata?: any }) => {
      if (data?.linkTab && onNotificationClickCallback) {
        onNotificationClickCallback(data.linkTab, data.metadata);
      }
    });
  }
  if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator && !swMessageSubscribed) {
    swMessageSubscribed = true;
    navigator.serviceWorker.addEventListener('message', (event: MessageEvent) => {
      const payload = event.data;
      if (payload?.type === 'NOTIFICATION_CLICK' && payload?.linkTab && onNotificationClickCallback) {
        onNotificationClickCallback(payload.linkTab, payload.metadata);
      }
    });
  }
}

/**
 * Flash browser document title to attract immediate attention if user is in another tab
 */
let titleFlashTimer: any = null;
let originalDocTitle = '';

export function flashDocumentTitle(alertText: string, durationSeconds: number = 8) {
  if (typeof document === 'undefined') return;
  
  if (!originalDocTitle) {
    originalDocTitle = document.title || 'رویال صنعت سامانه';
  }
  
  if (titleFlashTimer) {
    clearInterval(titleFlashTimer);
    titleFlashTimer = null;
  }

  let isAlert = true;
  let remainingSteps = durationSeconds * 2;

  titleFlashTimer = setInterval(() => {
    if (document.hasFocus() || remainingSteps <= 0) {
      clearInterval(titleFlashTimer);
      titleFlashTimer = null;
      document.title = originalDocTitle;
      return;
    }
    document.title = isAlert ? `🔔 ${alertText}` : originalDocTitle;
    isAlert = !isAlert;
    remainingSteps--;
  }, 700);

  const resetOnFocus = () => {
    if (titleFlashTimer) {
      clearInterval(titleFlashTimer);
      titleFlashTimer = null;
    }
    document.title = originalDocTitle;
    window.removeEventListener('focus', resetOnFocus);
  };
  window.addEventListener('focus', resetOnFocus);
}

/**
 * Send a native notification to Electron Windows Action Center, Tauri OS notification center,
 * or browser/PWA ServiceWorker/Web Notification API (with graceful audio + title-flash fallback on HTTP LAN).
 */
export function sendNativeBrowserNotification(
  title: string,
  options: BrowserNotificationOptions
): Notification | null {
  // 1. Always play audio chime if sound is enabled
  if (options.soundType !== undefined) {
    soundEngine.play(options.soundType);
  } else {
    soundEngine.play('notification');
  }

  // 2. Native Electron OS Notification (Server & Client editions)
  const electronBridge = getElectronNotifyBridge();
  if (electronBridge) {
    void electronBridge
      .showNotification({
        title,
        body: options.body,
        linkTab: options.linkTab,
        metadata: options.metadata,
      })
      .catch(() => {});
    return null;
  }

  // 3. Native Tauri OS Notification
  const tauriNotify = getTauriNotificationApi();
  if (tauriNotify && isTauriRuntime()) {
    try {
      void Promise.resolve(
        tauriNotify.sendNotification({
          title,
          body: options.body,
          icon: options.icon || undefined,
        })
      ).catch(() => {});
      return null;
    } catch {}
  }

  // 4. Web / PWA Notification API (HTTPS / localhost / trusted LAN browsers)
  if (typeof window === 'undefined' || !('Notification' in window) || !window.isSecureContext) {
    if (isElectronRuntime() || isTauriRuntime()) {
      return null;
    }
    flashDocumentTitle(title, 6);
    return null;
  }

  if (Notification.permission !== 'granted') {
    flashDocumentTitle(title, 6);
    return null;
  }

  const notifOptions: NotificationOptions & { vibrate?: number[]; renotify?: boolean } = {
    body: options.body,
    icon: options.icon || '/icon-192.png',
    badge: options.badge || '/icon-192.png',
    tag: options.tag || `anbarmeh-${Date.now()}`,
    silent: options.silent ?? true,
    renotify: true,
    requireInteraction: options.requireInteraction ?? false,
    vibrate: options.vibrate || [180, 80, 180],
    data: {
      linkTab: options.linkTab,
      metadata: options.metadata,
      timestamp: Date.now(),
    },
  };

  if (options.vibrate && 'vibrate' in navigator) {
    try { navigator.vibrate(options.vibrate); } catch {}
  } else if ('vibrate' in navigator) {
    try { navigator.vibrate([180, 80, 180]); } catch {}
  }

  // Prefer ServiceWorker registration.showNotification so Android Chrome & installed PWAs always succeed
  if ('serviceWorker' in navigator && !isElectronRuntime() && !isTauriRuntime()) {
    navigator.serviceWorker
      .getRegistration()
      .then((reg) => {
        if (reg && typeof reg.showNotification === 'function') {
          return reg.showNotification(title, notifOptions).catch(() => {
            try {
              const fallback = new Notification(title, notifOptions);
              fallback.onclick = (event) => {
                event.preventDefault();
                try { window.focus(); } catch {}
                if (options.linkTab && onNotificationClickCallback) {
                  onNotificationClickCallback(options.linkTab, options.metadata);
                }
                fallback.close();
              };
            } catch {}
          });
        }
        try {
          const n = new Notification(title, notifOptions);
          n.onclick = (event) => {
            event.preventDefault();
            try { window.focus(); } catch {}
            if (options.linkTab && onNotificationClickCallback) {
              onNotificationClickCallback(options.linkTab, options.metadata);
            }
            n.close();
          };
        } catch {}
        return undefined;
      })
      .catch(() => {
        flashDocumentTitle(title, 6);
      });
    return null;
  }

  try {
    const notification = new Notification(title, notifOptions);

    notification.onclick = function (event) {
      event.preventDefault();
      try {
        window.focus();
      } catch {}

      if (options.linkTab && onNotificationClickCallback) {
        onNotificationClickCallback(options.linkTab, options.metadata);
      }
      notification.close();
    };

    return notification;
  } catch (err) {
    console.warn('Native notification dispatch failed, fallback active:', err);
    flashDocumentTitle(title, 6);
    return null;
  }
}
