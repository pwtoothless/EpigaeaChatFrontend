// Desktop/Electron notifications, Web Audio pings/ringtone, @mention detection, and VC invite modal

window.EpigaeaNotify = (function () {
    const MUTED_KEY = 'epigaea_notifications_muted';

    let audioCtx = null;
    let ringtoneTimer = null;
    let inviteTimeout = null;
    let activeInvite = null;
    let callbacks = {
        onJoinVc: () => {},
        onDeclineVc: () => {}
    };

    function getAudioContext() {
        if (!audioCtx && typeof window !== 'undefined') {
            const Ctx = window.AudioContext || window.webkitAudioContext;
            if (Ctx) {
                audioCtx = new Ctx();
            }
        }
        if (audioCtx && audioCtx.state === 'suspended') {
            audioCtx.resume().catch(() => {});
        }
        return audioCtx;
    }

    function isMuted() {
        try {
            return localStorage.getItem(MUTED_KEY) === 'true';
        } catch {
            return false;
        }
    }

    function setMuted(muted) {
        try {
            localStorage.setItem(MUTED_KEY, muted ? 'true' : 'false');
        } catch {
            // Ignore storage errors
        }
        updateNotifyButtonUi();
    }

    function toggleMuted() {
        const next = !isMuted();
        setMuted(next);
        if (!next) {
            requestPermission();
            playTextPing();
        } else {
            stopRingtone();
        }
        return next;
    }

    function playTone(freq, startOffsetSec, durationSec, volume, type = 'sine') {
        const ctx = getAudioContext();
        if (!ctx) return;

        const now = ctx.currentTime + startOffsetSec;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = type;
        osc.frequency.setValueAtTime(freq, now);

        gain.gain.setValueAtTime(0.0001, now);
        gain.gain.exponentialRampToValueAtTime(volume, now + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + durationSec);

        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now);
        osc.stop(now + durationSec + 0.02);
    }

    function playTextPing() {
        if (isMuted()) return;
        playTone(784, 0, 0.11, 0.12, 'sine');
        playTone(1046.5, 0.08, 0.16, 0.11, 'sine');
    }

    function playUrgentPing() {
        if (isMuted()) return;
        // Distinct double-pulse urgent chime for @mentions
        playTone(987.77, 0, 0.10, 0.18, 'triangle');
        playTone(1318.51, 0.09, 0.14, 0.18, 'triangle');
        playTone(987.77, 0.25, 0.10, 0.18, 'triangle');
        playTone(1318.51, 0.34, 0.18, 0.18, 'triangle');
    }

    function playRingtoneBurst() {
        if (isMuted()) return;
        playTone(587.33, 0, 0.18, 0.16, 'sine');
        playTone(783.99, 0.18, 0.18, 0.16, 'sine');
        playTone(987.77, 0.36, 0.28, 0.16, 'sine');
    }

    function startRingtone() {
        stopRingtone();
        playRingtoneBurst();
        ringtoneTimer = setInterval(playRingtoneBurst, 2000);
    }

    function stopRingtone() {
        if (ringtoneTimer) {
            clearInterval(ringtoneTimer);
            ringtoneTimer = null;
        }
    }

    function requestPermission() {
        if (typeof Notification === 'undefined') return Promise.resolve('unsupported');
        if (Notification.permission === 'default') {
            return Notification.requestPermission().then(res => {
                updateNotifyButtonUi();
                return res;
            }).catch(() => Notification.permission);
        }
        return Promise.resolve(Notification.permission);
    }

    function showDesktopNotification(title, body, options = {}) {
        if (isMuted() || typeof Notification === 'undefined') return null;
        if (Notification.permission !== 'granted') return null;

        try {
            const notif = new Notification(title, {
                body,
                icon: 'assets/favicon.png',
                tag: options.tag || undefined,
                requireInteraction: Boolean(options.urgent),
                silent: true // We play our own custom Web Audio pings/ringtone
            });
            notif.onclick = () => {
                try {
                    window.focus();
                } catch {}
                if (typeof options.onClick === 'function') {
                    options.onClick();
                }
                notif.close();
            };
            return notif;
        } catch {
            return null;
        }
    }

    function escapeRegExp(str) {
        return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }

    function isUserMentioned(text, username) {
        if (!text || typeof text !== 'string') return false;
        if (/(^|[^a-zA-Z0-9_])@(everyone|here)\b/i.test(text)) {
            return true;
        }
        if (!username) return false;
        const pattern = new RegExp(`(^|[^a-zA-Z0-9_])@${escapeRegExp(username)}(?=$|[^a-zA-Z0-9_.-])`, 'i');
        return pattern.test(text);
    }

    function summarizeMessage(text) {
        const trimmed = (text || '').trim();
        if (/^data:image\//i.test(trimmed) || /\/api\/uploads\/[a-zA-Z0-9_-]+\.(png|jpg|jpeg|gif|webp|avif)$/i.test(trimmed)) {
            return 'Sent an image';
        }
        return trimmed.length > 140 ? `${trimmed.slice(0, 137)}...` : trimmed;
    }

    function notifyIncomingMessage({ username, message, channelName, currentUsername, replyToUsername, replyMention }) {
        if (!username || (currentUsername && username.toLowerCase() === currentUsername.toLowerCase())) {
            return { mentioned: false };
        }

        const isReplyMention = Boolean(replyMention)
            && Boolean(replyToUsername)
            && Boolean(currentUsername)
            && replyToUsername.toLowerCase() === currentUsername.toLowerCase();
        const mentioned = isUserMentioned(message, currentUsername) || isReplyMention;
        const isHidden = typeof document !== 'undefined' && (document.hidden || !document.hasFocus());

        if (mentioned) {
            playUrgentPing();
            const title = isReplyMention && !isUserMentioned(message, currentUsername)
                ? `${username} replied to you in #${channelName || 'general'}`
                : `${username} mentioned you in #${channelName || 'general'}`;
            showDesktopNotification(
                title,
                summarizeMessage(message),
                { tag: `mention-${channelName || 'chat'}`, urgent: true }
            );
        } else {
            playTextPing();
            if (isHidden) {
                showDesktopNotification(
                    `${username} in #${channelName || 'general'}`,
                    summarizeMessage(message),
                    { tag: `msg-${channelName || 'chat'}`, urgent: false }
                );
            }
        }

        return { mentioned };
    }

    function dismissVcInvite() {
        stopRingtone();
        if (inviteTimeout) {
            clearTimeout(inviteTimeout);
            inviteTimeout = null;
        }
        activeInvite = null;
        const modal = document.getElementById('vc-invite-modal');
        if (modal) modal.style.display = 'none';
    }

    function showVcInvite(invite) {
        activeInvite = invite;
        const modal = document.getElementById('vc-invite-modal');
        const textEl = document.getElementById('vc-invite-text');
        const subEl = document.getElementById('vc-invite-sub');

        if (textEl) {
            textEl.textContent = `${invite.from} is inviting you to voice channel #${invite.channelName}`;
        }
        if (subEl) {
            subEl.textContent = invite.serverName ? `Server: ${invite.serverName}` : '';
        }
        if (modal) {
            modal.style.display = 'flex';
        }

        startRingtone();
        showDesktopNotification(
            `Voice Call Invite from ${invite.from}`,
            `Join #${invite.channelName}${invite.serverName ? ` (${invite.serverName})` : ''}`,
            {
                tag: `vc-invite-${invite.channelId}`,
                urgent: true,
                onClick: () => {
                    if (activeInvite) {
                        const inv = activeInvite;
                        dismissVcInvite();
                        callbacks.onJoinVc(inv);
                    }
                }
            }
        );

        if (inviteTimeout) clearTimeout(inviteTimeout);
        inviteTimeout = setTimeout(() => {
            dismissVcInvite();
        }, 30000);
    }

    function updateNotifyButtonUi() {
        const btn = document.getElementById('notify-toggle-btn');
        if (!btn) return;
        const muted = isMuted();
        const perm = typeof Notification !== 'undefined' ? Notification.permission : 'unsupported';
        if (muted) {
            btn.textContent = 'Notifications: Off';
            btn.classList.add('muted');
            btn.title = 'Click to enable notification sounds & alerts';
        } else if (perm === 'default') {
            btn.textContent = 'Enable Alerts';
            btn.classList.remove('muted');
            btn.title = 'Click to grant desktop notification permission';
        } else {
            btn.textContent = 'Alerts: On';
            btn.classList.remove('muted');
            btn.title = 'Click to mute notification sounds & alerts';
        }
    }

    function init(opts = {}) {
        if (typeof opts.onJoinVc === 'function') callbacks.onJoinVc = opts.onJoinVc;
        if (typeof opts.onDeclineVc === 'function') callbacks.onDeclineVc = opts.onDeclineVc;

        // Unlock Web Audio on first user interaction
        if (typeof document !== 'undefined') {
            const unlock = () => {
                getAudioContext();
                document.removeEventListener('pointerdown', unlock);
                document.removeEventListener('keydown', unlock);
            };
            document.addEventListener('pointerdown', unlock);
            document.addEventListener('keydown', unlock);
        }

        const joinBtn = document.getElementById('vc-invite-accept-btn');
        const declineBtn = document.getElementById('vc-invite-decline-btn');
        const toggleBtn = document.getElementById('notify-toggle-btn');

        if (joinBtn) {
            joinBtn.addEventListener('click', () => {
                if (!activeInvite) return;
                const inv = activeInvite;
                dismissVcInvite();
                callbacks.onJoinVc(inv);
            });
        }
        if (declineBtn) {
            declineBtn.addEventListener('click', () => {
                if (!activeInvite) return;
                const inv = activeInvite;
                dismissVcInvite();
                callbacks.onDeclineVc(inv);
            });
        }
        if (toggleBtn) {
            toggleBtn.addEventListener('click', () => {
                if (!isMuted() && typeof Notification !== 'undefined' && Notification.permission === 'default') {
                    requestPermission();
                } else {
                    toggleMuted();
                }
            });
            updateNotifyButtonUi();
        }
    }

    return {
        init,
        requestPermission,
        isUserMentioned,
        notifyIncomingMessage,
        showVcInvite,
        dismissVcInvite,
        playTextPing,
        playUrgentPing,
        startRingtone,
        stopRingtone,
        toggleMuted,
        isMuted
    };
})();
