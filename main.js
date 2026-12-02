let localStream = null;
let screenShareAudioTrack = null;
let screenShareAudioStream = null;
let screenAudioSenders = {};
const peerConnections = {};
const pendingIceCandidates = {};
const makingOffer = {};
const audioMonitors = {};
const speakingUsers = new Set();
let sharedAudioContext = null;
let socket = null;

const appState = {
    token: null,
    user: null,
    servers: [],
    activeServer: null,
    channels: [],
    activeChannelId: null,
    activeVoiceChannelId: null,
    members: [],
    onlineUsers: [],
    voiceChannels: {},
    messages: [],
    messagesById: {},
    readReceipts: {},
    unreadCounts: {},
    pinnedMessages: [],
    typingUsers: {},
    replyTarget: null,
    editingMessageId: null,
    pendingProfileAvatarUrl: null
};

function getApiBase() {
    return window.EpigaeaConfig.getApiBase();
}

function getWsUrl() {
    return window.EpigaeaConfig.getWsUrl();
}

function showToast(message, isError = false) {
    const toast = document.getElementById('toast-banner');
    toast.textContent = message;
    toast.className = isError ? 'toast-banner error' : 'toast-banner';
    toast.style.display = 'block';
    clearTimeout(toast._timer);
    toast._timer = setTimeout(() => {
        toast.style.display = 'none';
    }, 3500);
}

function closeModals() {
    document.getElementById('create-server-modal').style.display = 'none';
    document.getElementById('join-server-modal').style.display = 'none';
    document.getElementById('create-channel-modal').style.display = 'none';
    const editProf = document.getElementById('edit-profile-modal');
    if (editProf) editProf.style.display = 'none';
    const viewProf = document.getElementById('view-profile-modal');
    if (viewProf) viewProf.style.display = 'none';
    const appSettings = document.getElementById('app-settings-modal');
    if (appSettings) appSettings.style.display = 'none';
}

function resolveAssetUrl(url) {
    if (!url || typeof url !== 'string') return null;
    const trimmed = url.trim();
    if (!trimmed) return null;
    if (trimmed.startsWith('/api/uploads/')) {
        const base = (getApiBase() || '').replace(/\/+$/, '');
        return base ? `${base}${trimmed}` : trimmed;
    }
    return trimmed;
}

function getAvatarColor(username) {
    let hash = 0;
    const str = String(username || 'U');
    for (let i = 0; i < str.length; i++) {
        hash = ((hash << 5) - hash) + str.charCodeAt(i);
        hash |= 0;
    }
    const hue = Math.abs(hash) % 360;
    return `hsl(${hue}, 62%, 44%)`;
}

function getInitials(username) {
    const clean = String(username || '?').trim();
    if (!clean) return '?';
    return clean.slice(0, 2).toUpperCase();
}

function createAvatarElement(username, avatarUrl, sizeClass = '', onClick = null) {
    const el = document.createElement('div');
    el.className = 'user-avatar' + (sizeClass ? ` ${sizeClass}` : '');
    const resolved = resolveAssetUrl(avatarUrl);
    if (resolved) {
        const img = document.createElement('img');
        img.src = resolved;
        img.alt = username || 'Avatar';
        el.appendChild(img);
    } else {
        el.style.background = getAvatarColor(username);
        el.textContent = getInitials(username);
    }
    if (onClick) {
        el.addEventListener('click', (e) => {
            e.stopPropagation();
            onClick();
        });
    }
    return el;
}

function findMemberProfile(username) {
    if (!username) return null;
    const lower = username.toLowerCase();
    const m = (appState.members || []).find(item => item.username && item.username.toLowerCase() === lower);
    if (m) return m;
    if (appState.user && appState.user.username.toLowerCase() === lower) {
        return {
            userId: appState.user.id,
            username: appState.user.username,
            role: appState.activeServer ? appState.activeServer.role : 'MEMBER',
            isGlobalAdmin: appState.user.isGlobalAdmin,
            avatarUrl: appState.user.avatarUrl || null,
            bio: appState.user.bio || ''
        };
    }
    return { username, role: 'MEMBER', isGlobalAdmin: false, avatarUrl: null, bio: '' };
}

function openViewProfile(username) {
    const profile = findMemberProfile(username);
    if (!profile) return;
    const avatarWrap = document.getElementById('view-profile-avatar');
    const nameEl = document.getElementById('view-profile-username');
    const roleEl = document.getElementById('view-profile-role');
    const bioEl = document.getElementById('view-profile-bio');
    if (avatarWrap) {
        avatarWrap.innerHTML = '';
        avatarWrap.appendChild(createAvatarElement(profile.username, profile.avatarUrl, 'lg'));
    }
    if (nameEl) nameEl.textContent = profile.username;
    if (roleEl) {
        if (profile.isGlobalAdmin) {
            roleEl.textContent = 'Global Admin';
            roleEl.style.display = 'inline-block';
        } else if (profile.role === 'OWNER') {
            roleEl.textContent = 'Owner';
            roleEl.style.display = 'inline-block';
        } else {
            roleEl.style.display = 'none';
        }
    }
    if (bioEl) {
        bioEl.textContent = profile.bio && profile.bio.trim() ? profile.bio : 'No bio set yet.';
    }
    document.getElementById('view-profile-modal').style.display = 'flex';
}

function renderEditProfilePreview() {
    const wrap = document.getElementById('edit-profile-avatar-preview');
    if (!wrap || !appState.user) return;
    wrap.innerHTML = '';
    wrap.appendChild(createAvatarElement(appState.user.username, appState.pendingProfileAvatarUrl, 'lg'));
}

function openEditProfileModal() {
    if (!appState.user) return;
    appState.pendingProfileAvatarUrl = appState.user.avatarUrl || null;
    renderEditProfilePreview();
    const bioInput = document.getElementById('profile-bio-input');
    const countEl = document.getElementById('profile-bio-count');
    if (bioInput) {
        bioInput.value = appState.user.bio || '';
        if (countEl) countEl.textContent = `${bioInput.value.length}/300`;
    }
    document.getElementById('edit-profile-modal').style.display = 'flex';
}

function openMobileDrawer() {
    const drawer = document.getElementById('nav-drawer');
    const backdrop = document.getElementById('mobile-drawer-backdrop');
    if (drawer) drawer.classList.add('open');
    if (backdrop) backdrop.classList.add('open');
}

function closeMobileDrawer() {
    const drawer = document.getElementById('nav-drawer');
    const backdrop = document.getElementById('mobile-drawer-backdrop');
    if (drawer) drawer.classList.remove('open');
    if (backdrop) backdrop.classList.remove('open');
}

function toggleMobileDrawer() {
    const drawer = document.getElementById('nav-drawer');
    if (drawer && drawer.classList.contains('open')) {
        closeMobileDrawer();
    } else {
        openMobileDrawer();
    }
}

document.getElementById('mobile-menu-btn')?.addEventListener('click', toggleMobileDrawer);
document.getElementById('mobile-drawer-backdrop')?.addEventListener('click', closeMobileDrawer);

function escapeHtml(str) {
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
}

// --- Login ---

document.getElementById('login-form').addEventListener('submit', async function (event) {
    event.preventDefault();
    if (window.EpigaeaPWA && window.EpigaeaPWA.isBlocked()) return;
    const username = document.getElementById('username').value.trim();
    const password = document.getElementById('password').value;
    const errorEl = document.getElementById('login-error');
    errorEl.style.display = 'none';

    try {
        const response = await fetch(`${getApiBase()}/api/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username, password })
        });
        const data = await response.json();

        if (data.success && data.token) {
            appState.token = data.token;
            try {
                document.getElementById('login-sound').play();
            } catch (e) {
                console.error('Could not play login sound:', e);
            }

            const loginContainer = document.querySelector('.login-container');
            const appWrapper = document.getElementById('app-wrapper');
            loginContainer.classList.add('fade-out');

            setTimeout(() => {
                loginContainer.style.display = 'none';
                appWrapper.style.display = 'flex';
                setTimeout(() => {
                    appWrapper.classList.add('fade-in');
                    establishWebSocket(data.token);
                    if (window.EpigaeaNotify) {
                        window.EpigaeaNotify.requestPermission();
                    }
                }, 10);
            }, 350);
        } else {
            errorEl.textContent = data.message || 'Login failed';
            errorEl.style.display = 'block';
        }
    } catch (error) {
        console.error('Error:', error);
        errorEl.textContent = 'Could not reach server.';
        errorEl.style.display = 'block';
    }
});

// --- WebRTC Media Controls ---

function toggleElementFullscreen(el) {
    if (!el) return;
    if (document.fullscreenElement) {
        document.exitFullscreen().catch(() => {});
    } else if (el.requestFullscreen) {
        el.requestFullscreen().catch(err => console.warn('Fullscreen failed:', err));
    }
}

function getOrCreateVideoTile(videoId, labelText, isMuted = false) {
    let videoEl = document.getElementById(videoId);
    if (videoEl) return videoEl;

    const tile = document.createElement('div');
    tile.className = 'video-tile';
    tile.id = 'tile-' + videoId;

    videoEl = document.createElement('video');
    videoEl.id = videoId;
    videoEl.autoplay = true;
    videoEl.playsInline = true;
    videoEl.muted = isMuted;
    videoEl.addEventListener('dblclick', () => toggleElementFullscreen(tile));

    const overlay = document.createElement('div');
    overlay.className = 'video-tile-overlay';

    const label = document.createElement('span');
    label.className = 'video-tile-label';
    label.textContent = labelText;

    const fsBtn = document.createElement('button');
    fsBtn.type = 'button';
    fsBtn.className = 'video-fullscreen-btn';
    fsBtn.title = 'Toggle Fullscreen';
    fsBtn.textContent = '\u26F6 Fullscreen';
    fsBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleElementFullscreen(tile);
    });

    overlay.appendChild(label);
    overlay.appendChild(fsBtn);
    tile.appendChild(videoEl);
    tile.appendChild(overlay);

    document.getElementById('video-modal').style.display = 'flex';
    document.getElementById('video-grid').appendChild(tile);
    return videoEl;
}

function stopScreenShareAudio() {
    for (const [targetUser, sender] of Object.entries(screenAudioSenders)) {
        const peer = peerConnections[targetUser];
        if (peer && sender) {
            try {
                peer.removeTrack(sender);
            } catch (_) {}
        }
    }
    screenAudioSenders = {};

    if (screenShareAudioTrack) {
        try {
            screenShareAudioTrack.stop();
        } catch (_) {}
        screenShareAudioTrack = null;
    }
    screenShareAudioStream = null;
    window.__epigaeaScreenAudioTrackId = null;
}

async function addStreamToPeers(newStream, options = {}) {
    const isScreenShare = Boolean(options.isScreenShare);
    document.getElementById('video-modal').style.display = 'flex';
    const videoTrack = newStream.getVideoTracks()[0];
    if (!videoTrack) return;

    stopScreenShareAudio();

    const localLabel = appState.user ? `${appState.user.username} (You)` : 'You';
    const localVideo = getOrCreateVideoTile('local-video', localLabel, true);
    localVideo.srcObject = new MediaStream([videoTrack]);

    if (localStream) {
        const oldVideoTrack = localStream.getVideoTracks()[0];
        if (oldVideoTrack) {
            localStream.removeTrack(oldVideoTrack);
            oldVideoTrack.stop();
        }
        localStream.addTrack(videoTrack);
    } else {
        localStream = new MediaStream([videoTrack]);
    }

    const screenAudioTrack = isScreenShare ? newStream.getAudioTracks()[0] : null;
    if (screenAudioTrack) {
        screenShareAudioTrack = screenAudioTrack;
        screenShareAudioStream = new MediaStream([screenAudioTrack]);
        window.__epigaeaScreenAudioTrackId = screenAudioTrack.id;
        screenAudioTrack.addEventListener('ended', () => {
            if (screenShareAudioTrack === screenAudioTrack) {
                stopScreenShareAudio();
            }
        });
    }

    if (isScreenShare) {
        videoTrack.addEventListener('ended', () => {
            if (screenShareAudioTrack === screenAudioTrack) {
                stopScreenShareAudio();
            }
        });
    }

    for (const [targetUser, peer] of Object.entries(peerConnections)) {
        const sender = peer.getSenders().find(s => s.track && s.track.kind === 'video');
        if (sender) {
            sender.replaceTrack(videoTrack);
        } else {
            peer.addTrack(videoTrack, localStream);
        }

        if (screenAudioTrack && screenShareAudioStream) {
            screenAudioSenders[targetUser] = peer.addTrack(screenAudioTrack, screenShareAudioStream);
        }
    }
}

async function startCamera() {
    try {
        const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
        addStreamToPeers(stream, { isScreenShare: false });
    } catch (err) {
        showToast('Camera access denied.', true);
    }
}

async function startScreenShare() {
    let stream;
    try {
        stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
    } catch (err) {
        if (err && (err.name === 'NotSupportedError' || err.name === 'NotFoundError' || err.name === 'OverconstrainedError')) {
            try {
                stream = await navigator.mediaDevices.getDisplayMedia({ video: true });
            } catch (_) {
                showToast('Screen sharing canceled.', true);
                return;
            }
        } else {
            showToast('Screen sharing canceled.', true);
            return;
        }
    }
    addStreamToPeers(stream, { isScreenShare: true });
}

function getAudioContext() {
    if (!sharedAudioContext) {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (AudioCtx) sharedAudioContext = new AudioCtx();
    }
    if (sharedAudioContext && sharedAudioContext.state === 'suspended') {
        sharedAudioContext.resume().catch(() => {});
    }
    return sharedAudioContext;
}

function setUserSpeakingState(username, isSpeaking) {
    if (!username) return;
    if (isSpeaking) speakingUsers.add(username);
    else speakingUsers.delete(username);

    const participantEls = document.querySelectorAll(`.voice-participant[data-voice-user="${CSS.escape(username)}"]`);
    participantEls.forEach(el => {
        el.classList.toggle('speaking', isSpeaking);
        const icon = el.querySelector('.voice-wave-icon');
        if (icon) icon.classList.toggle('speaking', isSpeaking);
    });

    if (appState.user && username === appState.user.username) {
        const localWave = document.getElementById('local-mic-wave');
        const label = document.getElementById('mic-status-label');
        if (localWave) localWave.classList.toggle('speaking', isSpeaking);
        if (label && appState.activeVoiceChannelId) {
            label.textContent = isSpeaking ? 'Speaking (Mic Heard)' : 'Mic Ready';
        }
    }
}

function stopAudioMonitor(key) {
    const mon = audioMonitors[key];
    if (!mon) return;
    clearInterval(mon.timer);
    try { mon.source.disconnect(); } catch (_) {}
    delete audioMonitors[key];
    if (key === '__local__' && appState.user) {
        setUserSpeakingState(appState.user.username, false);
    } else {
        setUserSpeakingState(key, false);
    }
}

function startAudioActivityMonitor(key, stream, usernameForUi) {
    stopAudioMonitor(key);
    if (!stream || stream.getAudioTracks().length === 0) return;

    const ctx = getAudioContext();
    if (!ctx) return;

    try {
        const source = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 512;
        analyser.smoothingTimeConstant = 0.4;
        source.connect(analyser);

        const data = new Uint8Array(analyser.frequencyBinCount);
        let lastSpeaking = false;
        let holdUntil = 0;

        const timer = setInterval(() => {
            analyser.getByteFrequencyData(data);
            let sum = 0;
            for (let i = 0; i < data.length; i++) sum += data[i];
            const avg = sum / data.length;
            const now = Date.now();
            if (avg > 10) {
                holdUntil = now + 260;
            }
            const isSpeaking = now < holdUntil;
            if (isSpeaking !== lastSpeaking) {
                lastSpeaking = isSpeaking;
                setUserSpeakingState(usernameForUi, isSpeaking);
            }
        }, 70);

        audioMonitors[key] = { source, analyser, timer };
    } catch (e) {
        console.warn('Could not start audio monitor:', e);
    }
}

function cleanupPeer(targetUser) {
    if (peerConnections[targetUser]) {
        peerConnections[targetUser].close();
        delete peerConnections[targetUser];
    }
    delete screenAudioSenders[targetUser];
    delete pendingIceCandidates[targetUser];
    delete makingOffer[targetUser];
    stopAudioMonitor(targetUser);

    const audioEl = document.getElementById('audio-' + targetUser);
    if (audioEl) audioEl.remove();
    const screenAudioEl = document.getElementById('audio-screen-' + targetUser);
    if (screenAudioEl) screenAudioEl.remove();
    const videoTile = document.getElementById('tile-video-' + targetUser);
    if (videoTile) {
        videoTile.remove();
    } else {
        const videoEl = document.getElementById('video-' + targetUser);
        if (videoEl) videoEl.remove();
    }
}

function joinVoiceChannel(channelId) {
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    if (appState.activeVoiceChannelId === channelId) return;

    // Clean up any previous voice session cleanly
    if (appState.activeVoiceChannelId !== null) {
        leaveVoiceChannel();
    }

    getAudioContext();

    const voiceStatusBar = document.getElementById('voice-status-bar');
    const micLabel = document.getElementById('mic-status-label');

    EpigaeaVoice.acquireMicrophone((isSpeaking) => {
        if (appState.user) {
            setUserSpeakingState(appState.user.username, isSpeaking);
        }
    })
        .then(stream => {
            localStream = stream;
            appState.activeVoiceChannelId = channelId;
            document.getElementById('leave-voice-btn').style.display = 'block';
            if (voiceStatusBar) voiceStatusBar.style.display = 'flex';
            if (micLabel) micLabel.textContent = EpigaeaVoice.isMuted() ? 'Muted' : 'Mic Ready';
            socket.send(JSON.stringify({ type: 'join-voice', channelId }));
            renderMembers();
        })
        .catch(() => {
            // Allow joining voice presence even without microphone in headless/test environments
            appState.activeVoiceChannelId = channelId;
            document.getElementById('leave-voice-btn').style.display = 'block';
            if (voiceStatusBar) voiceStatusBar.style.display = 'flex';
            if (micLabel) micLabel.textContent = 'Listen Only (No Mic)';
            socket.send(JSON.stringify({ type: 'join-voice', channelId }));
            renderMembers();
        });
}

function leaveVoiceChannel() {
    if (socket && socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ type: 'leave-voice' }));
    }
    appState.activeVoiceChannelId = null;
    renderMembers();
    document.getElementById('leave-voice-btn').style.display = 'none';
    const voiceStatusBar = document.getElementById('voice-status-bar');
    if (voiceStatusBar) voiceStatusBar.style.display = 'none';
    stopAudioMonitor('__local__');
    stopScreenShareAudio();
    EpigaeaVoice.releaseMicrophone();

    for (const user of Object.keys(peerConnections)) {
        cleanupPeer(user);
    }
    if (localStream) {
        localStream.getTracks().forEach(t => t.stop());
        localStream = null;
    }
}

async function sendOfferToPeer(targetUser, peer) {
    if (!peer || makingOffer[targetUser] || peer.signalingState !== 'stable') return;
    try {
        makingOffer[targetUser] = true;
        const offer = await peer.createOffer();
        await peer.setLocalDescription(offer);
        socket.send(JSON.stringify({ type: 'webrtc-offer', target: targetUser, offer: peer.localDescription }));
    } catch (e) {
        console.error('Error creating WebRTC offer:', e);
    } finally {
        makingOffer[targetUser] = false;
    }
}

async function flushIceCandidates(targetUser, peer) {
    const queue = pendingIceCandidates[targetUser];
    if (!queue || queue.length === 0 || !peer.remoteDescription) return;
    while (queue.length > 0) {
        const candidate = queue.shift();
        try {
            await peer.addIceCandidate(new RTCIceCandidate(candidate));
        } catch (e) {
            console.warn('Failed adding queued ICE candidate:', e);
        }
    }
}

function createPeerConnection(targetUser, isInitiator = false) {
    if (peerConnections[targetUser]) {
        cleanupPeer(targetUser);
    }

    const rtcConfig = {
        iceServers: [
            { urls: 'stun:stun.l.google.com:19302' },
            { urls: 'stun:stun1.l.google.com:19302' }
        ]
    };
    const peer = new RTCPeerConnection(rtcConfig);
    pendingIceCandidates[targetUser] = [];

    if (localStream) {
        localStream.getTracks().forEach(track => peer.addTrack(track, localStream));
    }
    if (screenShareAudioTrack && screenShareAudioTrack.readyState === 'live' && screenShareAudioStream) {
        screenAudioSenders[targetUser] = peer.addTrack(screenShareAudioTrack, screenShareAudioStream);
    }

    // Ensure audio transceiver exists even if this user joined listen-only (no mic)
    const hasAudioSender = peer.getSenders().some(s => s.track && s.track.kind === 'audio');
    if (!hasAudioSender && isInitiator) {
        peer.addTransceiver('audio', { direction: 'recvonly' });
    }

    peer.onnegotiationneeded = async () => {
        await sendOfferToPeer(targetUser, peer);
    };

    peer.onicecandidate = (event) => {
        if (event.candidate) {
            socket.send(JSON.stringify({ type: 'webrtc-ice', target: targetUser, candidate: event.candidate }));
        }
    };

    peer.ontrack = (event) => {
        const track = event.track;
        const trackStream = new MediaStream([track]);

        if (track.kind === 'audio') {
            let primaryAudioEl = document.getElementById('audio-' + targetUser);
            const existingPrimaryTrack = primaryAudioEl && primaryAudioEl.srcObject
                ? primaryAudioEl.srcObject.getAudioTracks()[0]
                : null;
            const hasDifferentLivePrimaryTrack = existingPrimaryTrack
                && existingPrimaryTrack.readyState === 'live'
                && existingPrimaryTrack.id !== track.id;

            if (hasDifferentLivePrimaryTrack) {
                let screenAudioEl = document.getElementById('audio-screen-' + targetUser);
                if (!screenAudioEl) {
                    screenAudioEl = document.createElement('audio');
                    screenAudioEl.id = 'audio-screen-' + targetUser;
                    screenAudioEl.autoplay = true;
                    screenAudioEl.playsInline = true;
                    document.body.appendChild(screenAudioEl);
                }
                screenAudioEl.srcObject = trackStream;
                EpigaeaVoice.applyOutputDeviceToElement(screenAudioEl);
                screenAudioEl.play().catch(err => console.warn('Remote screen audio play blocked:', err));
                track.addEventListener('ended', () => {
                    if (screenAudioEl.srcObject === trackStream) {
                        screenAudioEl.remove();
                    }
                });
            } else {
                if (!primaryAudioEl) {
                    primaryAudioEl = document.createElement('audio');
                    primaryAudioEl.id = 'audio-' + targetUser;
                    primaryAudioEl.autoplay = true;
                    primaryAudioEl.playsInline = true;
                    document.body.appendChild(primaryAudioEl);
                }
                primaryAudioEl.srcObject = trackStream;
                EpigaeaVoice.applyOutputDeviceToElement(primaryAudioEl);
                primaryAudioEl.play().catch(err => console.warn('Remote audio play blocked:', err));
                startAudioActivityMonitor(targetUser, trackStream, targetUser);
            }
        } else if (track.kind === 'video') {
            const videoEl = getOrCreateVideoTile('video-' + targetUser, targetUser, true);
            videoEl.srcObject = trackStream;
        }
    };

    peerConnections[targetUser] = peer;

    if (isInitiator) {
        sendOfferToPeer(targetUser, peer);
    }

    return peer;
}

// --- Rendering ---

function renderServerRail() {
    const listEl = document.getElementById('server-list');
    listEl.innerHTML = '';
    appState.servers.forEach(srv => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'server-pill' + (appState.activeServer && appState.activeServer.id === srv.id ? ' active' : '');
        btn.title = srv.name;
        btn.dataset.serverId = srv.id;
        const initials = srv.name
            .split(/\s+/)
            .filter(Boolean)
            .slice(0, 2)
            .map(w => w[0].toUpperCase())
            .join('') || 'S';
        btn.textContent = initials;
        btn.addEventListener('click', () => {
            socket.send(JSON.stringify({ type: 'select-server', serverId: srv.id }));
        });
        listEl.appendChild(btn);
    });
}

function renderSidebar() {
    const srv = appState.activeServer;
    const serverNameEl = document.getElementById('current-server-name');
    const roleBadgeEl = document.getElementById('role-badge');
    const inviteBoxEl = document.getElementById('invite-box');
    const addTextBtn = document.getElementById('add-text-channel-btn');
    const addVoiceBtn = document.getElementById('add-voice-channel-btn');

    if (!srv) {
        serverNameEl.textContent = 'No Server';
        roleBadgeEl.style.display = 'none';
        inviteBoxEl.style.display = 'none';
        addTextBtn.style.display = 'none';
        addVoiceBtn.style.display = 'none';
        return;
    }

    serverNameEl.textContent = srv.name;

    if (appState.user && appState.user.isGlobalAdmin) {
        roleBadgeEl.textContent = 'Global Admin';
        roleBadgeEl.style.display = 'inline-block';
    } else if (srv.canManage) {
        roleBadgeEl.textContent = 'Owner';
        roleBadgeEl.style.display = 'inline-block';
    } else {
        roleBadgeEl.style.display = 'none';
    }

    if (srv.canManage && srv.inviteCode) {
        document.getElementById('invite-code-text').textContent = srv.inviteCode;
        inviteBoxEl.style.display = 'flex';
        addTextBtn.style.display = 'inline-flex';
        addVoiceBtn.style.display = 'inline-flex';
    } else {
        inviteBoxEl.style.display = 'none';
        addTextBtn.style.display = 'none';
        addVoiceBtn.style.display = 'none';
    }

    const textListEl = document.getElementById('text-channel-list');
    const voiceListEl = document.getElementById('voice-channel-list');
    textListEl.innerHTML = '';
    voiceListEl.innerHTML = '';

    const textChannels = appState.channels.filter(c => c.type === 'TEXT');
    const voiceChannels = appState.channels.filter(c => c.type === 'VOICE');

    textChannels.forEach(ch => {
        const li = document.createElement('li');
        li.className = 'channel-item' + (appState.activeChannelId === ch.id ? ' active' : '');
        li.dataset.channelId = ch.id;

        const label = document.createElement('span');
        label.className = 'channel-label';
        label.textContent = `# ${ch.name}`;
        const unread = appState.unreadCounts ? (appState.unreadCounts[String(ch.id)] || 0) : 0;
        if (unread > 0 && appState.activeChannelId !== ch.id) {
            const badge = document.createElement('span');
            badge.className = 'channel-unread-badge';
            badge.textContent = unread > 99 ? '99+' : String(unread);
            label.appendChild(badge);
        }
        label.addEventListener('click', () => {
            appState.activeChannelId = ch.id;
            if (appState.unreadCounts) appState.unreadCounts[String(ch.id)] = 0;
            clearReplyTarget();
            appState.editingMessageId = null;
            renderSidebar();
            updateChannelHeader();
            closeMobileDrawer();
            socket.send(JSON.stringify({ type: 'select-channel', channelId: ch.id }));
        });
        li.appendChild(label);

        if (srv.canManage && textChannels.length > 1) {
            const delBtn = document.createElement('button');
            delBtn.type = 'button';
            delBtn.className = 'channel-del-btn';
            delBtn.title = 'Delete Channel';
            delBtn.textContent = '×';
            delBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                socket.send(JSON.stringify({ type: 'delete-channel', serverId: srv.id, channelId: ch.id }));
            });
            li.appendChild(delBtn);
        }
        textListEl.appendChild(li);
    });

    voiceChannels.forEach(ch => {
        const li = document.createElement('li');
        li.className = 'channel-item voice-item' + (appState.activeVoiceChannelId === ch.id ? ' active' : '');
        li.dataset.channelId = ch.id;

        const row = document.createElement('div');
        row.className = 'voice-item-row';

        const label = document.createElement('span');
        label.className = 'channel-label';
        label.textContent = `\uD83D\uDD0A ${ch.name}`;
        label.addEventListener('click', () => joinVoiceChannel(ch.id));
        row.appendChild(label);

        if (srv.canManage) {
            const delBtn = document.createElement('button');
            delBtn.type = 'button';
            delBtn.className = 'channel-del-btn';
            delBtn.title = 'Delete Voice Channel';
            delBtn.textContent = '×';
            delBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                socket.send(JSON.stringify({ type: 'delete-channel', serverId: srv.id, channelId: ch.id }));
            });
            row.appendChild(delBtn);
        }

        const usersDiv = document.createElement('div');
        usersDiv.className = 'channel-users';
        const participants = appState.voiceChannels[String(ch.id)] || [];
        participants.forEach(pUser => {
            const pRow = document.createElement('div');
            const isSpeaking = speakingUsers.has(pUser);
            pRow.className = 'voice-participant' + (isSpeaking ? ' speaking' : '');
            pRow.dataset.voiceUser = pUser;

            const waveIcon = document.createElement('span');
            waveIcon.className = 'voice-wave-icon' + (isSpeaking ? ' speaking' : '');
            waveIcon.innerHTML = '<span></span><span></span><span></span>';
            pRow.appendChild(waveIcon);

            const profile = findMemberProfile(pUser);
            pRow.appendChild(createAvatarElement(pUser, profile ? profile.avatarUrl : null, 'xs'));

            const nameEl = document.createElement('span');
            nameEl.textContent = pUser;
            pRow.appendChild(nameEl);

            usersDiv.appendChild(pRow);
        });

        li.appendChild(row);
        li.appendChild(usersDiv);
        voiceListEl.appendChild(li);
    });

    renderMembers();
    updateChannelHeader();
}

function renderMembers() {
    const userList = document.getElementById('user-list');
    userList.innerHTML = '';
    const onlineSet = new Set(appState.onlineUsers || []);

    const listToRender = (appState.members && appState.members.length > 0)
        ? appState.members
        : (appState.onlineUsers || []).map(u => ({ username: u, role: 'MEMBER', isGlobalAdmin: false }));

    listToRender.forEach(m => {
        const li = document.createElement('li');
        const isOnline = onlineSet.has(m.username);
        li.style.cursor = 'pointer';
        li.addEventListener('click', () => openViewProfile(m.username));

        const dot = document.createElement('span');
        dot.className = isOnline ? 'status-dot online' : 'status-dot offline';
        li.appendChild(dot);

        li.appendChild(createAvatarElement(m.username, m.avatarUrl, 'sm'));

        const nameSpan = document.createElement('span');
        nameSpan.textContent = m.username;
        li.appendChild(nameSpan);

        if (m.isGlobalAdmin) {
            const tag = document.createElement('span');
            tag.className = 'member-tag admin';
            tag.textContent = 'ADMIN';
            li.appendChild(tag);
        } else if (m.role === 'OWNER') {
            const tag = document.createElement('span');
            tag.className = 'member-tag owner';
            tag.textContent = 'OWNER';
            li.appendChild(tag);
        }

        const isSelf = appState.user && m.username.toLowerCase() === appState.user.username.toLowerCase();
        if (isOnline && !isSelf && appState.activeVoiceChannelId) {
            const invBtn = document.createElement('button');
            invBtn.type = 'button';
            invBtn.className = 'member-vc-invite-btn';
            invBtn.title = `Invite ${m.username} to your voice channel`;
            invBtn.textContent = 'Invite VC';
            invBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                if (!socket || socket.readyState !== WebSocket.OPEN) return;
                socket.send(JSON.stringify({
                    type: 'vc-invite',
                    target: m.username,
                    channelId: appState.activeVoiceChannelId
                }));
                showToast(`Invited ${m.username} to voice channel`);
            });
            li.appendChild(invBtn);
        }
        userList.appendChild(li);
    });
}

const QUICK_EMOJIS = ['👍', '❤️', '😂', '😮', '😢', '🔥', '🎉', '👀'];

function updateChannelHeader() {
    const ch = appState.channels.find(c => c.id === appState.activeChannelId);
    document.getElementById('current-channel-name').textContent = ch ? ch.name : 'general';
    if (appState.user) {
        document.getElementById('current-user-label').textContent =
            appState.user.isGlobalAdmin ? `${appState.user.username} (Admin)` : appState.user.username;
        const avatarWrap = document.getElementById('current-user-avatar-wrap');
        if (avatarWrap) {
            avatarWrap.innerHTML = '';
            avatarWrap.appendChild(createAvatarElement(appState.user.username, appState.user.avatarUrl, 'sm'));
        }
    }
    updatePinnedBadge();
}

function summarizeSnippet(text) {
    if (!text) return '';
    const trimmed = String(text).trim();
    if (/^data:image\//i.test(trimmed) || /\/api\/uploads\/[a-zA-Z0-9_-]+\.(png|jpg|jpeg|gif|webp|avif)$/i.test(trimmed)) {
        return '[Image]';
    }
    return trimmed.length > 90 ? `${trimmed.slice(0, 87)}...` : trimmed;
}

function setReplyTarget(msg) {
    if (!msg) return;
    appState.replyTarget = {
        id: msg.id,
        username: msg.username,
        snippet: summarizeSnippet(msg.message),
        mention: true
    };
    renderReplyPreviewBar();
    document.getElementById('chat-input')?.focus();
}

function clearReplyTarget() {
    appState.replyTarget = null;
    renderReplyPreviewBar();
}

function renderReplyPreviewBar() {
    const bar = document.getElementById('reply-preview-bar');
    if (!bar) return;
    if (!appState.replyTarget) {
        bar.style.display = 'none';
        return;
    }
    document.getElementById('reply-target-username').textContent = appState.replyTarget.username;
    document.getElementById('reply-target-snippet').textContent = appState.replyTarget.snippet;
    const toggleBtn = document.getElementById('reply-mention-toggle');
    if (toggleBtn) {
        toggleBtn.classList.toggle('active', appState.replyTarget.mention);
        toggleBtn.textContent = appState.replyTarget.mention ? '@Mention: ON' : '@Mention: OFF';
    }
    bar.style.display = 'flex';
}

function scrollToMessage(messageId) {
    const el = document.getElementById(`msg-${messageId}`);
    if (!el) {
        showToast('Referenced message is not in current view');
        return;
    }
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    el.classList.add('msg-highlight');
    setTimeout(() => el.classList.remove('msg-highlight'), 1800);
}

function updatePinnedBadge() {
    const badge = document.getElementById('pinned-count-badge');
    if (!badge) return;
    const count = (appState.pinnedMessages || []).length;
    badge.textContent = String(count);
    badge.style.display = count > 0 ? 'inline-block' : 'none';
}

function renderPinnedMessages() {
    updatePinnedBadge();
    const listEl = document.getElementById('pinned-messages-list');
    if (!listEl) return;
    listEl.innerHTML = '';
    const pins = appState.pinnedMessages || [];
    if (pins.length === 0) {
        const empty = document.createElement('div');
        empty.style.fontSize = '0.84rem';
        empty.style.color = '#666';
        empty.textContent = 'No pinned messages in this channel.';
        listEl.appendChild(empty);
        return;
    }
    const canManage = Boolean((appState.user && appState.user.isGlobalAdmin) || (appState.activeServer && appState.activeServer.canManage));
    pins.forEach(p => {
        const item = document.createElement('div');
        item.className = 'pinned-item';
        const hdr = document.createElement('div');
        hdr.className = 'pinned-item-header';
        hdr.innerHTML = `<strong>${escapeHtml(p.username)}</strong><span>${p.pinnedBy ? `Pinned by ${escapeHtml(p.pinnedBy)}` : ''}</span>`;
        item.appendChild(hdr);

        const body = document.createElement('div');
        body.textContent = summarizeSnippet(p.message);
        item.appendChild(body);

        const acts = document.createElement('div');
        acts.className = 'pinned-item-actions';
        const jumpBtn = document.createElement('button');
        jumpBtn.type = 'button';
        jumpBtn.className = 'mini-btn';
        jumpBtn.textContent = 'Jump';
        jumpBtn.addEventListener('click', () => {
            document.getElementById('pinned-messages-popover').style.display = 'none';
            scrollToMessage(p.id);
        });
        acts.appendChild(jumpBtn);

        if (canManage) {
            const unpinBtn = document.createElement('button');
            unpinBtn.type = 'button';
            unpinBtn.className = 'mini-btn';
            unpinBtn.textContent = 'Unpin';
            unpinBtn.addEventListener('click', () => {
                if (socket && socket.readyState === WebSocket.OPEN) {
                    socket.send(JSON.stringify({ type: 'pin-message', messageId: p.id, pinned: false }));
                }
            });
            acts.appendChild(unpinBtn);
        }
        item.appendChild(acts);
        listEl.appendChild(item);
    });
}

function renderTypingIndicator() {
    const el = document.getElementById('typing-indicator');
    if (!el) return;
    const chMap = (appState.typingUsers && appState.activeChannelId) ? (appState.typingUsers[appState.activeChannelId] || {}) : {};
    const names = Object.keys(chMap);
    if (names.length === 0) {
        el.style.display = 'none';
        el.textContent = '';
        return;
    }
    if (names.length === 1) {
        el.textContent = `${names[0]} is typing...`;
    } else if (names.length === 2) {
        el.textContent = `${names[0]} and ${names[1]} are typing...`;
    } else {
        el.textContent = `${names.slice(0, 2).join(', ')} and ${names.length - 2} more are typing...`;
    }
    el.style.display = 'block';
}

function sendMarkReadIfVisible() {
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    if (!appState.activeChannelId || !appState.messages || appState.messages.length === 0) return;
    if (typeof document !== 'undefined' && document.hidden) return;
    const lastMsg = appState.messages[appState.messages.length - 1];
    if (!lastMsg || !lastMsg.id) return;
    socket.send(JSON.stringify({
        type: 'mark-read',
        channelId: appState.activeChannelId,
        lastReadMessageId: lastMsg.id
    }));
}

function renderChannelReadReceipts() {
    document.querySelectorAll('.chat-read-receipts').forEach(el => {
        el.innerHTML = '';
    });
    if (!appState.activeChannelId) return;
    const map = appState.readReceipts[appState.activeChannelId] || {};
    const selfId = appState.user ? appState.user.id : -1;

    const byMsg = {};
    Object.values(map).forEach(r => {
        if (!r || r.userId === selfId) return;
        if (!byMsg[r.lastReadMessageId]) byMsg[r.lastReadMessageId] = [];
        byMsg[r.lastReadMessageId].push(r);
    });

    Object.entries(byMsg).forEach(([msgId, list]) => {
        const msgEl = document.getElementById(`msg-${msgId}`);
        if (!msgEl) return;
        const container = msgEl.querySelector('.chat-read-receipts');
        if (!container) return;
        list.forEach(r => {
            const chip = document.createElement('span');
            chip.className = 'read-receipt-chip';
            const seenTime = r.readAt
                ? new Date(r.readAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
                : '';
            chip.title = seenTime ? `Seen by ${r.username} at ${seenTime}` : `Seen by ${r.username}`;
            chip.appendChild(createAvatarElement(r.username, r.avatarUrl, 'xs'));
            container.appendChild(chip);
        });
    });
}

function createMessageElement(msg) {
    const msgDiv = document.createElement('div');
    msgDiv.className = 'chat-message';
    if (msg.id) {
        msgDiv.id = `msg-${msg.id}`;
        msgDiv.dataset.messageId = String(msg.id);
    }

    const avatarEl = createAvatarElement(msg.username, msg.avatarUrl, '', () => openViewProfile(msg.username));
    msgDiv.appendChild(avatarEl);

    const mainCol = document.createElement('div');
    mainCol.className = 'chat-msg-main';

    if (msg.replyTo) {
        const quote = document.createElement('div');
        if (msg.replyTo.deleted) {
            quote.className = 'chat-msg-reply-quote deleted';
            quote.textContent = 'Original message was deleted';
        } else {
            quote.className = 'chat-msg-reply-quote';
            const who = document.createElement('strong');
            who.textContent = `@${msg.replyTo.username}`;
            const snippet = document.createElement('span');
            snippet.className = 'reply-quote-text';
            snippet.textContent = summarizeSnippet(msg.replyTo.content);
            quote.appendChild(who);
            quote.appendChild(snippet);
            quote.addEventListener('click', () => scrollToMessage(msg.replyTo.id));
        }
        mainCol.appendChild(quote);
    }

    const timeStr = msg.timestamp
        ? new Date(msg.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
        : '';

    const header = document.createElement('div');
    header.className = 'chat-msg-header';
    const author = document.createElement('strong');
    author.className = 'chat-msg-author';
    author.textContent = msg.username;
    author.addEventListener('click', () => openViewProfile(msg.username));
    header.appendChild(author);

    if (timeStr) {
        const ts = document.createElement('span');
        ts.className = 'chat-msg-time';
        ts.textContent = timeStr;
        header.appendChild(ts);
    }

    if (msg.isPinned) {
        const pinBadge = document.createElement('span');
        pinBadge.className = 'chat-msg-pin-badge';
        pinBadge.textContent = 'Pinned';
        header.appendChild(pinBadge);
    }

    let originalBox = null;
    if (msg.editedAt) {
        const editedTag = document.createElement('span');
        editedTag.className = 'chat-msg-edited-tag';
        editedTag.textContent = '(edited)';
        header.appendChild(editedTag);

        if (msg.originalContent) {
            const seeOrigBtn = document.createElement('button');
            seeOrigBtn.type = 'button';
            seeOrigBtn.className = 'see-original-btn';
            seeOrigBtn.textContent = 'See Original';
            seeOrigBtn.addEventListener('click', () => {
                if (!originalBox) return;
                const showing = originalBox.style.display !== 'none';
                originalBox.style.display = showing ? 'none' : 'block';
                seeOrigBtn.textContent = showing ? 'See Original' : 'Hide Original';
            });
            header.appendChild(seeOrigBtn);
        }
    }
    mainCol.appendChild(header);

    const text = msg.message || '';
    const currentUsername = appState.user ? appState.user.username : '';

    if (appState.editingMessageId === msg.id) {
        const editBox = document.createElement('div');
        editBox.className = 'chat-msg-edit-box';
        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'chat-msg-edit-input';
        input.value = text;

        const saveEdit = () => {
            const nextVal = input.value.trim();
            if (!nextVal || !socket || socket.readyState !== WebSocket.OPEN) return;
            appState.editingMessageId = null;
            socket.send(JSON.stringify({ type: 'edit-message', messageId: msg.id, message: nextVal }));
        };
        const cancelEdit = () => {
            appState.editingMessageId = null;
            replaceMessageElement(msg);
        };

        input.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') saveEdit();
            if (e.key === 'Escape') cancelEdit();
        });

        const saveBtn = document.createElement('button');
        saveBtn.type = 'button';
        saveBtn.textContent = 'Save';
        saveBtn.addEventListener('click', saveEdit);

        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'btn-secondary';
        cancelBtn.textContent = 'Cancel';
        cancelBtn.addEventListener('click', cancelEdit);

        editBox.appendChild(input);
        editBox.appendChild(saveBtn);
        editBox.appendChild(cancelBtn);
        mainCol.appendChild(editBox);
        setTimeout(() => input.focus(), 0);
    } else if (window.EpigaeaImages) {
        window.EpigaeaImages.renderMessageContent(text, mainCol, getApiBase(), currentUsername);
    } else {
        const body = document.createElement('div');
        body.className = 'chat-msg-body';
        body.textContent = text;
        mainCol.appendChild(body);
    }

    if (msg.editedAt && msg.originalContent) {
        originalBox = document.createElement('div');
        originalBox.className = 'chat-msg-original';
        originalBox.style.display = 'none';
        const lbl = document.createElement('div');
        lbl.className = 'chat-msg-original-label';
        lbl.textContent = 'Original message:';
        const contentDiv = document.createElement('div');
        contentDiv.textContent = msg.originalContent;
        originalBox.appendChild(lbl);
        originalBox.appendChild(contentDiv);
        mainCol.appendChild(originalBox);
    }

    const reactionsDiv = document.createElement('div');
    reactionsDiv.className = 'chat-msg-reactions';
    renderReactionsInto(reactionsDiv, msg);
    mainCol.appendChild(reactionsDiv);

    const receiptsDiv = document.createElement('div');
    receiptsDiv.className = 'chat-read-receipts';
    mainCol.appendChild(receiptsDiv);

    msgDiv.appendChild(mainCol);

    // Hover action toolbar
    const isAuthor = appState.user && msg.userId === appState.user.id;
    const canManage = Boolean((appState.user && appState.user.isGlobalAdmin) || (appState.activeServer && appState.activeServer.canManage));

    const actions = document.createElement('div');
    actions.className = 'chat-msg-actions';

    const replyBtn = document.createElement('button');
    replyBtn.type = 'button';
    replyBtn.className = 'msg-action-btn';
    replyBtn.textContent = 'Reply';
    replyBtn.addEventListener('click', () => setReplyTarget(msg));
    actions.appendChild(replyBtn);

    const reactBtn = document.createElement('button');
    reactBtn.type = 'button';
    reactBtn.className = 'msg-action-btn';
    reactBtn.textContent = 'React';
    reactBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        document.querySelectorAll('.emoji-picker-popover').forEach(p => p.remove());
        const picker = document.createElement('div');
        picker.className = 'emoji-picker-popover';
        QUICK_EMOJIS.forEach(em => {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'emoji-choice-btn';
            b.textContent = em;
            b.addEventListener('click', () => {
                picker.remove();
                if (socket && socket.readyState === WebSocket.OPEN) {
                    socket.send(JSON.stringify({ type: 'toggle-reaction', messageId: msg.id, emoji: em }));
                }
            });
            picker.appendChild(b);
        });
        msgDiv.appendChild(picker);
    });
    actions.appendChild(reactBtn);

    if (isAuthor) {
        const editBtn = document.createElement('button');
        editBtn.type = 'button';
        editBtn.className = 'msg-action-btn';
        editBtn.textContent = 'Edit';
        editBtn.addEventListener('click', () => {
            appState.editingMessageId = msg.id;
            replaceMessageElement(msg);
        });
        actions.appendChild(editBtn);
    }

    if (canManage) {
        const pinBtn = document.createElement('button');
        pinBtn.type = 'button';
        pinBtn.className = 'msg-action-btn';
        pinBtn.textContent = msg.isPinned ? 'Unpin' : 'Pin';
        pinBtn.addEventListener('click', () => {
            if (socket && socket.readyState === WebSocket.OPEN) {
                socket.send(JSON.stringify({ type: 'pin-message', messageId: msg.id, pinned: !msg.isPinned }));
            }
        });
        actions.appendChild(pinBtn);
    }

    if (isAuthor || canManage) {
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'msg-action-btn danger';
        delBtn.textContent = 'Delete';
        delBtn.addEventListener('click', () => {
            if (confirm('Delete this message?')) {
                if (socket && socket.readyState === WebSocket.OPEN) {
                    socket.send(JSON.stringify({ type: 'delete-message', messageId: msg.id }));
                }
            }
        });
        actions.appendChild(delBtn);
    }

    msgDiv.appendChild(actions);
    return msgDiv;
}

function renderReactionsInto(container, msg) {
    container.innerHTML = '';
    const reactions = msg.reactions || [];
    const currentUsername = appState.user ? appState.user.username.toLowerCase() : '';
    reactions.forEach(r => {
        const pill = document.createElement('button');
        pill.type = 'button';
        const reacted = Array.isArray(r.users) && r.users.some(u => u.toLowerCase() === currentUsername);
        pill.className = 'reaction-pill' + (reacted ? ' active' : '');
        pill.title = Array.isArray(r.users) ? r.users.join(', ') : '';
        pill.textContent = `${r.emoji} ${r.count}`;
        pill.addEventListener('click', () => {
            if (socket && socket.readyState === WebSocket.OPEN) {
                socket.send(JSON.stringify({ type: 'toggle-reaction', messageId: msg.id, emoji: r.emoji }));
            }
        });
        container.appendChild(pill);
    });
}

function replaceMessageElement(msg) {
    const existing = document.getElementById(`msg-${msg.id}`);
    if (!existing) return;
    const next = createMessageElement(msg);
    existing.replaceWith(next);
    renderChannelReadReceipts();
}

function appendChatMessage(msg) {
    const chatHistory = document.getElementById('chat-history');
    if (msg && msg.id) {
        appState.messages.push(msg);
        appState.messagesById[msg.id] = msg;
    }
    const msgDiv = createMessageElement(msg);
    chatHistory.appendChild(msgDiv);
    chatHistory.scrollTop = chatHistory.scrollHeight;
    renderChannelReadReceipts();
}

function renderChatHistory(messages) {
    const chatHistory = document.getElementById('chat-history');
    chatHistory.innerHTML = '';
    appState.messages = [];
    appState.messagesById = {};
    (messages || []).forEach(m => {
        appState.messages.push(m);
        if (m.id) appState.messagesById[m.id] = m;
        chatHistory.appendChild(createMessageElement(m));
    });
    chatHistory.scrollTop = chatHistory.scrollHeight;
    renderChannelReadReceipts();
    sendMarkReadIfVisible();
}

// --- WebSocket & UI Event Wiring ---

let typingStopTimer = null;
let lastTypingSentAt = 0;

function sendTypingState(isTyping) {
    if (!socket || socket.readyState !== WebSocket.OPEN || !appState.activeChannelId) return;
    socket.send(JSON.stringify({
        type: 'typing',
        channelId: appState.activeChannelId,
        isTyping: Boolean(isTyping)
    }));
}

async function sendChatMessage() {
    const chatInput = document.getElementById('chat-input');
    const text = chatInput.value.trim();
    const staged = window.EpigaeaImages ? window.EpigaeaImages.getStagedImage() : null;
    if ((!text && !staged) || !socket || socket.readyState !== WebSocket.OPEN) return;
    if (!appState.activeChannelId) {
        showToast('Select a text channel first', true);
        return;
    }

    const replyToId = appState.replyTarget ? appState.replyTarget.id : null;
    const replyMention = appState.replyTarget ? Boolean(appState.replyTarget.mention) : false;

    if (staged) {
        try {
            const messageContent = await window.EpigaeaImages.uploadStagedImage(getApiBase(), appState.token);
            socket.send(JSON.stringify({
                type: 'chat',
                channelId: appState.activeChannelId,
                message: messageContent,
                replyToId,
                replyMention
            }));
            window.EpigaeaImages.clearStagedImage();
        } catch (err) {
            showToast(err.message || 'Image upload failed', true);
            return;
        }
    }
    if (text) {
        socket.send(JSON.stringify({
            type: 'chat',
            channelId: appState.activeChannelId,
            message: text,
            replyToId,
            replyMention
        }));
        chatInput.value = '';
    }
    clearReplyTarget();
    clearTimeout(typingStopTimer);
    sendTypingState(false);
}

function establishWebSocket(token) {
    socket = new WebSocket(getWsUrl());

    socket.onopen = () => {
        socket.send(JSON.stringify({ type: 'join', token }));
    };

    socket.onmessage = async function (event) {
        try {
            const data = JSON.parse(event.data);

            if (data.type === 'init') {
                appState.user = data.user;
                appState.servers = data.servers || [];
                appState.activeServer = data.activeServer || data.server || null;
                appState.channels = data.channels || [];
                appState.activeChannelId = data.activeChannelId || null;
                appState.members = data.members || [];
                appState.onlineUsers = data.onlineUsers || [];
                appState.voiceChannels = data.voiceChannels || {};
                appState.unreadCounts = data.unreadCounts || {};
                appState.pinnedMessages = data.pinnedMessages || [];
                if (appState.activeChannelId) {
                    appState.readReceipts[appState.activeChannelId] = {};
                    (data.readReceipts || []).forEach(r => {
                        appState.readReceipts[appState.activeChannelId][r.userId] = r;
                    });
                }
                renderServerRail();
                renderSidebar();
                renderPinnedMessages();
                renderChatHistory(data.messages || []);
            } else if (data.type === 'server-state') {
                if (data.servers) {
                    appState.servers = data.servers;
                }
                appState.activeServer = data.server;
                appState.channels = data.channels || [];
                appState.activeChannelId = data.activeChannelId || null;
                appState.members = data.members || [];
                appState.onlineUsers = data.onlineUsers || [];
                appState.voiceChannels = data.voiceChannels || {};
                appState.unreadCounts = data.unreadCounts || {};
                appState.pinnedMessages = data.pinnedMessages || [];
                clearReplyTarget();
                appState.editingMessageId = null;
                if (appState.activeChannelId) {
                    appState.readReceipts[appState.activeChannelId] = {};
                    (data.readReceipts || []).forEach(r => {
                        appState.readReceipts[appState.activeChannelId][r.userId] = r;
                    });
                }
                renderServerRail();
                renderSidebar();
                renderPinnedMessages();
                renderChatHistory(data.messages || []);
            } else if (data.type === 'server-updated') {
                if (appState.activeServer && data.server && appState.activeServer.id === data.server.id) {
                    appState.activeServer = data.server;
                    appState.channels = data.channels || [];
                    appState.members = data.members || [];
                    appState.onlineUsers = data.onlineUsers || [];
                    appState.voiceChannels = data.voiceChannels || {};
                    const idx = appState.servers.findIndex(s => s.id === data.server.id);
                    if (idx !== -1) appState.servers[idx] = data.server;
                    renderServerRail();
                    renderSidebar();
                }
            } else if (data.type === 'channel-history') {
                if (appState.activeServer && data.serverId === appState.activeServer.id) {
                    appState.activeChannelId = data.channelId;
                    if (appState.unreadCounts) appState.unreadCounts[String(data.channelId)] = 0;
                    appState.pinnedMessages = data.pinnedMessages || [];
                    appState.readReceipts[data.channelId] = {};
                    (data.readReceipts || []).forEach(r => {
                        appState.readReceipts[data.channelId][r.userId] = r;
                    });
                    renderSidebar();
                    renderPinnedMessages();
                    renderTypingIndicator();
                    renderChatHistory(data.messages || []);
                }
            } else if (data.type === 'chat') {
                if (appState.activeChannelId === data.channelId) {
                    appendChatMessage(data);
                    sendMarkReadIfVisible();
                } else if (!appState.user || data.userId !== appState.user.id) {
                    const key = String(data.channelId);
                    appState.unreadCounts[key] = (appState.unreadCounts[key] || 0) + 1;
                    renderSidebar();
                }
                if (window.EpigaeaNotify) {
                    const ch = appState.channels.find(c => c.id === data.channelId);
                    window.EpigaeaNotify.notifyIncomingMessage({
                        username: data.username,
                        message: data.message,
                        channelName: ch ? ch.name : 'general',
                        currentUsername: appState.user ? appState.user.username : '',
                        replyToUsername: data.replyTo ? data.replyTo.username : null,
                        replyMention: Boolean(data.replyMention)
                    });
                }
            } else if (data.type === 'message-edited') {
                if (appState.activeChannelId === data.channelId && data.message) {
                    const idx = appState.messages.findIndex(m => m.id === data.message.id);
                    if (idx !== -1) appState.messages[idx] = data.message;
                    appState.messagesById[data.message.id] = data.message;
                    replaceMessageElement(data.message);
                    const pIdx = appState.pinnedMessages.findIndex(p => p.id === data.message.id);
                    if (pIdx !== -1) {
                        appState.pinnedMessages[pIdx] = data.message;
                        renderPinnedMessages();
                    }
                }
            } else if (data.type === 'message-deleted') {
                if (appState.activeChannelId === data.channelId) {
                    appState.messages = appState.messages.filter(m => m.id !== data.messageId);
                    delete appState.messagesById[data.messageId];
                    document.getElementById(`msg-${data.messageId}`)?.remove();
                    appState.messages.forEach(m => {
                        if (m.replyTo && m.replyTo.id === data.messageId) {
                            m.replyTo = { deleted: true };
                            replaceMessageElement(m);
                        }
                    });
                    const prevLen = appState.pinnedMessages.length;
                    appState.pinnedMessages = appState.pinnedMessages.filter(p => p.id !== data.messageId);
                    if (appState.pinnedMessages.length !== prevLen) {
                        renderPinnedMessages();
                    }
                    renderChannelReadReceipts();
                }
            } else if (data.type === 'read-receipt') {
                if (!appState.readReceipts[data.channelId]) appState.readReceipts[data.channelId] = {};
                appState.readReceipts[data.channelId][data.userId] = data;
                if (appState.activeChannelId === data.channelId) {
                    renderChannelReadReceipts();
                }
            } else if (data.type === 'typing') {
                if (!appState.typingUsers[data.channelId]) appState.typingUsers[data.channelId] = {};
                const chMap = appState.typingUsers[data.channelId];
                if (chMap[data.username]) {
                    clearTimeout(chMap[data.username]);
                    delete chMap[data.username];
                }
                if (data.isTyping) {
                    chMap[data.username] = setTimeout(() => {
                        delete chMap[data.username];
                        if (appState.activeChannelId === data.channelId) renderTypingIndicator();
                    }, 4000);
                }
                if (appState.activeChannelId === data.channelId) {
                    renderTypingIndicator();
                }
            } else if (data.type === 'reaction-updated') {
                if (appState.activeChannelId === data.channelId) {
                    const msg = appState.messagesById[data.messageId];
                    if (msg) {
                        msg.reactions = data.reactions || [];
                        const msgEl = document.getElementById(`msg-${data.messageId}`);
                        const rxContainer = msgEl ? msgEl.querySelector('.chat-msg-reactions') : null;
                        if (rxContainer) renderReactionsInto(rxContainer, msg);
                    }
                }
            } else if (data.type === 'message-pinned') {
                if (appState.activeChannelId === data.channelId && data.message) {
                    const msg = appState.messagesById[data.messageId];
                    if (msg) {
                        msg.isPinned = data.isPinned;
                        msg.pinnedBy = data.pinnedBy || null;
                        msg.pinnedAt = data.pinnedAt || null;
                        replaceMessageElement(msg);
                    }
                    if (data.isPinned) {
                        if (!appState.pinnedMessages.some(p => p.id === data.messageId)) {
                            appState.pinnedMessages.unshift(data.message);
                        }
                    } else {
                        appState.pinnedMessages = appState.pinnedMessages.filter(p => p.id !== data.messageId);
                    }
                    renderPinnedMessages();
                }
            } else if (data.type === 'profile-updated') {
                if (appState.user && appState.user.id === data.userId) {
                    appState.user.avatarUrl = data.avatarUrl || null;
                    appState.user.bio = data.bio || '';
                    updateChannelHeader();
                }
                (appState.members || []).forEach(m => {
                    if (m.userId === data.userId) {
                        m.avatarUrl = data.avatarUrl || null;
                        m.bio = data.bio || '';
                    }
                });
                appState.messages.forEach(m => {
                    if (m.userId === data.userId) {
                        m.avatarUrl = data.avatarUrl || null;
                        replaceMessageElement(m);
                    }
                });
                Object.values(appState.readReceipts).forEach(chMap => {
                    if (chMap[data.userId]) {
                        chMap[data.userId].avatarUrl = data.avatarUrl || null;
                    }
                });
                renderMembers();
                renderChannelReadReceipts();
            } else if (data.type === 'vc-invite') {
                if (window.EpigaeaNotify) {
                    window.EpigaeaNotify.showVcInvite(data);
                }
            } else if (data.type === 'vc-invite-declined') {
                showToast(`${data.from} declined your voice invite`);
            } else if (data.type === 'users') {
                if (appState.activeServer && data.serverId === appState.activeServer.id) {
                    appState.onlineUsers = data.list || [];
                    if (data.members) appState.members = data.members;
                    renderMembers();
                }
            } else if (data.type === 'voice-users') {
                if (appState.activeServer && data.serverId === appState.activeServer.id) {
                    appState.voiceChannels = data.channels || {};
                    renderSidebar();
                }
            } else if (data.type === 'invite-updated') {
                if (appState.activeServer && data.serverId === appState.activeServer.id) {
                    appState.activeServer.inviteCode = data.inviteCode;
                    renderSidebar();
                    showToast(`New invite code: ${data.inviteCode}`);
                }
            } else if (data.type === 'voice-kicked') {
                if (appState.activeVoiceChannelId === data.channelId) {
                    leaveVoiceChannel();
                    showToast('Voice channel was deleted by an admin', true);
                }
            } else if (data.type === 'error') {
                showToast(data.message || 'Action failed', true);
            } else if (data.type === 'user-joined-voice') {
                createPeerConnection(data.username, true);
            } else if (data.type === 'user-left-voice') {
                cleanupPeer(data.username);
            } else if (data.type === 'webrtc-offer') {
                let peer = peerConnections[data.sender];
                if (!peer) peer = createPeerConnection(data.sender, false);

                if (makingOffer[data.sender] || peer.signalingState !== 'stable') {
                    await peer.setLocalDescription({ type: 'rollback' });
                }
                await peer.setRemoteDescription(new RTCSessionDescription(data.offer));
                await flushIceCandidates(data.sender, peer);

                const answer = await peer.createAnswer();
                await peer.setLocalDescription(answer);
                socket.send(JSON.stringify({ type: 'webrtc-answer', target: data.sender, answer: peer.localDescription }));
            } else if (data.type === 'webrtc-answer') {
                const peer = peerConnections[data.sender];
                if (peer) {
                    await peer.setRemoteDescription(new RTCSessionDescription(data.answer));
                    await flushIceCandidates(data.sender, peer);
                }
            } else if (data.type === 'webrtc-ice') {
                const peer = peerConnections[data.sender];
                if (peer && peer.remoteDescription) {
                    await peer.addIceCandidate(new RTCIceCandidate(data.candidate));
                } else {
                    if (!pendingIceCandidates[data.sender]) pendingIceCandidates[data.sender] = [];
                    pendingIceCandidates[data.sender].push(data.candidate);
                }
            }
        } catch (e) {
            console.error('Error processing message:', e);
        }
    };
}

// Wire static DOM controls once
document.getElementById('chat-input').addEventListener('keypress', function (e) {
    if (e.key === 'Enter') {
        sendChatMessage();
    }
});

document.getElementById('chat-input').addEventListener('input', function () {
    const val = this.value.trim();
    if (!val) {
        clearTimeout(typingStopTimer);
        sendTypingState(false);
        return;
    }
    const now = Date.now();
    if (now - lastTypingSentAt > 1800) {
        lastTypingSentAt = now;
        sendTypingState(true);
    }
    clearTimeout(typingStopTimer);
    typingStopTimer = setTimeout(() => {
        sendTypingState(false);
    }, 2500);
});

window.addEventListener('focus', () => {
    sendMarkReadIfVisible();
});

document.addEventListener('click', (e) => {
    if (!e.target.closest('.emoji-picker-popover') && !e.target.closest('.msg-action-btn')) {
        document.querySelectorAll('.emoji-picker-popover').forEach(p => p.remove());
    }
});

document.getElementById('reply-mention-toggle')?.addEventListener('click', () => {
    if (!appState.replyTarget) return;
    appState.replyTarget.mention = !appState.replyTarget.mention;
    renderReplyPreviewBar();
});

document.getElementById('cancel-reply-btn')?.addEventListener('click', clearReplyTarget);

document.getElementById('pinned-msgs-btn')?.addEventListener('click', () => {
    const pop = document.getElementById('pinned-messages-popover');
    if (!pop) return;
    const isHidden = pop.style.display === 'none' || !pop.style.display;
    if (isHidden) renderPinnedMessages();
    pop.style.display = isHidden ? 'flex' : 'none';
});

document.getElementById('close-pinned-popover-btn')?.addEventListener('click', () => {
    const pop = document.getElementById('pinned-messages-popover');
    if (pop) pop.style.display = 'none';
});

document.getElementById('open-profile-btn')?.addEventListener('click', openEditProfileModal);

document.getElementById('profile-bio-input')?.addEventListener('input', function () {
    const countEl = document.getElementById('profile-bio-count');
    if (countEl) countEl.textContent = `${this.value.length}/300`;
});

document.getElementById('upload-avatar-btn')?.addEventListener('click', () => {
    document.getElementById('profile-avatar-input')?.click();
});

document.getElementById('remove-avatar-btn')?.addEventListener('click', () => {
    appState.pendingProfileAvatarUrl = null;
    renderEditProfilePreview();
});

document.getElementById('profile-avatar-input')?.addEventListener('change', async function () {
    const file = this.files && this.files[0];
    this.value = '';
    if (!file) return;
    try {
        const dataUrl = await new Promise((resolve, reject) => {
            const objUrl = URL.createObjectURL(file);
            const img = new Image();
            img.onload = () => {
                try {
                    const size = 256;
                    const canvas = document.createElement('canvas');
                    canvas.width = size;
                    canvas.height = size;
                    const ctx = canvas.getContext('2d');
                    const minDim = Math.min(img.width, img.height);
                    const sx = (img.width - minDim) / 2;
                    const sy = (img.height - minDim) / 2;
                    ctx.drawImage(img, sx, sy, minDim, minDim, 0, 0, size, size);
                    const webp = canvas.toDataURL('image/webp', 0.85);
                    resolve(webp.startsWith('data:image/webp') ? webp : canvas.toDataURL('image/jpeg', 0.85));
                } catch (err) {
                    reject(err);
                } finally {
                    URL.revokeObjectURL(objUrl);
                }
            };
            img.onerror = () => {
                URL.revokeObjectURL(objUrl);
                reject(new Error('Could not decode avatar image'));
            };
            img.src = objUrl;
        });

        const base = (getApiBase() || '').replace(/\/+$/, '');
        const resp = await fetch(`${base}/api/upload`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${appState.token || ''}`
            },
            body: JSON.stringify({ dataUrl })
        });
        const uploaded = await resp.json().catch(() => ({}));
        if (resp.ok && uploaded.success && uploaded.url) {
            appState.pendingProfileAvatarUrl = uploaded.url;
        } else {
            appState.pendingProfileAvatarUrl = dataUrl;
        }
        renderEditProfilePreview();
    } catch (err) {
        showToast(err.message || 'Failed to load avatar', true);
    }
});

document.getElementById('edit-profile-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    const bio = document.getElementById('profile-bio-input')?.value || '';
    socket.send(JSON.stringify({
        type: 'update-profile',
        avatarUrl: appState.pendingProfileAvatarUrl,
        bio
    }));
    closeModals();
    showToast('Profile updated');
});

document.getElementById('send-btn').addEventListener('click', sendChatMessage);

document.getElementById('open-create-server-btn').addEventListener('click', () => {
    document.getElementById('new-server-name').value = '';
    document.getElementById('create-server-modal').style.display = 'flex';
});

document.getElementById('open-join-server-btn').addEventListener('click', () => {
    document.getElementById('join-invite-code').value = '';
    document.getElementById('join-server-modal').style.display = 'flex';
});

document.getElementById('add-text-channel-btn').addEventListener('click', () => {
    document.getElementById('new-channel-type').value = 'TEXT';
    document.getElementById('create-channel-modal-title').textContent = 'Create Text Channel';
    document.getElementById('new-channel-name').value = '';
    document.getElementById('create-channel-modal').style.display = 'flex';
});

document.getElementById('add-voice-channel-btn').addEventListener('click', () => {
    document.getElementById('new-channel-type').value = 'VOICE';
    document.getElementById('create-channel-modal-title').textContent = 'Create Voice Channel';
    document.getElementById('new-channel-name').value = '';
    document.getElementById('create-channel-modal').style.display = 'flex';
});

document.getElementById('create-server-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const name = document.getElementById('new-server-name').value.trim();
    if (!name || !socket) return;
    socket.send(JSON.stringify({ type: 'create-server', name }));
    closeModals();
});

document.getElementById('join-server-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const inviteCode = document.getElementById('join-invite-code').value.trim();
    if (!inviteCode || !socket) return;
    socket.send(JSON.stringify({ type: 'join-server', inviteCode }));
    closeModals();
});

document.getElementById('create-channel-form').addEventListener('submit', (e) => {
    e.preventDefault();
    if (!appState.activeServer || !socket) return;
    const name = document.getElementById('new-channel-name').value.trim();
    const channelType = document.getElementById('new-channel-type').value;
    if (!name) return;
    socket.send(JSON.stringify({
        type: 'create-channel',
        serverId: appState.activeServer.id,
        name,
        channelType
    }));
    closeModals();
});

document.getElementById('copy-invite-btn').addEventListener('click', () => {
    const code = document.getElementById('invite-code-text').textContent;
    if (navigator.clipboard && code) {
        navigator.clipboard.writeText(code).then(() => showToast(`Copied code: ${code}`));
    } else if (code) {
        showToast(`Room code: ${code}`);
    }
});

document.getElementById('regen-invite-btn').addEventListener('click', () => {
    if (!appState.activeServer || !socket) return;
    socket.send(JSON.stringify({ type: 'regenerate-invite', serverId: appState.activeServer.id }));
});

document.getElementById('toggle-video-view').addEventListener('click', () => {
    const videoGrid = document.getElementById('video-grid');
    videoGrid.style.display = videoGrid.style.display === 'none' ? 'grid' : 'none';
});

EpigaeaVoice.initSettingsUi(() => peerConnections);
if (window.EpigaeaImages) {
    window.EpigaeaImages.init({ notify: showToast });
}
if (window.EpigaeaNotify) {
    window.EpigaeaNotify.init({
        onJoinVc: (invite) => {
            if (invite && invite.channelId) {
                joinVoiceChannel(invite.channelId);
            }
        },
        onDeclineVc: (invite) => {
            if (invite && socket && socket.readyState === WebSocket.OPEN) {
                socket.send(JSON.stringify({
                    type: 'vc-invite-decline',
                    to: invite.from,
                    channelId: invite.channelId
                }));
            }
        }
    });
}

// @mention autocomplete for #chat-input
(function initMentionAutocomplete() {
    const input = document.getElementById('chat-input');
    const popup = document.getElementById('mention-autocomplete');
    if (!input || !popup) return;

    function hidePopup() {
        popup.style.display = 'none';
        popup.innerHTML = '';
    }

    function insertMention(username) {
        const val = input.value;
        const pos = input.selectionStart || val.length;
        const before = val.slice(0, pos);
        const after = val.slice(pos);
        const updatedBefore = before.replace(/@([a-zA-Z0-9_.-]*)$/, `@${username} `);
        input.value = updatedBefore + after;
        input.focus();
        hidePopup();
    }

    input.addEventListener('input', () => {
        const val = input.value;
        const pos = input.selectionStart || val.length;
        const before = val.slice(0, pos);
        const match = before.match(/(?:^|\s)@([a-zA-Z0-9_.-]*)$/);
        if (!match) {
            hidePopup();
            return;
        }
        const query = match[1].toLowerCase();
        const names = (appState.members && appState.members.length > 0
            ? appState.members.map(m => m.username)
            : (appState.onlineUsers || []));
        const candidates = [...new Set([...names, 'everyone', 'here'])]
            .filter(u => u.toLowerCase().startsWith(query))
            .slice(0, 6);

        if (candidates.length === 0) {
            hidePopup();
            return;
        }

        popup.innerHTML = '';
        candidates.forEach((name, idx) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = idx === 0 ? 'mention-option active' : 'mention-option';
            btn.textContent = `@${name}`;
            btn.addEventListener('mousedown', (e) => {
                e.preventDefault();
                insertMention(name);
            });
            popup.appendChild(btn);
        });
        popup.style.display = 'flex';
    });

    input.addEventListener('keydown', (e) => {
        if (popup.style.display === 'none') return;
        if (e.key === 'Tab') {
            const first = popup.querySelector('.mention-option');
            if (first) {
                e.preventDefault();
                insertMention(first.textContent.slice(1));
            }
        } else if (e.key === 'Escape') {
            hidePopup();
        }
    });

    input.addEventListener('blur', () => {
        setTimeout(hidePopup, 150);
    });
})();

// Appearance & Theme Settings
(function initThemeSettings() {
    const STORAGE_KEY = 'epigaea_theme_settings';
    const DEFAULT_THEME = {
        surface: 'light',
        colors: ['#ffffff', '#007bff', '#4490f8'],
        angle: 135,
        preset: 'epigaea'
    };

    const THEME_PRESETS = {
        epigaea: { surface: 'light', colors: ['#ffffff', '#007bff', '#4490f8'], angle: 135 },
        sunset: { surface: 'light', colors: ['#ff9a9e', '#fecfef', '#f6d365'], angle: 135 },
        mint: { surface: 'light', colors: ['#e0f7fa', '#26c6da', '#00897b'], angle: 135 },
        midnight: { surface: 'dark', colors: ['#0f172a', '#1e3a8a', '#312e81'], angle: 135 },
        aurora: { surface: 'dark', colors: ['#0f2027', '#203a43', '#2c5364'], angle: 135 }
    };

    function loadTheme() {
        try {
            const raw = localStorage.getItem(STORAGE_KEY);
            if (!raw) return { ...DEFAULT_THEME, colors: [...DEFAULT_THEME.colors] };
            const parsed = JSON.parse(raw);
            return {
                surface: parsed.surface === 'dark' ? 'dark' : 'light',
                colors: Array.isArray(parsed.colors) && parsed.colors.length === 3
                    ? parsed.colors
                    : [...DEFAULT_THEME.colors],
                angle: Number.isFinite(Number(parsed.angle)) ? Number(parsed.angle) : 135,
                preset: parsed.preset || null
            };
        } catch {
            return { ...DEFAULT_THEME, colors: [...DEFAULT_THEME.colors] };
        }
    }

    let currentTheme = loadTheme();

    function applyTheme(theme) {
        const root = document.documentElement;
        root.style.setProperty('--bg-grad-angle', `${theme.angle}deg`);
        root.style.setProperty('--bg-grad-1', theme.colors[0]);
        root.style.setProperty('--bg-grad-2', theme.colors[1]);
        root.style.setProperty('--bg-grad-3', theme.colors[2]);
        document.body.classList.toggle('theme-dark', theme.surface === 'dark');

        const c1 = document.getElementById('theme-color-1');
        const c2 = document.getElementById('theme-color-2');
        const c3 = document.getElementById('theme-color-3');
        const angleInput = document.getElementById('theme-grad-angle');
        const angleVal = document.getElementById('theme-grad-angle-val');
        if (c1) c1.value = theme.colors[0];
        if (c2) c2.value = theme.colors[1];
        if (c3) c3.value = theme.colors[2];
        if (angleInput) angleInput.value = theme.angle;
        if (angleVal) angleVal.textContent = `${theme.angle}°`;

        document.querySelectorAll('.theme-mode-btn').forEach((btn) => {
            btn.classList.toggle('active', btn.dataset.surface === theme.surface);
        });
        document.querySelectorAll('.theme-preset-btn').forEach((btn) => {
            btn.classList.toggle('active', btn.dataset.preset === theme.preset);
        });
    }

    function saveAndApply(theme) {
        currentTheme = theme;
        applyTheme(currentTheme);
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(currentTheme));
        } catch (_) {}
    }

    applyTheme(currentTheme);

    const openBtn = document.getElementById('open-settings-btn');
    const modal = document.getElementById('app-settings-modal');
    if (openBtn && modal) {
        openBtn.addEventListener('click', () => {
            applyTheme(currentTheme);
            modal.style.display = 'flex';
        });
        modal.addEventListener('click', (e) => {
            if (e.target === modal) closeModals();
        });
    }

    document.querySelectorAll('.theme-mode-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
            saveAndApply({ ...currentTheme, surface: btn.dataset.surface, preset: null });
        });
    });

    document.querySelectorAll('.theme-preset-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
            const presetKey = btn.dataset.preset;
            const preset = THEME_PRESETS[presetKey];
            if (!preset) return;
            saveAndApply({
                surface: preset.surface,
                colors: [...preset.colors],
                angle: preset.angle,
                preset: presetKey
            });
        });
    });

    ['theme-color-1', 'theme-color-2', 'theme-color-3'].forEach((id, idx) => {
        const input = document.getElementById(id);
        if (!input) return;
        input.addEventListener('input', (e) => {
            const nextColors = [...currentTheme.colors];
            nextColors[idx] = e.target.value;
            saveAndApply({ ...currentTheme, colors: nextColors, preset: null });
        });
    });

    const angleSlider = document.getElementById('theme-grad-angle');
    if (angleSlider) {
        angleSlider.addEventListener('input', (e) => {
            saveAndApply({ ...currentTheme, angle: Number(e.target.value), preset: null });
        });
    }

    const resetBtn = document.getElementById('reset-theme-btn');
    if (resetBtn) {
        resetBtn.addEventListener('click', () => {
            saveAndApply({ ...DEFAULT_THEME, colors: [...DEFAULT_THEME.colors] });
            showToast('Theme reset to default');
        });
    }
})();
