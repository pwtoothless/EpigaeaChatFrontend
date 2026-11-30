(function () {
    let deferredInstallPrompt = null;

    function isElectron() {
        return /Electron/i.test(navigator.userAgent || '');
    }

    function getMobilePlatform() {
        const ua = navigator.userAgent || '';
        if (/iPhone|iPod/i.test(ua)) return 'ios';
        if (/Android/i.test(ua)) return 'android';
        return 'other';
    }

    function isPhoneDevice() {
        if (isElectron()) return false;
        const ua = navigator.userAgent || '';
        if (/iPhone|iPod|Windows Phone|BlackBerry|Opera Mini|IEMobile/i.test(ua)) {
            return true;
        }
        if (/Android/i.test(ua)) {
            if (/Mobile/i.test(ua)) return true;
            const minScreen = Math.min(window.screen.width || 0, window.screen.height || 0);
            if (minScreen > 0 && minScreen < 600) return true;
        }
        return false;
    }

    function isStandalonePWA() {
        if (window.navigator.standalone === true) return true;
        if (document.referrer && document.referrer.startsWith('android-app://')) return true;
        const modes = ['standalone', 'fullscreen', 'minimal-ui'];
        return modes.some(mode => window.matchMedia && window.matchMedia(`(display-mode: ${mode})`).matches);
    }

    function isBlocked() {
        return isPhoneDevice() && !isStandalonePWA();
    }

    function registerServiceWorker() {
        if (isElectron()) return;
        if (!('serviceWorker' in navigator)) return;
        if (!window.location.protocol.startsWith('http')) return;
        navigator.serviceWorker.register('./sw.js').catch(err => {
            console.warn('Service worker registration failed:', err);
        });
    }

    function renderGate() {
        const blocked = isBlocked();
        const existingGate = document.getElementById('pwa-gate');

        if (!blocked) {
            document.body.classList.remove('pwa-blocked');
            if (existingGate) existingGate.remove();
            const loginContainer = document.querySelector('.login-container');
            if (loginContainer && loginContainer.dataset.pwaHidden === '1') {
                loginContainer.style.display = '';
                delete loginContainer.dataset.pwaHidden;
            }
            return;
        }

        document.body.classList.add('pwa-blocked');
        const loginContainer = document.querySelector('.login-container');
        if (loginContainer && loginContainer.style.display !== 'none') {
            loginContainer.dataset.pwaHidden = '1';
            loginContainer.style.display = 'none';
        }
        const appWrapper = document.getElementById('app-wrapper');
        if (appWrapper) {
            appWrapper.style.display = 'none';
        }

        if (existingGate) {
            updateInstallButton();
            return;
        }

        const platform = getMobilePlatform();
        const defaultTab = platform === 'android' ? 'android' : 'ios';

        const gate = document.createElement('div');
        gate.id = 'pwa-gate';
        gate.className = 'pwa-gate';
        gate.setAttribute('role', 'dialog');
        gate.setAttribute('aria-modal', 'true');
        gate.setAttribute('aria-labelledby', 'pwa-gate-title');

        gate.innerHTML = `
            <div class="pwa-gate-card">
                <div class="pwa-gate-logo">
                    <img src="assets/Logo-Banner.png" alt="Epigaea Logo">
                </div>
                <div class="pwa-gate-badge">Mobile App Required</div>
                <h2 id="pwa-gate-title">Open Epigaea as an App</h2>
                <p class="pwa-gate-subtitle">
                    On mobile phones, Epigaea only runs when added to your Home Screen as an app (PWA).
                </p>

                <button type="button" id="pwa-install-btn" class="pwa-install-btn" style="display: none;">
                    Install Epigaea App
                </button>

                <div class="pwa-platform-tabs" role="tablist">
                    <button type="button" class="pwa-tab-btn${defaultTab === 'ios' ? ' active' : ''}" data-platform="ios" role="tab" aria-selected="${defaultTab === 'ios'}">
                        iPhone (iOS)
                    </button>
                    <button type="button" class="pwa-tab-btn${defaultTab === 'android' ? ' active' : ''}" data-platform="android" role="tab" aria-selected="${defaultTab === 'android'}">
                        Android
                    </button>
                </div>

                <div class="pwa-instructions${defaultTab === 'ios' ? ' active' : ''}" data-platform-panel="ios">
                    <ol class="pwa-steps">
                        <li>Open this page in <strong>Safari</strong> (if you are in an in-app browser, open it in Safari first).</li>
                        <li>Tap the <strong>Share</strong> button <span class="pwa-icon-chip" aria-label="Share icon">&#x2B06;&#xFE0E;</span> at the bottom of the screen.</li>
                        <li>Scroll down and tap <strong>Add to Home Screen</strong>, then tap <strong>Add</strong>.</li>
                        <li>Open <strong>Epigaea</strong> from your Home Screen to log in.</li>
                    </ol>
                </div>

                <div class="pwa-instructions${defaultTab === 'android' ? ' active' : ''}" data-platform-panel="android">
                    <ol class="pwa-steps">
                        <li>Tap the <strong>Install Epigaea App</strong> button above if shown, or tap the <strong>&#8942;</strong> menu in Chrome / Edge.</li>
                        <li>Tap <strong>Install app</strong> or <strong>Add to Home screen</strong>.</li>
                        <li>Confirm by tapping <strong>Install</strong> or <strong>Add</strong>.</li>
                        <li>Open <strong>Epigaea</strong> from your Home Screen or app drawer to log in.</li>
                    </ol>
                </div>
            </div>
        `;

        document.body.appendChild(gate);

        gate.querySelectorAll('.pwa-tab-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                const target = btn.dataset.platform;
                gate.querySelectorAll('.pwa-tab-btn').forEach(b => {
                    const isActive = b.dataset.platform === target;
                    b.classList.toggle('active', isActive);
                    b.setAttribute('aria-selected', String(isActive));
                });
                gate.querySelectorAll('.pwa-instructions').forEach(panel => {
                    panel.classList.toggle('active', panel.dataset.platformPanel === target);
                });
            });
        });

        const installBtn = document.getElementById('pwa-install-btn');
        if (installBtn) {
            installBtn.addEventListener('click', async () => {
                if (!deferredInstallPrompt) return;
                deferredInstallPrompt.prompt();
                try {
                    await deferredInstallPrompt.userChoice;
                } catch (_) {}
                deferredInstallPrompt = null;
                updateInstallButton();
            });
        }

        updateInstallButton();
    }

    function updateInstallButton() {
        const installBtn = document.getElementById('pwa-install-btn');
        if (!installBtn) return;
        installBtn.style.display = deferredInstallPrompt ? 'block' : 'none';
    }

    window.addEventListener('beforeinstallprompt', (e) => {
        e.preventDefault();
        deferredInstallPrompt = e;
        updateInstallButton();
    });

    window.addEventListener('appinstalled', () => {
        deferredInstallPrompt = null;
        renderGate();
    });

    if (window.matchMedia) {
        const mq = window.matchMedia('(display-mode: standalone)');
        if (mq.addEventListener) {
            mq.addEventListener('change', renderGate);
        }
    }

    registerServiceWorker();

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', renderGate);
    } else {
        renderGate();
    }

    window.EpigaeaPWA = {
        isPhoneDevice,
        isStandalonePWA,
        isBlocked,
        getMobilePlatform
    };
})();
